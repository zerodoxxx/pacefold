"""Private loopback service for the Pacefold application."""
import argparse
from datetime import date
import importlib
import json
import os
from pathlib import Path
import secrets
import signal
import sqlite3
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import apple
import coach_diagnostics
import strong

ROOT = Path(__file__).resolve().parent.parent
LIVE = ROOT / 'product' / 'live'
IDS = ('today', 'training', 'nutrition', 'quit', 'insights', 'trends', 'coach', 'transfer')
ASSET_IDS = (*IDS, 'journey', 'profile')
ASSETS = {'/': 'index.html', '/index.html': 'index.html', '/main.js': 'main.js', '/base.css': 'base.css', '/ui.css': 'ui.css', '/finish.css': 'finish.css'}
ASSETS.update({f'/{name}/{file}': f'{name}/{file}' for name in ASSET_IDS for file in ('index.js', 'style.css')})
ASSETS.update({f'/{path}': path for path in (
    'insights/model.js', 'insights/analysis.js', 'trends/analysis.js', 'today/evidence.js',
    'quit/model.js', 'transfer/data.js', 'today/daily.js', 'today/fold-strip.js', 'nutrition/model.js',
    'journey/compare.js', 'training/analysis.js', 'insights/discovery.js',
    'insights/signals.js', 'insights/matches.js', 'insights/pattern-display.js',
    'insights/brief.js', 'insights/matched-view.js', 'today/rhythm.js',
    'nutrition/templates.js', 'nutrition/suggestions.js', 'today/priorities.js', 'coach/context.js', 'quit/patterns.js', 'phone-sync.js', 'shortcut-setup.js', 'ui.js', 'icons.js', 'palette.js', 'transfer/metrics.json',
)})
SHORTCUTS = {
    '/sync-pacefold.shortcut': 'Sync Pacefold.shortcut',
    '/sync-health.shortcut': 'Sync Pacefold Health.shortcut',
    '/sync-activity.shortcut': 'Sync Pacefold Activity.shortcut',
    '/share-strong.shortcut': 'Share Strong to Pacefold.shortcut',
}
COACH_LIMIT = 1024 * 1024
CODEX_LIMIT = 16 * 1024
SAVE_LIMIT = 8 * 1024 * 1024


def json_object(value):
    return isinstance(value, dict)


def reject_constant(_value):
    raise ValueError('Non-finite number')


def decode(raw):
    return json.loads(raw, parse_constant=reject_constant)


def checked_path(path):
    path = path.absolute()
    for item in (path, *path.parents):
        if item.is_symlink():
            system_aliases = {Path('/var'): Path('/private/var'), Path('/tmp'): Path('/private/tmp')}
            if item not in system_aliases or item.resolve() != system_aliases[item]:
                raise ValueError('Symbolic links are not allowed')
    return path


def journal(path, inputs, check_aliases=True):
    path = checked_path(path)
    resolved = path.resolve()
    if resolved == LIVE.resolve() or LIVE.resolve() in resolved.parents:
        raise ValueError('Journal cannot be in the app directory')
    if any(path == source.absolute() or (check_aliases and path.exists() and source.exists() and os.path.samefile(path, source)) for source in inputs):
        raise ValueError('Journal must differ from input')
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    checked_path(path)
    if not path.exists():
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
    if not path.is_file() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise ValueError('Journal permissions are unsafe')
    db = sqlite3.connect(path, check_same_thread=False)
    db.execute('CREATE TABLE IF NOT EXISTS modules (id TEXT PRIMARY KEY, version INTEGER NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL)')
    db.commit()
    read_modules(db)
    return db


def read_modules(db):
    result = {}
    for name, version, revision, raw in db.execute('SELECT id, version, revision, data FROM modules'):
        data = decode(raw)
        if name not in IDS or version != 1 or type(revision) is not int or revision < 1 or not json_object(data):
            raise ValueError('Invalid journal')
        if name == 'transfer' and data.get('version') == 3:
            validate_v3(data)
        result[name] = {'revision': revision, 'data': data}
    return result


def validate_v3(data):
    try:
        importlib.import_module('phone_validation').validate_transfer(data)
    except (ImportError, AttributeError) as error:
        raise ValueError('Transfer validation unavailable') from error


class LocalServer(ThreadingHTTPServer):
    def service_actions(self):
        super().service_actions()
        self.coach_log.cleanup_if_due()

    def handle_error(self, request, client_address):
        pass


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def log_message(self, *args):
        pass

    def headers_for_response(self, status, content_type, size, disposition=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(size))
        if disposition:
            self.send_header('Content-Disposition', disposition)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header('X-Frame-Options', 'DENY')
        if getattr(self, 'coach_trace', None) is not None:
            self.send_header('X-Pacefold-Request-Id', self.coach_trace.request_id)
        self.end_headers()

    def send_json(self, status, value):
        trace = getattr(self, 'coach_trace', None)
        if trace is not None:
            trace.finish(status, error=getattr(self, 'coach_error', None))
        body = json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(',', ':')).encode()
        self.headers_for_response(status, 'application/json; charset=utf-8', len(body))
        if self.command != 'HEAD':
            self.wfile.write(body)

    def send_error(self, code, message=None, explain=None):
        self.close_connection = True
        self.send_json(code, {'error': 'Request could not be processed'})

    def trusted(self):
        host = f'127.0.0.1:{self.server.server_port}'
        origin = self.headers.get('Origin')
        return (len(self.headers.get_all('Host', [])) == 1 and len(self.headers.get_all('Origin', [])) <= 1
                and self.headers.get('Host') == host and (origin is None or origin == f'http://{host}'))

    def do_GET(self):
        if not self.trusted():
            return self.send_json(403, {'error': 'Request refused'})
        if self.path == '/api/bootstrap':
            if self.headers.get('X-Pacefold') != '1':
                return self.send_json(403, {'error': 'Request refused'})
            try:
                with self.server.db_lock:
                    modules = read_modules(self.server.db)
            except (ValueError, sqlite3.Error, TypeError):
                return self.send_json(500, {'error': 'Journal unavailable'})
            response = {'history': self.server.history, 'modules': modules, 'csrf': self.server.csrf, 'aiAvailable': self.server.gateway is not None, 'codexAvailable': self.server.codex_available, 'claudeAvailable': getattr(self.server, 'claude_available', False), 'assets': self.available_assets(), 'sources': self.server.sources}
            if getattr(self.server, 'phone_sync', None) is not None:
                response['phoneSync'] = True
            if getattr(self.server, 'shortcut_sync', None) is not None:
                response['shortcutSync'] = True
            return self.send_json(200, response)
        if self.path in SHORTCUTS:
            try:
                filename = SHORTCUTS[self.path]
                target = checked_path(ROOT / 'apple' / 'Shortcuts' / 'Signed' / filename)
                if not target.is_file() or target.stat().st_size > 2 * 1024 * 1024:
                    raise OSError('Missing shortcut')
                body = target.read_bytes()
                if not body.startswith(b'AEA1'):
                    raise ValueError('Unsigned shortcut')
            except (OSError, ValueError):
                return self.send_json(404, {'error': 'Not found'})
            self.headers_for_response(200, 'application/octet-stream', len(body), f'attachment; filename="{filename}"')
            return self.wfile.write(body)
        path = ASSETS.get(self.path)
        if path is None:
            return self.send_json(404, {'error': 'Not found'})
        try:
            target = checked_path(LIVE / path)
            if not target.is_file():
                raise OSError('Not a file')
            body = target.read_bytes()
        except (OSError, ValueError):
            return self.send_json(404, {'error': 'Not found'})
        content_type = 'text/html; charset=utf-8' if target.suffix == '.html' else 'text/css; charset=utf-8' if target.suffix == '.css' else 'application/json' if target.suffix == '.json' else 'text/javascript; charset=utf-8'
        self.headers_for_response(200, content_type, len(body))
        self.wfile.write(body)

    def available_assets(self):
        available = []
        for url, path in ASSETS.items():
            try:
                if checked_path(LIVE / path).is_file():
                    available.append(url)
            except (OSError, ValueError):
                pass
        return available

    def do_POST(self):
        host = f'127.0.0.1:{self.server.server_port}'
        token = self.headers.get('X-Pacefold-CSRF', '')
        if (not self.trusted() or self.headers.get('Origin') != f'http://{host}'
                or len(self.headers.get_all('X-Pacefold-CSRF', [])) != 1
                or not token.isascii() or not secrets.compare_digest(token, self.server.csrf)):
            return self.send_json(403, {'error': 'Request refused'})
        if self.path not in ('/api/save', '/api/phone-sync', '/api/shortcut-sync', '/api/nutrition/suggest', '/api/coach', '/api/coach/codex', '/api/coach/claude'):
            return self.send_json(404, {'error': 'Not found'})
        if self.path in ('/api/save', '/api/phone-sync', '/api/shortcut-sync', '/api/nutrition/suggest'):
            return self.post_allowed()
        provider = self.path.rsplit('/', 1)[-1] if self.path != '/api/coach' else 'openai'
        with self.server.coach_log.request(provider) as trace:
            self.coach_trace, self.coach_error = trace, None
            try:
                return self.post_allowed()
            finally:
                self.coach_trace, self.coach_error = None, None

    def post_allowed(self):
        try:
            if (self.headers.get_content_type() != 'application/json' or self.headers.get('Transfer-Encoding')
                    or len(self.headers.get_all('Content-Length', [])) != 1):
                raise ValueError('Invalid body')
            length = int(self.headers.get('Content-Length', '-1'))
            limit = SAVE_LIMIT if self.path == '/api/save' else 4096 if self.path in ('/api/phone-sync', '/api/shortcut-sync', '/api/nutrition/suggest') else CODEX_LIMIT if self.path in ('/api/coach/codex', '/api/coach/claude') else COACH_LIMIT
            if length < 0 or length > limit:
                raise ValueError('Invalid body')
            payload = decode(self.rfile.read(length))
            if not json_object(payload):
                raise ValueError('Invalid body')
        except (ValueError, UnicodeError, RecursionError):
            self.close_connection = True
            self.coach_error = 'invalid_input'
            return self.send_json(400, {'error': 'invalid_input' if self.path in ('/api/coach/codex', '/api/coach/claude') else 'Invalid input'})
        if self.path == '/api/nutrition/suggest':
            if payload.get('confirmed') is not True:
                return self.send_json(400, {'error': 'invalid_input'})
            if not self.server.codex_lock.acquire(blocking=False):
                return self.send_json(429, {'error': 'busy'})
            try:
                result = importlib.import_module('nutrition_suggest').suggest(payload)
                if (not isinstance(result, dict) or set(result) != {'kcal', 'proteinG', 'rationale', 'provider'}
                        or type(result['kcal']) is not int or type(result['proteinG']) is not int
                        or not isinstance(result['rationale'], str) or result['provider'] not in ('openai', 'codex')):
                    raise RuntimeError('Invalid response')
                return self.send_json(200, result)
            except ValueError:
                return self.send_json(400, {'error': 'invalid_input'})
            except Exception:
                return self.send_json(503, {'error': 'unavailable'})
            finally:
                self.server.codex_lock.release()
        if self.path in ('/api/phone-sync', '/api/shortcut-sync'):
            sync = getattr(self.server, 'phone_sync' if self.path == '/api/phone-sync' else 'shortcut_sync', None)
            if sync is None:
                return self.send_json(404, {'error': 'Not found'})
            try:
                return self.send_json(200, sync.control(payload))
            except ValueError:
                return self.send_json(400, {'error': 'Invalid input'})
            except Exception:
                return self.send_json(503, {'error': 'Sync unavailable'})
        if self.path in ('/api/coach/codex', '/api/coach/claude'):
            is_claude = self.path == '/api/coach/claude'
            if payload.get('confirmed') is not True:
                self.coach_error = 'not_confirmed'
                return self.send_json(400, {'error': 'invalid_input'})
            if not (self.server.claude_available if is_claude else self.server.codex_available):
                self.coach_error = 'missing'
                return self.send_json(503, {'error': 'missing'})
            if not self.server.codex_lock.acquire(blocking=False):
                self.coach_error = 'busy'
                return self.send_json(503, {'error': 'busy'})
            try:
                with self.server.db_lock:
                    modules = read_modules(self.server.db)
                coach = importlib.import_module('coach_codex')
                if is_claude:
                    claude = importlib.import_module('claude_cli')
                    result = coach.ask(payload, self.server.history, modules, date.today().isoformat(), runner=claude.run_claude)
                else:
                    result = coach.ask(payload, self.server.history, modules, date.today().isoformat())
                if (not isinstance(result, dict) or not isinstance(result.get('answer'), str)
                        or not isinstance(result.get('evidence'), list)
                        or not all(isinstance(item, str) for item in result['evidence'])
                        or not (result.get('context') is None or isinstance(result.get('context'), dict))):
                    raise RuntimeError('Invalid response')
                return self.send_json(200, {'answer': result['answer'], 'evidence': result['evidence'], 'context': result.get('context')})
            except ValueError:
                self.coach_error = 'invalid_input'
                return self.send_json(400, {'error': 'invalid_input'})
            except Exception as error:
                code = getattr(error, 'code', '') if isinstance(error, self.server.codex_error) else ''
                if code not in ('missing', 'login', 'timeout', 'busy', 'unavailable', 'invalid_response'):
                    code = 'unavailable'
                self.coach_error = 'journal' if isinstance(error, sqlite3.Error) else code
                return self.send_json(503, {'error': code})
            finally:
                self.server.codex_lock.release()
        if self.path == '/api/coach':
            if payload.get('confirmed') is not True:
                self.coach_error = 'not_confirmed'
                return self.send_json(400, {'error': 'Confirmation required'})
            if self.server.gateway is None:
                self.coach_error = 'missing_key'
                return self.send_json(503, {'error': 'Coach unavailable'})
            try:
                result = self.server.gateway.ask(payload)
                if not isinstance(result, dict) or not isinstance(result.get('answer'), str):
                    raise RuntimeError('Invalid response')
                return self.send_json(200, {'answer': result['answer']})
            except ValueError:
                self.coach_error = 'invalid_input'
                return self.send_json(400, {'error': 'Invalid input'})
            except Exception:
                self.coach_error = 'unavailable'
                return self.send_json(503, {'error': 'Coach unavailable'})
        name, revision, data = payload.get('id'), payload.get('revision'), payload.get('data')
        if name not in IDS or type(revision) is not int or revision < 0 or not json_object(data) or ('version' in data and (type(data['version']) is not int or data['version'] not in ((1, 2, 3) if name == 'transfer' else (1,)))):
            return self.send_json(400, {'error': 'Invalid input'})
        try:
            if name == 'transfer' and data.get('version') == 3:
                validate_v3(data)
            encoded = json.dumps(data, allow_nan=False, ensure_ascii=False, separators=(',', ':'))
            if len(encoded.encode('utf-8')) > SAVE_LIMIT:
                raise ValueError('Too large')
            db = self.server.db
            with self.server.db_lock, db:
                db.execute('BEGIN IMMEDIATE')
                current = db.execute('SELECT revision FROM modules WHERE id = ?', (name,)).fetchone()
                if (current[0] if current else 0) != revision:
                    return self.send_json(409, {'error': 'Entry changed in another tab'})
                db.execute('INSERT INTO modules (id, version, revision, data) VALUES (?, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET version=1, revision=excluded.revision, data=excluded.data', (name, revision + 1, encoded))
            return self.send_json(200, {'revision': revision + 1})
        except (ValueError, TypeError, OverflowError, RecursionError):
            return self.send_json(400, {'error': 'Invalid input'})
        except sqlite3.Error:
            return self.send_json(500, {'error': 'Could not save entry'})


def main(*, selected_only=False):
    parser = argparse.ArgumentParser(description='Start the private local Pacefold app.')
    parser.add_argument('--apple', type=Path, default=None if selected_only else ROOT / 'private/apple_health_export/export.xml')
    parser.add_argument('--strong', type=Path, default=None if selected_only else ROOT / 'private/strong_workouts.csv')
    parser.add_argument('--state', type=Path, default=ROOT / 'private/product/journal.sqlite3')
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--sync-address', default=None)
    parser.add_argument('--sync-port', type=int, default=8743)
    parser.add_argument('--shortcut-port', type=int, default=None)
    parser.add_argument('--empty', action='store_true')
    parser.add_argument('--open', action='store_true', help='Open the local app in your browser.')
    args = parser.parse_args()
    os.umask(0o077)
    if (not 0 <= args.port <= 65535 or not 1 <= args.sync_port <= 65535
            or (args.shortcut_port is not None and not 1024 <= args.shortcut_port <= 65535)):
        print('The port is invalid. Choose a port from 0 to 65535.', file=sys.stderr)
        return 1
    try:
        history = {'apple': {}, 'strong': {}}
        sources = {}
        export_date = []
        for name, path, reader, extension in (('apple', args.apple, apple.read_apple, '.xml'), ('strong', args.strong, strong.read_strong, '.csv')):
            if args.empty or path is None:
                sources[name] = 'skipped'
            else:
                try:
                    if selected_only and (path.suffix.lower() != extension or not path.is_file()):
                        raise ValueError('Invalid selection')
                    if not path.exists():
                        sources[name] = 'missing'
                        continue
                    value = reader(path, export_date_out=export_date) if name == 'apple' else reader(path)
                    json.dumps(value, allow_nan=False)
                    history[name] = value
                    sources[name] = 'ready'
                except (OSError, ValueError, UnicodeError):
                    if selected_only:
                        print(f'The selected {name} export could not be read. Choose a valid {extension.upper()} file.', file=sys.stderr)
                        return 1
                    sources[name] = 'invalid'
        try:
            db = journal(args.state, tuple(path for path in (args.apple, args.strong) if path is not None), check_aliases=not args.empty)
        except (OSError, ValueError, sqlite3.Error, UnicodeError):
            print('Could not open the journal. Check its location, permissions and contents, and keep a backup.', file=sys.stderr)
            return 1
        gateway = None
        if os.environ.get('OPENAI_API_KEY'):
            try:
                gateway = importlib.import_module('coach_gateway')
                if not callable(getattr(gateway, 'ask', None)):
                    gateway = None
            except ImportError:
                pass
        try:
            server = LocalServer(('127.0.0.1', args.port), Handler)
        except OSError:
            db.close()
            print('Could not use that port. Choose another port or use --port 0.', file=sys.stderr)
            return 1
        server.phone_sync = None
        if args.sync_address is not None:
            sync = None
            try:
                sync = importlib.import_module('phone_sync').PhoneSync(args.state, args.sync_address, args.sync_port)
                sync.start()
                server.phone_sync = sync
            except Exception:
                if sync is not None:
                    try:
                        sync.close()
                    except Exception:
                        pass
                server.server_close()
                db.close()
                print('Could not start phone sync. Check the local address and port.', file=sys.stderr)
                return 1
        server.shortcut_sync = None
        if sys.platform == 'darwin':
            sync = None
            try:
                receiver = importlib.import_module('shortcut_sync').ShortcutSync
                if export_date and sources.get('apple') == 'ready':
                    sync = receiver(args.state, export_date=export_date[0])
                else:
                    sync = receiver(args.state)
                if args.shortcut_port is not None:
                    sync.port = args.shortcut_port
                sync.start()
                server.shortcut_sync = sync
            except Exception:
                if sync is not None:
                    try:
                        sync.close()
                    except Exception:
                        pass
        server.db_lock = threading.Lock()
        server.codex_lock = threading.Lock()
        server.coach_log = coach_diagnostics.CoachLog(
            args.state, inputs=tuple(path for path in (args.apple, args.strong) if path is not None))
        server.coach_log.cleanup_if_due()
        server.codex_available = False
        server.claude_available = False
        server.codex_error = ()
        try:
            codex = importlib.import_module('codex_cli')
            server.codex_error = codex.CodexError
            server.codex_available = bool(codex.find_codex())
        except (ImportError, AttributeError, OSError):
            pass
        try:
            claude = importlib.import_module('claude_cli')
            server.claude_available = bool(claude.find_claude())
        except (ImportError, AttributeError, OSError):
            pass
        server.history, server.db, server.csrf, server.gateway, server.sources = history, db, secrets.token_urlsafe(32), gateway, sources
        url = f'http://127.0.0.1:{server.server_port}/'
        print(url, flush=True)
        if args.open:
            try:
                opened = webbrowser.open(url)
            except Exception:
                opened = False
            if not opened:
                print('Could not open the browser. Open the printed address manually.', file=sys.stderr)
        previous_sigterm = None
        if threading.current_thread() is threading.main_thread():
            def stop_on_sigterm(_signum, _frame):
                raise KeyboardInterrupt
            previous_sigterm = signal.getsignal(signal.SIGTERM)
            signal.signal(signal.SIGTERM, stop_on_sigterm)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if previous_sigterm is not None:
                signal.signal(signal.SIGTERM, previous_sigterm)
            try:
                if server.shortcut_sync is not None:
                    server.shortcut_sync.close()
            finally:
                try:
                    if server.phone_sync is not None:
                        server.phone_sync.close()
                finally:
                    server.server_close()
                    db.close()
    except (OSError, ValueError, sqlite3.Error, UnicodeError):
        print('Could not start the local app. Check the inputs and journal.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
