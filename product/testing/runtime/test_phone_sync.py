import http.client
import hashlib
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from phone_sync import PhoneSync

class PhoneSyncTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.state = Path(self.temp.name) / 'journal.sqlite3'
        self.sync = PhoneSync(self.state, '127.0.0.1', 0, _test_loopback=True)
        self.sync.start()

    def tearDown(self):
        self.sync.close()
        self.temp.cleanup()

    def request(self, path, data, key=None):
        conn = http.client.HTTPSConnection('127.0.0.1', self.sync.port, context=ssl._create_unverified_context(), timeout=5)
        headers = {'Content-Type': 'application/json'}
        if key:
            headers['Authorization'] = 'Bearer ' + key
        conn.request('POST', path, data, headers)
        response = conn.getresponse()
        body = json.loads(response.read())
        conn.close()
        return response.status, body

    def pair(self):
        with patch('phone_sync.make_qr', return_value='data:image/png;base64,AA=='):
            self.sync.control({'action':'pair'})
        code = self.sync._pair_code
        status, body = self.request('/pair', json.dumps({'code':code}))
        self.assertEqual(status, 200)
        self.assertEqual(self.request('/pair', json.dumps({'code':code}))[0], 401)
        return body['key']

    def test_delivery_replay_restart_and_revocation(self):
        key = self.pair()
        payload = b'{"version":1,"days":[{"date":"2025-01-01","steps":42}],"events":[]}'
        self.assertEqual(self.request('/inbox', payload, 'bad')[0], 401)
        self.assertEqual(self.request('/inbox', b'not json', key)[0], 400)
        self.assertEqual(self.request('/inbox', payload, key)[0], 202)
        self.assertEqual(self.request('/inbox', payload, key)[1]['status'], 'pending')
        pending = self.sync.control({'action':'status'})['pending']
        self.sync.close()
        self.sync = PhoneSync(self.state, '127.0.0.1', 0, _test_loopback=True)
        self.sync.start()
        self.assertEqual(self.sync.control({'action':'status'})['pending'], pending)
        with self.assertRaises(ValueError):
            self.sync.control({'action':'ack','id':'wrong'})
        self.sync.control({'action':'ack','id':pending['id']})
        self.assertEqual(self.request('/inbox', payload, key)[1]['status'], 'applied')
        self.sync.control({'action':'revoke'})
        self.assertEqual(self.request('/inbox', payload, key)[0], 401)

    def test_expired_pair_and_forbidden_binding(self):
        with self.assertRaises(ValueError):
            PhoneSync(self.state, '0.0.0.0', 8743)
        with patch('phone_sync.make_qr', return_value='data:image/png;base64,AA=='):
            self.sync.control({'action':'pair'})
        code = self.sync._pair_code
        self.sync._pair_expiry = 0
        self.assertEqual(self.request('/pair', json.dumps({'code':code}))[0], 401)

    def test_lock_blocks_other_process_and_releases_on_close(self):
        script = """import sys
sys.path.insert(0, sys.argv[1])
from phone_sync import PhoneSync
try:
    s = PhoneSync(sys.argv[2], '127.0.0.1', 0, _test_loopback=True)
except (OSError, ValueError):
    sys.exit(2)
s.close()
"""
        def other():
            return subprocess.run([sys.executable, '-c', script, str(Path(__file__).resolve().parents[2]), str(self.state)], capture_output=True).returncode
        self.assertEqual(other(), 2)
        self.sync.close()
        with self.assertRaises(ValueError):
            self.sync.control({'action': 'status'})
        self.assertEqual(other(), 0)

    def test_qr_pin_matches_tls_peer_and_busy_is_rejected(self):
        captured = []
        with patch('phone_sync.make_qr', side_effect=lambda data: captured.append(data) or 'data:image/png;base64,AA=='):
            self.sync.control({'action': 'pair'})
        with socket.create_connection(('127.0.0.1', self.sync.port), timeout=5) as raw:
            with ssl._create_unverified_context().wrap_socket(raw, server_hostname='localhost') as secured:
                self.assertEqual(hashlib.sha256(secured.getpeercert(binary_form=True)).hexdigest(), captured[0]['pin'])
        key = self.request('/pair', json.dumps({'code': captured[0]['code']}))[1]['key']
        payload = b'{"version":1,"days":[{"date":"2025-01-01","steps":42}],"events":[]}'
        other = b'{"version":1,"days":[{"date":"2025-01-01","steps":43}],"events":[]}'
        self.assertEqual(self.request('/inbox', payload, key)[0], 202)
        self.assertEqual(self.request('/inbox', other, key)[0], 409)
        self.assertEqual(self.request('/unknown', b'{}', key)[0], 404)

    def test_startup_error_releases_lock(self):
        self.sync.close()
        self.sync = PhoneSync(self.state, '127.0.0.1', 0, _test_loopback=True)
        with patch.object(ssl.SSLContext, 'load_cert_chain', side_effect=ssl.SSLError('test')):
            with self.assertRaises(ssl.SSLError):
                self.sync.start()
        replacement = PhoneSync(self.state, '127.0.0.1', 0, _test_loopback=True)
        replacement.close()

    def test_failed_certificate_generation_releases_lock(self):
        self.sync.close()
        fresh = Path(self.temp.name) / 'other.sqlite3'
        with patch('phone_sync.subprocess.run', side_effect=subprocess.SubprocessError('test')):
            with self.assertRaises(subprocess.SubprocessError):
                PhoneSync(fresh, '127.0.0.1', 0, _test_loopback=True)
        replacement = PhoneSync(fresh, '127.0.0.1', 0, _test_loopback=True)
        replacement.close()

if __name__ == '__main__':
    unittest.main()
