import http.client
import json
import sqlite3
from pathlib import Path
import sys
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from phone_validation import validate_upload
import serve


class ValidationTest(unittest.TestCase):
    def test_accepts_versions_and_rejects_invalid_payloads(self):
        valid = b'{"version":2,"days":[{"date":"2026-01-01","hrvSDNNMs":0}],"events":[]}'
        self.assertEqual(validate_upload(valid)['days'][0]['hrvSDNNMs'], 0)
        invalid = [
            b'{"version":1,"days":[{"date":"2026-01-01","weightKg":70}],"events":[]}',
            b'{"version":true,"days":[],"events":[]}',
            b'{"version":1,"version":1,"days":[],"events":[]}',
            b'{"version":1,"days":[{"date":"2026-02-30"}],"events":[]}',
            b'{"version":2,"days":[{"date":"2026-01-01","weightKg":NaN}],"events":[]}',
            b'{"version":1,"days":[{"date":"2026-01-01","steps":1},{"date":"2026-01-01","steps":2}],"events":[]}',
            b'{"version":1,"days":[],"events":[]}',
            b'{"version":2,"days":[{"date":"2026-01-01","unknown":1}],"events":[]}',
            b'{"version":2,"days":[{"date":"2026-01-01","weightKg":0}],"events":[]}',
            b'{"version":1,"days":[],"events":[{"id":"12345678-1234-1234-1234-123456789abc","at":"2026-01-01T12:00:00Z","kind":"smoked"},{"id":"12345678-1234-1234-1234-123456789abc","at":"2026-01-01T12:00:00Z","kind":"craving"}]}',
            b' ' * (2 * 1024 * 1024 + 1),
        ]
        for raw in invalid:
            with self.subTest(raw=raw[:100]), self.assertRaises(ValueError):
                validate_upload(raw)


class FakeSync:
    def control(self, request):
        if request != {'action': 'status'}:
            raise ValueError('bad')
        return {'paired': False}


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.server = serve.LocalServer(('127.0.0.1', 0), serve.Handler)
        self.server.csrf = 'fictional-token'
        self.server.db = sqlite3.connect(':memory:', check_same_thread=False)
        self.server.db.execute('CREATE TABLE modules (id TEXT PRIMARY KEY, version INTEGER, revision INTEGER, data TEXT)')
        self.server.db_lock = threading.Lock()
        self.server.coach_log = type('CoachLog', (), {'cleanup_if_due': lambda self: None})()
        self.server.phone_sync = FakeSync()
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.server.db.close()

    def request(self, headers):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port)
        connection.request('POST', '/api/phone-sync', '{"action":"status"}', headers)
        response = connection.getresponse()
        status, body = response.status, json.loads(response.read())
        connection.close()
        return status, body

    def test_transfer_v2_saves_while_other_modules_reject_v2(self):
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': 'fictional-token', 'Content-Type': 'application/json'}
        def save(name):
            connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
            payload = {'id': name, 'revision': 0, 'data': {'version': 2, 'days': [{'date': '2026-01-01', 'weightKg': 70}], 'events': []}}
            connection.request('POST', '/api/save', json.dumps(payload), headers)
            response = connection.getresponse()
            status = response.status
            response.read()
            connection.close()
            return status
        self.assertEqual(save('transfer'), 200)
        self.assertEqual(save('today'), 400)
        self.assertEqual(serve.read_modules(self.server.db)['transfer']['data']['version'], 2)

    def test_control_requires_trusted_origin_and_token_and_enabled_sync(self):
        headers = {'Origin': self.origin, 'X-Pacefold-CSRF': 'fictional-token', 'Content-Type': 'application/json'}
        self.assertEqual(self.request(headers), (200, {'paired': False}))
        self.assertEqual(self.request({**headers, 'Origin': 'http://example.com'})[0], 403)
        self.assertEqual(self.request({**headers, 'X-Pacefold-CSRF': 'wrong'})[0], 403)
        self.server.phone_sync = None
        self.assertEqual(self.request(headers)[0], 404)


if __name__ == '__main__':
    unittest.main()
