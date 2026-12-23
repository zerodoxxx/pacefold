import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import codex_cli


class CodexTransportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fake = self.root / 'codex'
        self.capture = self.root / 'capture.json'
        self.fake.write_text('''#!/usr/bin/python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
schema = Path(args[args.index('--output-schema') + 1])
Path(%r).write_text(json.dumps({'args':args, 'cwd':os.getcwd(), 'env':dict(os.environ), 'stdin':sys.stdin.read(), 'schema':json.loads(schema.read_text()), 'mode':schema.stat().st_mode & 0o777}))
print(json.dumps({'answer':'3'}))
''' % str(self.capture))
        self.fake.chmod(0o755)
        self.patch = patch.object(codex_cli, 'find_codex', return_value=str(self.fake))
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def test_invokes_real_process_with_safe_context_and_stdin(self):
        schema = {'type':'object', 'properties':{'answer':{'type':'string'}}}
        with patch.dict(os.environ, {'PACEFOLD_SECRET_TEST':'secret'}, clear=False):
            result = codex_cli.run_codex('fictional prompt', schema)
        self.assertEqual(result, {'answer':'3'})
        captured = json.loads(self.capture.read_text())
        self.assertEqual(captured['stdin'], 'fictional prompt')
        self.assertEqual(captured['schema'], schema)
        self.assertEqual(captured['mode'], 0o600)
        self.assertNotIn('PACEFOLD_SECRET_TEST', captured['env'])
        self.assertIn('--ephemeral', captured['args'])
        self.assertIn('--ignore-user-config', captured['args'])
        self.assertNotIn('fictional prompt', captured['args'])
        self.assertFalse(Path(captured['cwd']).exists())

    def test_invalid_output_missing_and_timeout_are_safe(self):
        self.fake.write_text('#!/usr/bin/python3\nprint("sensitive error")\n')
        with self.assertRaises(codex_cli.CodexError) as error:
            codex_cli.run_codex('fictional', {})
        self.assertEqual(error.exception.code, 'invalid_response')
        self.assertNotIn('sensitive', str(error.exception))
        with patch.object(codex_cli, 'find_codex', return_value=None):
            with self.assertRaises(codex_cli.CodexError) as error:
                codex_cli.run_codex('fictional', {})
            self.assertEqual(error.exception.code, 'missing')
        self.fake.write_text('#!/usr/bin/python3\nimport signal\nsignal.pause()\n')
        with patch.object(codex_cli, '_TIMEOUT', 0.02):
            with self.assertRaises(codex_cli.CodexError) as error:
                codex_cli.run_codex('fictional', {})
            self.assertEqual(error.exception.code, 'timeout')

    def test_provider_failures_and_oversized_output_are_not_disclosed(self):
        self.fake.write_text('#!/usr/bin/python3\nimport sys\nsys.stderr.write("not authenticated, private detail")\nsys.exit(1)\n')
        with self.assertRaises(codex_cli.CodexError) as error:
            codex_cli.run_codex('fictional', {})
        self.assertEqual(error.exception.code, 'login')
        self.assertNotIn('private detail', str(error.exception))
        self.fake.write_text('#!/usr/bin/python3\nimport sys\nsys.stdout.write("x" * 300000)\n')
        with self.assertRaises(codex_cli.CodexError) as error:
            codex_cli.run_codex('fictional', {})
        self.assertEqual(error.exception.code, 'invalid_response')

    def test_finder_fallback_and_reject_workspace_path(self):
        self.patch.stop()
        with patch.object(codex_cli, '_candidate_directories', return_value=[self.root]):
            self.assertEqual(codex_cli.find_codex(), str(self.fake))
        with patch.object(codex_cli, '_candidate_directories', return_value=[Path('relative')]):
            self.assertIsNone(codex_cli.find_codex())


class ClaudeTransportTest(unittest.TestCase):
    def setUp(self):
        import claude_cli
        self.cli = claude_cli
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fake = self.root / 'claude'
        self.capture = self.root / 'capture.json'
        self.fake.write_text('''#!/usr/bin/python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
Path(%r).write_text(json.dumps({'args':args, 'cwd':os.getcwd(), 'env':dict(os.environ), 'stdin':sys.stdin.read()}))
print(json.dumps({'type':'result', 'subtype':'success', 'is_error':False, 'structured_output':{'answer':'3'}}))
''' % str(self.capture))
        self.fake.chmod(0o755)
        self.finder = patch.object(self.cli, 'find_claude', return_value=str(self.fake))
        self.finder.start()
        self.addCleanup(self.finder.stop)

    def test_claude_sends_only_prompt_on_stdin_in_isolated_context(self):
        schema = {'type':'object', 'properties':{'answer':{'type':'string'}}}
        with patch.dict(os.environ, {'ANTHROPIC_API_KEY':'secret', 'CODEX_HOME':'private'}, clear=False):
            result = self.cli.run_claude('fictional prompt', schema)
        self.assertEqual(result, {'answer':'3'})
        captured = json.loads(self.capture.read_text())
        self.assertEqual(captured['stdin'], 'fictional prompt')
        self.assertEqual(json.loads(captured['args'][captured['args'].index('--json-schema') + 1]), schema)
        for flag in ('--print', '--safe-mode', '--no-session-persistence', '--strict-mcp-config'):
            self.assertIn(flag, captured['args'])
        self.assertEqual(captured['args'][captured['args'].index('--tools') + 1], '')
        self.assertNotIn('fictional prompt', captured['args'])
        self.assertNotIn('ANTHROPIC_API_KEY', captured['env'])
        self.assertNotIn('CODEX_HOME', captured['env'])
        self.assertFalse(Path(captured['cwd']).exists())

    def test_claude_errors_are_bounded_and_sanitized(self):
        for output in ('not json', '{"type":"result","is_error":true,"subtype":"success","structured_output":{}}',
                       '{"type":"result","is_error":false,"subtype":"error","structured_output":{}}',
                       '{"type":"result","is_error":false,"subtype":"success","structured_output":"secret"}'):
            self.fake.write_text('#!/usr/bin/python3\nprint(%r)\n' % output)
            with self.assertRaises(codex_cli.CodexError) as error:
                self.cli.run_claude('fictional', {})
            self.assertNotIn('secret', str(error.exception))
        self.fake.write_text('#!/usr/bin/python3\nimport sys\nsys.stderr.write("sign in private detail")\nsys.exit(1)\n')
        with self.assertRaises(codex_cli.CodexError) as error:
            self.cli.run_claude('fictional', {})
        self.assertEqual(error.exception.code, 'login')
        self.assertNotIn('private detail', str(error.exception))
        self.fake.write_text('#!/usr/bin/python3\nimport sys\nsys.stdout.write("x" * 300000)\n')
        with self.assertRaises(codex_cli.CodexError) as error:
            self.cli.run_claude('fictional', {})
        self.assertEqual(error.exception.code, 'invalid_response')
        with patch.object(self.cli, 'find_claude', return_value=None):
            with self.assertRaises(codex_cli.CodexError) as error:
                self.cli.run_claude('fictional', {})
            self.assertEqual(error.exception.code, 'missing')
        self.fake.write_text('#!/usr/bin/python3\nimport signal\nsignal.pause()\n')
        with patch.object(codex_cli, '_TIMEOUT', 0.02):
            with self.assertRaises(codex_cli.CodexError) as error:
                self.cli.run_claude('fictional', {})
            self.assertEqual(error.exception.code, 'timeout')

    def test_finder_uses_trusted_candidate_directories(self):
        self.finder.stop()
        with patch.object(codex_cli, '_candidate_directories', return_value=[self.root]):
            self.assertEqual(self.cli.find_claude(), str(self.fake))
        with patch.object(codex_cli, '_candidate_directories', return_value=[Path('relative')]):
            self.assertIsNone(self.cli.find_claude())


if __name__ == '__main__':
    unittest.main()
