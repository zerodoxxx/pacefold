import http.client
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import serve


class FakeSync:
    def control(self, request):
        if request != {'action': 'status'}:
            raise ValueError('invalid')
        return {'paired': False, 'running': False}


class ShortcutServiceTest(unittest.TestCase):
    def setUp(self):
        self.server = serve.LocalServer(('127.0.0.1', 0), serve.Handler)
        self.server.csrf = 'fictional-token'
        self.server.db = sqlite3.connect(':memory:', check_same_thread=False)
        self.server.db.execute('CREATE TABLE modules (id TEXT PRIMARY KEY, version INTEGER, revision INTEGER, data TEXT)')
        self.server.db_lock = threading.Lock()
        self.server.coach_log = type('CoachLog', (), {'cleanup_if_due': lambda self: None})()
        self.server.phone_sync = None
        self.server.shortcut_sync = FakeSync()
        self.server.history, self.server.sources = {}, {}
        self.server.gateway = None
        self.server.codex_available = False
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.server.db.close()

    def request(self, path, method='GET', body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        conn.request(method, path, body, headers or {})
        response = conn.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        conn.close()
        return result

    def test_control_is_guarded_and_advertised_only_when_supported(self):
        status, _, body = self.request('/api/bootstrap', headers={'X-Pacefold': '1'})
        self.assertEqual(status, 200)
        self.assertIs(json.loads(body)['shortcutSync'], True)
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': 'fictional-token', 'Content-Type': 'application/json'}
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', '{"action":"status"}', headers)[0], 200)
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', '{"action":"status"}', {**headers, 'Origin': 'http://example.com'})[0], 403)
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', '{"action":"status"}', {**headers, 'X-Pacefold-CSRF': 'wrong'})[0], 403)
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', '{"action":"invalid"}', headers)[0], 400)
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', ' ' * 4097, headers)[0], 400)
        self.server.shortcut_sync = None
        self.assertEqual(self.request('/api/shortcut-sync', 'POST', '{"action":"status"}', headers)[0], 404)
        self.assertNotIn('shortcutSync', json.loads(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[2]))

    def test_only_signed_shortcut_download_is_served(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            shortcut = root / 'apple' / 'Shortcuts' / 'Signed' / 'Sync Pacefold.shortcut'
            shortcut.parent.mkdir(parents=True)
            with patch.object(serve, 'ROOT', root):
                self.assertEqual(self.request('/sync-pacefold.shortcut')[0], 404)
                shortcut.write_bytes(b'bplist00not-signed')
                self.assertEqual(self.request('/sync-pacefold.shortcut')[0], 404)
                shortcut.write_bytes(b'AEA1fictional-signed-archive')
                status, headers, body = self.request('/sync-pacefold.shortcut')
                self.assertEqual((status, body), (200, b'AEA1fictional-signed-archive'))
                self.assertEqual(headers['Content-Type'], 'application/octet-stream')
                self.assertEqual(headers['Content-Disposition'], 'attachment; filename="Sync Pacefold.shortcut"')
                self.assertEqual(headers['Cache-Control'], 'no-store')
                self.assertEqual(self.request('/apple/Shortcuts/Signed/Sync%20Pacefold.shortcut')[0], 404)

    def test_health_activity_and_strong_downloads_are_fixed_signed_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            directory = root / 'apple' / 'Shortcuts' / 'Signed'
            directory.mkdir(parents=True)
            with patch.object(serve, 'ROOT', root):
                for route, filename in (('/sync-health.shortcut', 'Sync Pacefold Health.shortcut'),
                                        ('/sync-activity.shortcut', 'Sync Pacefold Activity.shortcut'),
                                        ('/share-strong.shortcut', 'Share Strong to Pacefold.shortcut')):
                    path = directory / filename
                    self.assertEqual(self.request(route)[0], 404)
                    path.write_bytes(b'bplist00unsigned')
                    self.assertEqual(self.request(route)[0], 404)
                    path.write_bytes(b'AEA1fictional')
                    status, headers, body = self.request(route)
                    self.assertEqual((status, body), (200, b'AEA1fictional'))
                    self.assertEqual(headers['Content-Type'], 'application/octet-stream')
                    self.assertEqual(headers['Content-Disposition'], f'attachment; filename="{filename}"')
                    self.assertEqual(headers['Cache-Control'], 'no-store')
                    path.unlink()
                    path.symlink_to(directory / 'missing')
                    self.assertEqual(self.request(route)[0], 404)

    def test_metric_catalog_is_served_as_json_from_only_its_allowlisted_path(self):
        with tempfile.TemporaryDirectory() as temp:
            live = Path(temp)
            (live / 'transfer').mkdir()
            (live / 'transfer' / 'metrics.json').write_text('{"steps":{"unit":"count"}}')
            with patch.object(serve, 'LIVE', live):
                status, headers, body = self.request('/transfer/metrics.json')
                self.assertEqual(status, 200)
                self.assertEqual(headers['Content-Type'], 'application/json')
                self.assertEqual(json.loads(body)['steps']['unit'], 'count')
                self.assertEqual(self.request('/transfer/other.json')[0], 404)

    def test_v3_transfer_is_validated_on_save_and_reload(self):
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': 'fictional-token', 'Content-Type': 'application/json'}
        def save(name, revision, data):
            return self.request('/api/save', 'POST', json.dumps({'id': name, 'revision': revision, 'data': data}), headers)[0]
        valid = {'version': 3, 'days': [{'date': '2020-01-02', 'steps': 5000}], 'events': []}
        invalid = {'version': 3, 'days': [{'date': '2020-01-02', 'steps': 5000, 'notes': 'private marker'}], 'events': []}
        self.assertEqual(save('transfer', 0, valid), 200)
        self.assertEqual(save('transfer', 1, invalid), 400)
        self.assertEqual(save('today', 0, valid), 400)
        boot = json.loads(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[2])
        self.assertEqual(boot['modules']['transfer']['data'], valid)
        with self.server.db:
            self.server.db.execute('UPDATE modules SET data=? WHERE id=?', (json.dumps(invalid), 'transfer'))
        self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[0], 500)

    def test_missing_v3_validator_preserves_legacy_service(self):
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': 'fictional-token', 'Content-Type': 'application/json'}
        def save(revision, version):
            body = json.dumps({'id': 'transfer', 'revision': revision,
                               'data': {'version': version, 'days': [], 'events': []}})
            return self.request('/api/save', 'POST', body, headers)[0]
        original = serve.importlib.import_module
        def missing(name, *args, **kwargs):
            if name == 'phone_validation':
                raise ImportError('not installed')
            return original(name, *args, **kwargs)
        with patch.object(serve.importlib, 'import_module', side_effect=missing):
            self.assertEqual(save(0, 1), 200)
            self.assertEqual(save(1, 2), 200)
            self.assertEqual(save(2, 3), 400)
            self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[0], 200)


@unittest.skipUnless(sys.platform == 'darwin', 'Shortcut receiver is supported on macOS')
class ShortcutLifecycleTest(unittest.TestCase):
    def test_shortcut_port_override_and_invalid_ports(self):
        with tempfile.TemporaryDirectory() as temp:
            product = Path(temp) / 'product'
            product.mkdir()
            source = Path(__file__).resolve().parents[2]
            for name in ('serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py'):
                shutil.copyfile(source / name, product / name)
            (product / 'shortcut_sync.py').write_text(
                'from pathlib import Path\n'
                'class ShortcutSync:\n'
                ' def __init__(self, state): self.state = Path(state); self.port = 0\n'
                ' def start(self): self.state.with_suffix(".port").write_text(str(self.port))\n'
                ' def close(self): pass\n'
            )
            state = Path(temp) / 'journal.sqlite3'
            command = [sys.executable, '-B', str(product / 'serve.py'), '--empty', '--state', str(state)]
            for port in ('0', '1023', '65536'):
                result = subprocess.run(command + ['--shortcut-port', port], capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(state.with_suffix('.port').exists())
            process = subprocess.Popen(command + ['--shortcut-port', '9876'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.assertTrue(process.stdout.readline().startswith('http://127.0.0.1:'))
                self.assertEqual(state.with_suffix('.port').read_text(), '9876')
            finally:
                process.terminate()
                process.communicate(timeout=5)
            self.assertEqual(process.returncode, 0)

    def test_startup_and_sigterm_close_receiver_without_implicit_authorization(self):
        with tempfile.TemporaryDirectory() as temp:
            product = Path(temp) / 'product'
            product.mkdir()
            source = Path(__file__).resolve().parents[2]
            for name in ('serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py'):
                shutil.copyfile(source / name, product / name)
            (product / 'shortcut_sync.py').write_text(
                'from pathlib import Path\n'
                'class ShortcutSync:\n'
                ' def __init__(self, state): self.state = Path(state)\n'
                ' def start(self): self.state.with_suffix(".started").write_text("no listener")\n'
                ' def control(self, request): return {"paired": False, "running": False}\n'
                ' def close(self): self.state.with_suffix(".closed").write_text("closed")\n'
            )
            state = Path(temp) / 'journal.sqlite3'
            env = dict(os.environ)
            env.pop('OPENAI_API_KEY', None)
            process = subprocess.Popen(
                [sys.executable, '-B', str(product / 'serve.py'), '--empty', '--state', str(state)],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
            try:
                url = process.stdout.readline().strip()
                self.assertTrue(url.startswith('http://127.0.0.1:'), 'service did not start')
                self.assertEqual(state.with_suffix('.started').read_text(), 'no listener')
            finally:
                process.terminate()
                process.communicate(timeout=5)
            self.assertEqual(process.returncode, 0)
            self.assertEqual(state.with_suffix('.closed').read_text(), 'closed')


if __name__ == '__main__':
    unittest.main()
