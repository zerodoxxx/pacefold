"""The gateway must never send unreviewed records or reveal provider failures."""
import copy
import json
import unittest
from unittest.mock import patch

from product import coach_gateway


PAYLOAD = {
    'question': 'How can I fit strength training around short sleep?',
    'summary': {'from': '2024-01-01', 'to': '2024-01-07',
                'sleepDays': 3, 'medianSleepMinutes': 390,
                'workoutDays': 2, 'sessions': 2},
    'confirmed': True,
}


class Response:
    status = 200

    def read(self, limit):
        return json.dumps({'status': 'completed', 'output': [
            {'type': 'reasoning'}, {'type': 'message', 'content': [
                {'type': 'output_text', 'text': 'Consider your schedule.'}]}]}).encode()


class Connection:
    calls = []

    def __init__(self, host, timeout):
        self.host, self.timeout = host, timeout
        self.calls.append(self)

    def request(self, method, path, body, headers):
        self.method, self.path, self.body, self.headers = method, path, body, headers

    def getresponse(self):
        return Response()

    def close(self):
        pass


class GatewayTests(unittest.TestCase):
    def setUp(self):
        Connection.calls.clear()
        self.env = patch.dict('os.environ', {'OPENAI_API_KEY': 'fake-secret'}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.transport = patch('http.client.HTTPSConnection', Connection)
        self.transport.start()
        self.addCleanup(self.transport.stop)

    def test_only_confirmed_preview_reaches_fixed_endpoint(self):
        result = coach_gateway.ask(copy.deepcopy(PAYLOAD))
        self.assertEqual(result, {'answer': 'Consider your schedule.'})
        call = Connection.calls[0]
        self.assertEqual((call.host, call.path, call.method), ('api.openai.com', '/v1/responses', 'POST'))
        body = json.loads(call.body)
        self.assertFalse(body['store'])
        self.assertEqual(body['model'], 'gpt-6-luna')
        self.assertEqual(json.loads(body['input']), {'question': PAYLOAD['question'], 'summary': PAYLOAD['summary']})
        self.assertNotIn('fake-secret', call.body.decode())
        self.assertNotIn('private-note-sentinel', call.body.decode())

    def test_rejects_unreviewed_private_fields_and_invalid_payloads(self):
        mutations = [
            {'confirmed': False}, {'confirmed': 1}, {'transcript': 'private-note-sentinel'},
            {'question': ''}, {'question': 'Email me at example@example.com'},
            {'question': 'Visit https://example.com'}, {'question': 'Call me at +1 212 555 1212'}, {'question': 'Key sk-12345678901234567890'},
            {'question': 'hello\nsecret'},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'sleepDays': 2, 'medianSleepMinutes': 10**400}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'notes': 'private-note-sentinel', 'sleepDays': 2, 'medianSleepMinutes': 400}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'sleepDays': 1, 'medianSleepMinutes': 400}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'sleepDays': True, 'medianSleepMinutes': 400}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'sleepDays': 2, 'medianSleepMinutes': float('nan')}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'sleepDays': 2}},
            {'summary': {'from': '2024-02-30', 'to': '2024-03-07', 'sleepDays': 2, 'medianSleepMinutes': 400}},
            {'summary': {'from': '2024-01-07', 'to': '2024-01-01', 'sleepDays': 2, 'medianSleepMinutes': 400}},
            {'summary': {'from': '2024-01-01', 'to': '2024-01-07', 'workoutDays': 2, 'sessions': 1}},
        ]
        for changes in mutations:
            with self.subTest(changes=changes):
                payload = copy.deepcopy(PAYLOAD)
                payload.update(changes)
                with self.assertRaises(ValueError):
                    coach_gateway.ask(payload)
        self.assertEqual(Connection.calls, [])

    def test_question_may_include_the_previewed_date_range(self):
        payload = copy.deepcopy(PAYLOAD)
        payload['question'] = 'What happened between 2024-01-01 and 2024-01-07?'
        self.assertEqual(coach_gateway.ask(payload), {'answer': 'Consider your schedule.'})

    def test_missing_key_and_transport_failures_are_sanitized(self):
        with patch.dict('os.environ', {}, clear=True):
            with self.assertRaises(RuntimeError) as caught:
                coach_gateway.ask(PAYLOAD)
            self.assertNotIn('fake-secret', str(caught.exception))
        with patch('http.client.HTTPSConnection', side_effect=TimeoutError('fake-secret private-body')):
            with self.assertRaises(RuntimeError) as caught:
                coach_gateway.ask(PAYLOAD)
            self.assertNotIn('fake-secret', str(caught.exception))
            self.assertNotIn('private-body', str(caught.exception))

    def test_failed_or_refused_response_never_leaks_body(self):
        class BadResponse(Response):
            status = 500
            def read(self, limit):
                return b'fake-secret private-body'
        with patch.object(Connection, 'getresponse', return_value=BadResponse()):
            with self.assertRaises(RuntimeError) as caught:
                coach_gateway.ask(PAYLOAD)
        self.assertNotIn('private-body', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
