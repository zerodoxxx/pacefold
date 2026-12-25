import http.client
import json
import os
from pathlib import Path
import subprocess
import socket
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

ROOT = Path(__file__).resolve().parents[3]


class ServiceTest(unittest.TestCase):
    def test_startup_removes_expired_diagnostic_events(self):
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': self.bootstrap()['csrf'], 'Content-Type': 'application/json'}
        self.request('/api/coach', 'POST', '{"confirmed":false}', headers)
        self.process.terminate()
        self.process.communicate(timeout=5)
        path = self.state.parent / 'logs' / 'coach.jsonl'
        rows = [json.loads(line) for line in path.read_text().splitlines()]
        rows[0]['timestamp'] = (datetime.now(timezone.utc) - timedelta(days=4)).isoformat()
        path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        self.start()
        remaining = [json.loads(line) for line in path.read_text().splitlines()]
        self.assertEqual(remaining, rows[1:])

    def test_online_coach_request_identifiers_are_private_and_unique(self):
        bootstrap = self.bootstrap()
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': bootstrap['csrf'], 'Content-Type': 'application/json'}
        identifiers = []
        for route in ('/api/coach', '/api/coach/codex'):
            status, response, _ = self.request(route, 'POST', '{"confirmed":false}', headers)
            self.assertEqual(status, 400)
            self.assertRegex(response.get('X-Pacefold-Request-Id', ''), r'^[0-9a-f]{16}$')
            identifiers.append(response['X-Pacefold-Request-Id'])
            status, response, _ = self.request(route, 'POST', '{', headers)
            self.assertEqual(status, 400)
            self.assertRegex(response.get('X-Pacefold-Request-Id', ''), r'^[0-9a-f]{16}$')
            identifiers.append(response['X-Pacefold-Request-Id'])
        self.assertEqual(len(set(identifiers)), len(identifiers))
        self.assertNotIn('X-Pacefold-Request-Id', self.request('/api/coach', 'POST', '{}')[1])
        self.assertNotIn('X-Pacefold-Request-Id', self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[1])
        self.assertNotIn('X-Pacefold-Request-Id', self.save({'value':'fictional'}, 0, bootstrap['csrf'])[1])

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.state = Path(self.temp.name) / 'journal.sqlite3'
        self.start()

    def start(self, product=ROOT / 'product'):
        env = dict(os.environ)
        env.pop('OPENAI_API_KEY', None)
        env.pop('PACEFOLD_COACH_LOG_RETENTION_DAYS', None)
        self.process = subprocess.Popen(['python3', '-B', str(product / 'serve.py'), '--empty', '--state', str(self.state), '--port', '0'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        url = self.process.stdout.readline().strip()
        self.assertTrue(url.startswith('http://127.0.0.1:'), 'service did not start')
        self.port = int(url.split(':')[-1].strip('/'))
        self.origin = f'http://127.0.0.1:{self.port}'

    def tearDown(self):
        if hasattr(self, 'process'):
            self.process.terminate()
            self.process.communicate(timeout=5)
        self.temp.cleanup()

    def request(self, path, method='GET', body=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        data = response.read()
        result = response.status, dict(response.getheaders()), data
        connection.close()
        return result

    def bootstrap(self):
        status, headers, body = self.request('/api/bootstrap', headers={'X-Pacefold': '1'})
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        return json.loads(body)

    def save(self, data, revision, csrf):
        body = json.dumps({'id': 'today', 'revision': revision, 'data': data})
        return self.request('/api/save', 'POST', body, {'Origin': self.origin, 'X-Pacefold-CSRF': csrf, 'Content-Type': 'application/json'})

    def test_durable_conflict_and_invalid_input_preserve_last_save(self):
        first = self.bootstrap()
        self.assertEqual(first['history'], {'apple': {}, 'strong': {}})
        self.assertEqual(self.save({'day': 'fiction'}, 0, first['csrf'])[0], 200)
        self.assertEqual(self.save({'day': 'stale'}, 0, first['csrf'])[0], 409)
        self.assertEqual(self.save(['invalid'], 1, first['csrf'])[0], 400)
        self.assertEqual(self.save({'version': 2}, 1, first['csrf'])[0], 400)
        self.assertEqual(self.save({'amount': float('inf')}, 1, first['csrf'])[0], 400)
        self.process.terminate()
        self.process.communicate(timeout=5)
        self.start()
        stored = self.bootstrap()['modules']['today']
        self.assertEqual(stored, {'revision': 1, 'data': {'day': 'fiction'}})
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o600)

    def test_idle_connection_does_not_block_journal(self):
        idle = socket.create_connection(('127.0.0.1', self.port), timeout=3)
        try:
            bootstrap = self.bootstrap()
            self.assertEqual(self.save({'day': 'fiction'}, 0, bootstrap['csrf'])[0], 200)
        finally:
            idle.close()

    def test_training_journal_and_read_only_journey(self):
        csrf = self.bootstrap()['csrf']
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': csrf, 'Content-Type': 'application/json'}
        training = {'version': 1, 'waist': {'2026-01-05': 82}, 'preferences': {'keyLifts': ['Squat'], 'units': []}}
        for name, data, status in (('training', training, 200), ('journey', {}, 400),
                                   ('unsupported', {}, 400), ([], {}, 400)):
            body = json.dumps({'id': name, 'revision': 0, 'data': data})
            self.assertEqual(self.request('/api/save', 'POST', body, headers)[0], status)
        stale = json.dumps({'id': 'training', 'revision': 0, 'data': {'version': 1}})
        self.assertEqual(self.request('/api/save', 'POST', stale, headers)[0], 409)
        self.process.terminate()
        self.process.communicate(timeout=5)
        self.start()
        modules = self.bootstrap()['modules']
        self.assertEqual(modules['training'], {'revision': 1, 'data': training})
        self.assertNotIn('journey', modules)
        self.assertNotIn('unsupported', modules)

    def test_explicit_feature_assets_and_missing_helper(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        test_product = Path(self.temp.name).resolve() / 'product'
        test_product.mkdir()
        for filename in ('serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py'):
            shutil.copyfile(ROOT / 'product' / filename, test_product / filename)
        live = test_product / 'live'
        areas = ('today', 'journey', 'training', 'nutrition', 'quit', 'insights', 'trends', 'coach', 'transfer')
        paths = [f'{area}/{filename}' for area in areas for filename in ('index.js', 'style.css')]
        paths += ['insights/model.js', 'insights/analysis.js', 'trends/analysis.js', 'today/evidence.js',
                  'quit/model.js', 'transfer/data.js', 'today/daily.js', 'nutrition/model.js',
                  'journey/compare.js', 'training/analysis.js', 'insights/discovery.js',
                  'nutrition/templates.js', 'today/priorities.js', 'coach/context.js', 'quit/patterns.js']
        for path in paths:
            target = live / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text('/* fictional asset */')
        (live / 'journey/unlisted.js').write_text('/* fictional asset */')
        self.start(test_product)
        assets = self.bootstrap()['assets']
        for path in paths:
            with self.subTest(path=path):
                self.assertIn('/' + path, assets)
                self.assertEqual(self.request('/' + path)[0], 200)
        (live / 'journey/compare.js').unlink()
        self.assertNotIn('/journey/compare.js', self.bootstrap()['assets'])
        self.assertEqual(self.request('/journey/compare.js')[0], 404)
        self.assertNotIn('/journey/unlisted.js', assets)
        self.assertEqual(self.request('/journey/unlisted.js')[0], 404)

    def test_assets_reject_links_and_exposure(self):
        self.assertEqual(self.request('/serve.py')[0], 404)
        self.assertEqual(self.request('/%2e%2e/serve.py')[0], 404)
        self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[1]['Cache-Control'], 'no-store')

    def test_gateway_only_receives_confirmed_request(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        test_product = Path(self.temp.name).resolve() / 'product'
        test_product.mkdir()
        for filename in ('serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py'):
            shutil.copyfile(ROOT / 'product' / filename, test_product / filename)
        (test_product / 'coach_gateway.py').write_text("def ask(payload):\n    return {'answer': 'fictional answer'}\n")
        env = dict(os.environ, OPENAI_API_KEY='fictional-test-key')
        self.process = subprocess.Popen(['python3', '-B', str(test_product / 'serve.py'), '--empty', '--state', str(self.state), '--port', '0'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        url = self.process.stdout.readline().strip()
        self.assertTrue(url.startswith('http://127.0.0.1:'))
        self.port = int(url.split(':')[-1].strip('/'))
        self.origin = f'http://127.0.0.1:{self.port}'
        bootstrap = self.bootstrap()
        self.assertTrue(bootstrap['aiAvailable'])
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': bootstrap['csrf'], 'Content-Type': 'application/json'}
        self.assertEqual(self.request('/api/coach', 'POST', '{"confirmed":false}', headers)[0], 400)
        status, response_headers, body = self.request('/api/coach', 'POST', '{"confirmed":true}', headers)
        self.assertEqual(status, 200)
        self.assertRegex(response_headers.get('X-Pacefold-Request-Id', ''), r'^[0-9a-f]{16}$')
        self.assertEqual(json.loads(body), {'answer': 'fictional answer'})

    def test_source_status_for_fictional_invalid_and_missing_inputs(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        invalid = Path(self.temp.name) / 'invalid.xml'
        invalid.write_text('<unclosed')
        missing = Path(self.temp.name) / 'missing.csv'
        env = dict(os.environ)
        env.pop('OPENAI_API_KEY', None)
        self.process = subprocess.Popen(['python3', '-B', str(ROOT / 'product/serve.py'), '--state', str(self.state), '--apple', str(invalid), '--strong', str(missing)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        url = self.process.stdout.readline().strip()
        self.assertTrue(url.startswith('http://127.0.0.1:'))
        self.port = int(url.split(':')[-1].strip('/'))
        self.origin = f'http://127.0.0.1:{self.port}'
        bootstrap = self.bootstrap()
        self.assertEqual(bootstrap['sources'], {'apple': 'invalid', 'strong': 'missing'})
        self.assertEqual(bootstrap['history'], {'apple': {}, 'strong': {}})

    def test_transfer_size_and_oversized_request_preserves_data(self):
        csrf = self.bootstrap()['csrf']
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': csrf, 'Content-Type': 'application/json'}
        transfer = {'version': 1, 'days': [], 'events': [], 'fictional': 'é' * 600_000}
        body = json.dumps({'id': 'transfer', 'revision': 0, 'data': transfer}, ensure_ascii=False).encode('utf-8')
        self.assertGreater(len(body), 1024 * 1024)
        self.assertLess(len(body), 8 * 1024 * 1024)
        self.assertEqual(self.request('/api/save', 'POST', body, headers)[0], 200)
        oversized = dict(headers, **{'Content-Length': str(8 * 1024 * 1024 + 1)})
        self.assertEqual(self.request('/api/save', 'POST', b'', oversized)[0], 400)
        self.assertEqual(self.bootstrap()['modules']['transfer']['data'], transfer)

    def test_method_errors_are_safe_and_uncacheable(self):
        status, headers, body = self.request('/secret-value', 'PATCH')
        self.assertEqual(status, 501)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertNotIn(b'secret-value', body)
        status, headers, _ = self.request('/api/bootstrap', headers={'X-Pacefold': '1'})
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')

    def test_finish_css_is_served_if_present(self):
        asset = ROOT / 'product/live/finish.css'
        status, headers, _ = self.request('/finish.css')
        if asset.is_file() and not asset.is_symlink():
            self.assertEqual(status, 200)
            self.assertTrue(headers['Content-Type'].startswith('text/css'))
        else:
            self.assertEqual(status, 404)

    def test_finish_css_symlink_is_not_served(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        test_product = Path(self.temp.name).resolve() / 'product'
        test_product.mkdir()
        for filename in ('serve.py', 'apple.py', 'strong.py', 'coach_diagnostics.py'):
            shutil.copyfile(ROOT / 'product' / filename, test_product / filename)
        live = test_product / 'live'
        live.mkdir()
        outside = Path(self.temp.name).resolve() / 'fictional.css'
        outside.write_text('body { color: red }')
        (live / 'finish.css').symlink_to(outside)
        env = dict(os.environ)
        env.pop('OPENAI_API_KEY', None)
        self.process = subprocess.Popen(['python3', '-B', str(test_product / 'serve.py'), '--empty', '--state', str(self.state), '--port', '0'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        url = self.process.stdout.readline().strip()
        self.assertTrue(url.startswith('http://127.0.0.1:'))
        self.port = int(url.split(':')[-1].strip('/'))
        self.origin = f'http://127.0.0.1:{self.port}'
        self.assertEqual(self.request('/finish.css')[0], 404)
        self.assertNotIn('/finish.css', self.bootstrap()['assets'])

    def test_boundary_rejects_untrusted_requests(self):
        csrf = self.bootstrap()['csrf']
        self.assertEqual(self.request('/api/bootstrap')[0], 403)
        self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1', 'Origin': 'https://example.org'})[0], 403)
        self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1', 'Host': 'evil.example'})[0], 403)
        self.assertEqual(self.request('/private/product/journal.sqlite3')[0], 404)
        self.assertEqual(self.request('/../serve.py')[0], 404)
        self.assertEqual(self.request('/api/save', 'POST', '{}', {'Origin': 'https://example.org', 'X-Pacefold-CSRF': csrf, 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('/api/save', 'POST', '{}', {'Origin': self.origin, 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.request('/api/coach', 'POST', '{"confirmed":true}', {'Origin': self.origin, 'X-Pacefold-CSRF': csrf, 'Content-Type': 'application/json'})[0], 503)

    def test_startup_reports_safe_actionable_errors(self):
        # Failures should tell the user what to check without revealing paths.
        unsafe = Path(self.temp.name) / 'fictional-private-path'
        unsafe.write_text('fictional')
        unsafe.chmod(0o644)
        command = ['python3', '-B', str(ROOT / 'product/serve.py'), '--empty']
        result = subprocess.run(command + ['--state', str(unsafe)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('journal', result.stderr.lower())
        self.assertNotIn(str(unsafe), result.stderr)
        self.assertNotIn('Traceback', result.stderr)
        for port in ('-1', '65536', str(self.port)):
            result = subprocess.run(command + ['--state', str(self.state), '--port', port], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('port', result.stderr.lower())
            self.assertNotIn(str(self.state), result.stderr)
            self.assertNotIn('Traceback', result.stderr)

    def test_browser_open_failure_keeps_printed_address(self):
        script = '''import sys
from unittest.mock import patch
sys.path.insert(0, sys.argv.pop(1))
import serve
with patch.object(serve.webbrowser, "open", return_value=False), patch.object(serve.LocalServer, "serve_forever"):
    sys.exit(serve.main())
'''
        result = subprocess.run(['python3', '-B', '-c', script, str(ROOT / 'product'), '--empty', '--state', str(self.state), '--open'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0)
        self.assertIn('http://127.0.0.1:', result.stdout)
        self.assertIn('browser', result.stderr.lower())
        self.assertNotIn(str(self.state), result.stderr)

    def test_selected_source_is_read_once_and_other_source_skipped(self):
        # Avoid silently importing a default export or parsing a large export twice.
        chosen = Path(self.temp.name) / 'chosen.xml'
        chosen.write_text('fictional')
        script = '''import sys
from unittest.mock import patch
sys.path.insert(0, sys.argv.pop(1))
import serve
with patch.object(serve.apple, "read_apple", return_value={}) as a, patch.object(serve.strong, "read_strong") as s, patch.object(serve.LocalServer, "serve_forever"):
    result = serve.main(selected_only=True)
    assert a.call_count == 1 and s.call_count == 0
    sys.exit(result)
'''
        result = subprocess.run(['python3', '-B', '-c', script, str(ROOT / 'product'), '--state', str(self.state), '--apple', str(chosen)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_export_baseline_reaches_receiver_without_entering_history(self):
        # The receiver needs the export day, while browser history must not gain metadata.
        chosen = Path(self.temp.name) / 'fiction.xml'
        state = Path(self.temp.name) / 'baseline.sqlite3'
        marker = '<ExportDate value="2024-01-03 12:00:00 +0530"/>'
        reading = ('<Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Watch" '
                   'value="50" unit="count/min" startDate="2024-01-02 00:15:00 +0530" '
                   'endDate="2024-01-02 00:15:00 +0530"/>')
        script = '''import json, sys
from unittest.mock import patch
sys.path.insert(0, sys.argv.pop(1))
expected = sys.argv.pop(1)
import serve
import shortcut_sync
received = []
class Receiver:
    def __init__(self, state, **kwargs): received.append(kwargs)
    def start(self): pass
    def close(self): pass
def check(server):
    assert received == [{'export_date': expected} if expected else {}], received
    assert server.sources['apple'] == 'ready'
    assert '2024-01-03' not in json.dumps(server.history)
with patch.object(shortcut_sync, 'ShortcutSync', Receiver), patch.object(serve.sys, 'platform', 'darwin'), patch.object(serve.LocalServer, 'serve_forever', autospec=True, side_effect=check):
    assert serve.main(selected_only=True) == 0
'''
        for body, expected in ((marker + reading, '2024-01-03'), (reading, ''), (marker, ''),
                               (marker + marker + reading, '')):
            with self.subTest(expected=expected, body=body):
                chosen.write_text('<HealthData>' + body + '</HealthData>', encoding='utf-8')
                before = chosen.read_bytes()
                result = subprocess.run(['python3', '-B', '-c', script, str(ROOT / 'product'), expected,
                                         '--state', str(state), '--apple', str(chosen)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(chosen.read_bytes(), before)

    def test_invalid_selected_source_does_not_create_journal(self):
        bad = Path(self.temp.name) / 'bad.xml'
        bad.write_text('<unclosed')
        untouched = Path(self.temp.name) / 'new.sqlite3'
        script = 'import sys; sys.path.insert(0, sys.argv.pop(1)); import serve; raise SystemExit(serve.main(selected_only=True))'
        for selected in (bad, bad.with_suffix('.csv'), bad.with_name('missing.xml')):
            result = subprocess.run(['python3', '-B', '-c', script, str(ROOT / 'product'), '--state', str(untouched), '--apple', str(selected)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('export', result.stderr)
            self.assertNotIn(str(selected), result.stderr)
            self.assertFalse(untouched.exists())


if __name__ == '__main__':
    unittest.main()
