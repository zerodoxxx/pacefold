"""The real Coach routes keep useful diagnostics without recording private text."""
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'product'))
import coach_diagnostics
import coach_gateway
import codex_cli
import serve

MARKER = 'FICTIONAL_PRIVATE_SENTINEL'


class ProviderResponse:
    status = 200

    def read(self, limit):
        return json.dumps({'status': 'completed', 'output': [{'type': 'message', 'content': [
            {'type': 'output_text', 'text': MARKER}]}]}).encode()


class ProviderConnection:
    status = 200

    def __init__(self, host, timeout):
        pass

    def request(self, method, path, body, headers):
        pass

    def getresponse(self):
        response = ProviderResponse()
        response.status = self.status
        return response

    def close(self):
        pass


class CoachLoggingTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name).resolve()
        self.log_path = root / 'logs' / 'coach.jsonl'
        binary = root / 'codex'
        binary.write_text(f'''#!{sys.executable}
import json, sys
from pathlib import Path
prompt = sys.stdin.read()
if 'trigger failure' in prompt:
    print('{MARKER}', file=sys.stderr)
    sys.exit(7)
schema = json.loads(Path(sys.argv[sys.argv.index('--output-schema') + 1]).read_text())
if 'metrics' in schema['properties']:
    result = {{'metrics':['workouts'], 'periods':[{{'from':'2025-01-01','to':'2025-01-31'}}], 'groupBy':'period', 'exercise':'', 'clarification':''}}
else:
    result = {{'answer':'{MARKER}'}}
print(json.dumps(result))
''')
        binary.chmod(0o700)
        self.finder = patch.object(codex_cli, 'find_codex', return_value=str(binary))
        self.finder.start()
        self.addCleanup(self.finder.stop)
        self.key = patch.dict(os.environ, {'OPENAI_API_KEY': MARKER})
        self.key.start()
        self.addCleanup(self.key.stop)
        self.transport = patch.object(coach_gateway.http.client, 'HTTPSConnection', ProviderConnection)
        self.transport.start()
        self.addCleanup(self.transport.stop)
        self.server = serve.LocalServer(('127.0.0.1', 0), serve.Handler)
        self.server.db = serve.journal(root / 'journal.sqlite3', ())
        self.server.db_lock = threading.Lock()
        self.server.codex_lock = threading.Lock()
        self.server.csrf = 'fictional-csrf'
        self.server.codex_available = True
        self.server.codex_error = codex_cli.CodexError
        self.server.gateway = coach_gateway
        self.server.coach_log = coach_diagnostics.CoachLog(root / 'journal.sqlite3', inputs=())
        self.server.sources = {'apple': 'skipped', 'strong': 'ready'}
        self.server.history = {'apple': {}, 'strong': {'sessions': [
            {'start': '2025-01-03 09:00:00', 'sets': [], 'note': MARKER},
            {'start': '2025-01-05 09:00:00', 'sets': []}]}}
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.close_server)
        self.origin = f'http://127.0.0.1:{self.server.server_port}'
        self.headers = {'Origin': self.origin, 'X-Pacefold-CSRF': self.server.csrf,
                        'Content-Type': 'application/json'}

    def close_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()
        self.server.db.close()

    def request(self, path, payload=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        connection.request('POST' if payload is not None else 'GET', path,
                           json.dumps(payload) if payload is not None else None, headers or {})
        response = connection.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return result

    def events(self):
        return [json.loads(line) for line in self.log_path.read_text().splitlines()]

    def check_id(self, headers):
        value = headers.get('X-Pacefold-Request-Id', '')
        self.assertRegex(value, r'^[0-9a-f]{16}$')
        return value

    def check_events(self, events):
        for event in events:
            self.assertRegex(event['timestamp'], r'^\d{4}-\d{2}-\d{2}T.*\+00:00$')
            if event['stage'] != 'start':
                self.assertGreaterEqual(event['duration_ms'], 0)
                self.assertIn(event['outcome'], ('ok', 'failed'))

    def test_codex_success_and_failure_have_correlated_safe_events(self):
        status, headers, body = self.request('/api/coach/codex',
            {'question': 'January workouts ' + MARKER, 'confirmed': True}, self.headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)['answer'], MARKER)
        success = self.check_id(headers)
        status, headers, _ = self.request('/api/coach/codex',
            {'question': 'trigger failure ' + MARKER, 'confirmed': True}, self.headers)
        self.assertEqual(status, 503)
        failed = self.check_id(headers)
        self.assertNotEqual(success, failed)
        events = self.events()
        self.assertNotIn(MARKER, json.dumps(events))
        self.check_events(events)
        self.assertEqual([e['stage'] for e in events if e['request_id'] == success],
                         ['start', 'plan', 'history', 'answer', 'finish'])
        failures = [e for e in events if e['request_id'] == failed]
        self.assertEqual([e['stage'] for e in failures], ['start', 'plan', 'finish'])
        self.assertEqual(next(e for e in failures if e['stage'] == 'plan')['exit_code'], 7)
        self.assertEqual(failures[-1]['status'], 503)
        self.assertEqual(failures[-1]['outcome'], 'failed')
        self.assertTrue(all(e['provider'] == 'codex' for e in events))

    def test_openai_success_and_http_error_have_correlated_safe_events(self):
        payload = {'question': 'How was sleep ' + MARKER,
                   'summary': {'from': '2024-01-01', 'to': '2024-01-07',
                               'sleepDays': 3, 'medianSleepMinutes': 390}, 'confirmed': True}
        status, headers, body = self.request('/api/coach', payload, self.headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)['answer'], MARKER)
        success = self.check_id(headers)
        with patch.object(ProviderConnection, 'status', 429):
            status, headers, _ = self.request('/api/coach', payload, self.headers)
        self.assertEqual(status, 503)
        failed = self.check_id(headers)
        self.assertNotEqual(success, failed)
        events = self.events()
        self.assertNotIn(MARKER, json.dumps(events))
        self.check_events(events)
        for identifier in (success, failed):
            self.assertEqual([e['stage'] for e in events if e['request_id'] == identifier],
                             ['start', 'openai', 'finish'])
        upstream = next(e for e in events if e['request_id'] == failed and e['stage'] == 'openai')
        self.assertEqual(upstream['http_status'], 429)
        self.assertEqual(upstream['error'], 'provider_http')
        for path in ('/logs/coach.jsonl', '/private/product/logs/coach.jsonl'):
            self.assertEqual(self.request(path)[0], 404)

    def test_untrusted_and_other_requests_are_not_logged(self):
        self.assertEqual(self.request('/api/bootstrap', headers={'X-Pacefold': '1'})[0], 200)
        status, headers, _ = self.request('/api/coach/codex', {'question': MARKER, 'confirmed': True}, {})
        self.assertEqual(status, 403)
        self.assertNotIn('X-Pacefold-Request-Id', headers)
        self.assertEqual(self.request('/private/test')[0], 404)
        self.assertFalse(self.log_path.exists())

    def test_unsafe_destination_does_not_block_provider(self):
        target = Path(self.temp.name) / 'unsafe'
        target.mkdir()
        (Path(self.temp.name) / 'logs').symlink_to(target, target_is_directory=True)
        status, headers, body = self.request('/api/coach',
            {'question': 'Sleep ' + MARKER, 'summary': {'from': '2024-01-01', 'to': '2024-01-07',
             'sleepDays': 2, 'medianSleepMinutes': 390}, 'confirmed': True}, self.headers)
        self.assertEqual(status, 200)
        self.check_id(headers)
        self.assertEqual(json.loads(body)['answer'], MARKER)
        self.assertEqual(list(target.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
