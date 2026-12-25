"""Nutrition requests need consent and the same local boundary as other writes."""
import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'product'))
import serve


class NutritionEndpointTest(unittest.TestCase):
    def setUp(self):
        self.server = serve.LocalServer(('127.0.0.1', 0), serve.Handler)
        self.server.csrf = 'fictional-csrf'
        self.server.codex_lock = threading.Lock()
        self.server.coach_log = types.SimpleNamespace(cleanup_if_due=lambda: None)
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.close_server)
        self.origin = f'http://127.0.0.1:{self.server.server_port}'
        self.headers = {'Origin': self.origin, 'X-Pacefold-CSRF': self.server.csrf,
                        'Content-Type': 'application/json'}
        self.payload = {'confirmed': True, 'summary': {'fictional': 1}}
        self.result = {'kcal': 2100, 'proteinG': 110, 'rationale': 'Fictional estimate', 'provider': 'openai'}
        self.provider = Mock(return_value=self.result)
        self.module = patch.dict(sys.modules, {'nutrition_suggest': types.SimpleNamespace(suggest=self.provider)})
        self.module.start()
        self.addCleanup(self.module.stop)

    def close_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()

    def request(self, payload, headers=None, raw=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        conn.request('POST', '/api/nutrition/suggest', raw if raw is not None else json.dumps(payload),
                     self.headers if headers is None else headers)
        res = conn.getresponse()
        result = res.status, json.loads(res.read())
        conn.close()
        return result

    def test_local_boundary_and_confirmation_before_provider(self):
        self.assertEqual(self.request(self.payload, {**self.headers, 'Origin': 'http://evil.test'})[0], 403)
        self.assertEqual(self.request(self.payload, {**self.headers, 'X-Pacefold-CSRF': 'bad'})[0], 403)
        for consent in (False, None, 1, 'true'):
            self.assertEqual(self.request({'confirmed': consent, 'summary': {}})[0], 400)
        self.provider.assert_not_called()

    def test_success_and_no_logs_or_journal_access(self):
        status, result = self.request(self.payload)
        self.assertEqual((status, result), (200, self.result))
        self.provider.assert_called_once_with(self.payload)

    def test_invalid_unavailable_and_unexpected_errors_fail_closed(self):
        for error, expected in ((ValueError('secret marker'), 400), (RuntimeError('secret marker'), 503),
                                (Exception('secret marker'), 503)):
            self.provider.side_effect = error
            status, body = self.request(self.payload)
            self.assertEqual(status, expected)
            self.assertNotIn('secret marker', json.dumps(body))
        self.provider.side_effect = None
        self.provider.return_value = {'kcal': float('nan'), 'proteinG': 50, 'rationale': '', 'provider': 'openai'}
        self.assertEqual(self.request(self.payload)[0], 503)

    def test_busy_and_bounded_body(self):
        self.server.codex_lock.acquire()
        try:
            self.assertEqual(self.request(self.payload)[0], 429)
        finally:
            self.server.codex_lock.release()
        self.assertEqual(self.request(None, raw=json.dumps({'x': 'a' * 4096}))[0], 400)
        self.provider.assert_not_called()

    def test_nutrition_script_is_allowlisted(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(serve, 'LIVE', Path(tmp)):
            asset = Path(tmp) / 'nutrition' / 'suggestions.js'
            asset.parent.mkdir()
            asset.write_text('// fictional asset', encoding='utf-8')
            conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
            conn.request('GET', '/nutrition/suggestions.js')
            res = conn.getresponse()
            self.assertEqual((res.status, res.read()), (200, b'// fictional asset'))
            conn.close()


if __name__ == '__main__':
    unittest.main()
