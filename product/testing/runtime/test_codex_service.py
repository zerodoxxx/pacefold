import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
MARKER = 'FICTIONAL_PRIVATE_MARKER'


class CodexServiceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name).resolve()
        bindir = root / 'bin'
        bindir.mkdir(mode=0o700)
        self.capture = root / 'capture.jsonl'
        executable = bindir / 'codex'
        executable.write_text(f'''#!{sys.executable}
import json, os, sys
from pathlib import Path
prompt = sys.stdin.read()
root = Path(os.environ['CODEX_HOME'])
with (root / 'capture.jsonl').open('a') as capture:
    capture.write(json.dumps(prompt) + '\\n')
if 'trigger failure' in prompt:
    print('login FICTIONAL_AUTH_SECRET', file=sys.stderr)
    sys.exit(1)
if 'generic failure' in prompt:
    print('FICTIONAL_AUTH_SECRET', file=sys.stderr)
    sys.exit(1)
if 'invalid output' in prompt:
    print('not json')
    sys.exit(0)
schema = json.loads(Path(sys.argv[sys.argv.index('--output-schema') + 1]).read_text())
if 'metrics' in schema['properties']:
    output = {{'metrics':['workouts'], 'periods':[{{'from':'2025-01-01','to':'2025-01-31'}}], 'groupBy':'period', 'exercise':'', 'clarification':''}}
else:
    data = json.loads(prompt.rsplit('\\n', 1)[1])
    output = {{'answer': 'Evidence received ' + ' '.join(data['evidence'])}}
print(json.dumps(output))
''')
        executable.chmod(0o700)
        self.claude_capture = root / 'claude-capture.jsonl'
        claude = bindir / 'claude'
        claude.write_text(f'''#!{sys.executable}
import json, os, sys
from pathlib import Path
prompt = sys.stdin.read()
with (Path(os.environ['HOME']) / 'claude-capture.jsonl').open('a') as capture:
    capture.write(json.dumps(prompt) + '\\n')
if 'trigger failure' in prompt:
    print('FICTIONAL_AUTH_SECRET', file=sys.stderr)
    sys.exit(1)
schema = json.loads(sys.argv[sys.argv.index('--json-schema') + 1])
if 'metrics' in schema['properties']:
    output = {{'metrics':['workouts'], 'periods':[{{'from':'2025-01-01','to':'2025-01-31'}}], 'groupBy':'period', 'exercise':'', 'clarification':''}}
else:
    data = json.loads(prompt.rsplit('\\n', 1)[1])
    output = {{'answer':'Evidence received ' + ' '.join(data['evidence'])}}
print(json.dumps({{'type':'result', 'subtype':'success', 'is_error':False, 'structured_output':output}}))
''')
        claude.chmod(0o700)
        strong = root / 'strong.csv'
        strong.write_text('Date,Workout Name,Exercise Name,Weight,Reps\n'
                          f'2025-01-03 09:00:00,{MARKER},Squat,20,5\n'
                          '2025-01-05 09:00:00,Session,Squat,20,5\n'
                          '2025-03-01 09:00:00,Session,Squat,20,5\n')
        env = {'HOME': str(root), 'CODEX_HOME': str(root), 'PATH': str(bindir), 'LANG': 'C.UTF-8'}
        self.server_args = ['--apple', str(root / 'missing.xml'), '--strong', str(strong), '--state', str(root / 'journal.sqlite3'), '--port', '0']
        self.server_env = env
        self.start_server()

    def start_server(self, missing_claude=False):
        serve = str(ROOT / 'product/serve.py')
        if missing_claude:
            launcher = ("import runpy, sys; sys.path.insert(0, sys.argv[1]); "
                        "import claude_cli; claude_cli.find_claude = lambda: None; "
                        "sys.argv = [sys.argv[2]] + sys.argv[3:]; runpy.run_path(sys.argv[0], run_name='__main__')")
            command = [sys.executable, '-B', '-c', launcher, str(ROOT / 'product'), serve, *self.server_args]
        else:
            command = [sys.executable, '-B', serve, *self.server_args]
        self.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self.server_env)
        self.origin = self.process.stdout.readline().strip().rstrip('/')
        self.port = int(self.origin.rsplit(':', 1)[1])
        _, self.bootstrap = self.request('/api/bootstrap', headers={'X-Pacefold': '1'})
        self.headers = {'Origin': self.origin, 'X-Pacefold-CSRF': self.bootstrap['csrf'], 'Content-Type': 'application/json'}

    def tearDown(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        self.temp.cleanup()

    def request(self, path, method='GET', payload=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request(method, path, json.dumps(payload) if payload is not None else None, headers or {})
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def test_confirmed_codex_question_without_api_key(self):
        self.assertTrue(self.bootstrap['codexAvailable'])
        self.assertFalse(self.bootstrap['aiAvailable'])
        self.assertFalse(self.capture.exists())
        journal = {'id':'today', 'revision':0, 'data':{'version':1, 'days':{'2025-01-03':{'note':MARKER}}}}
        self.assertEqual(self.request('/api/save', 'POST', journal, self.headers)[0], 200)
        status, body = self.request('/api/coach/codex', 'POST', {'question':'January workouts?', 'confirmed':True}, self.headers)
        self.assertEqual(status, 200)
        self.assertIn('2 sessions', body['answer'])
        self.assertIn('2025-01-01', body['answer'])
        self.assertTrue(any('2 sessions' in item for item in body['evidence']))
        captured = self.capture.read_text()
        self.assertEqual(len(captured.splitlines()), 2)
        self.assertNotIn(MARKER, captured)
        self.assertNotIn(MARKER, json.dumps(body))

    def test_successful_codex_response_has_request_identifier(self):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request('POST', '/api/coach/codex',
                           json.dumps({'question': 'January workouts?', 'confirmed': True}),
                           self.headers)
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        self.assertRegex(response.getheader('X-Pacefold-Request-Id', ''), r'^[0-9a-f]{16}$')
        response.read()
        connection.close()

    def test_guards_and_sanitized_failures(self):
        request = lambda payload, headers: self.request('/api/coach/codex', 'POST', payload, headers)
        self.assertEqual(request({'question':'hi', 'confirmed':True}, {})[0], 403)
        self.assertEqual(request({'question':'hi', 'confirmed':True}, {**self.headers, 'Origin':'http://localhost:1'})[0], 403)
        self.assertEqual(request({'question':'hi', 'confirmed':True}, {**self.headers, 'X-Pacefold-CSRF':'wrong'})[0], 403)
        self.assertEqual(request({'question':'hi', 'confirmed':False}, self.headers)[0], 400)
        self.assertEqual(request({'question':'', 'confirmed':True}, self.headers), (400, {'error':'invalid_input'}))
        self.assertEqual(request({'question':'x' * 17000, 'confirmed':True}, self.headers)[0], 400)
        self.assertFalse(self.capture.exists())
        self.assertEqual(request({'question':'trigger failure', 'confirmed':True}, self.headers), (503, {'error':'login'}))
        self.assertEqual(len(self.capture.read_text().splitlines()), 1)
        self.assertEqual(request({'question':'generic failure', 'confirmed':True}, self.headers), (503, {'error':'unavailable'}))
        self.assertEqual(request({'question':'invalid output', 'confirmed':True}, self.headers), (503, {'error':'invalid_response'}))

    def test_explicit_claude_request_uses_only_calculated_evidence(self):
        self.assertTrue(self.bootstrap['claudeAvailable'])
        journal = {'id':'today', 'revision':0, 'data':{'version':1, 'days':{'2025-01-03':{'note':MARKER}}}}
        self.assertEqual(self.request('/api/save', 'POST', journal, self.headers)[0], 200)
        status, body = self.request('/api/coach/claude', 'POST', {'question':'January workouts?', 'confirmed':True}, self.headers)
        self.assertEqual(status, 200)
        self.assertIn('2 sessions', body['answer'])
        prompts = [json.loads(line) for line in self.claude_capture.read_text().splitlines()]
        self.assertEqual(len(prompts), 2)
        self.assertTrue(all(MARKER not in prompt for prompt in prompts))
        self.assertTrue(all(str(self.temp.name) not in prompt for prompt in prompts))
        self.assertNotIn(MARKER, json.dumps(body))
        self.assertFalse(self.capture.exists())

    def test_claude_rejects_unconfirmed_and_does_not_fallback_on_failure(self):
        path = '/api/coach/claude'
        self.assertEqual(self.request(path, 'POST', {'question':'hi', 'confirmed':False}, self.headers)[0], 400)
        self.assertEqual(self.request(path, 'POST', {'question':'', 'confirmed':True}, self.headers)[0], 400)
        self.assertFalse(self.claude_capture.exists())
        status, body = self.request(path, 'POST', {'question':'trigger failure', 'confirmed':True}, self.headers)
        self.assertEqual(status, 503)
        self.assertEqual(len(self.claude_capture.read_text().splitlines()), 1)
        self.assertNotIn('FICTIONAL_AUTH_SECRET', json.dumps(body))
        self.assertFalse(self.capture.exists())

    def test_missing_claude_does_not_fallback(self):
        self.process.terminate()
        self.process.communicate(timeout=5)
        self.start_server(missing_claude=True)
        self.assertFalse(self.bootstrap['claudeAvailable'])
        status, body = self.request('/api/coach/claude', 'POST', {'question':'January workouts?', 'confirmed':True}, self.headers)
        self.assertEqual((status, body), (503, {'error':'missing'}))
        self.assertFalse(self.claude_capture.exists())
        self.assertFalse(self.capture.exists())
