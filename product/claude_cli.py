"""Run a bounded Claude Code request in an isolated temporary directory."""
import json
import os
import tempfile

import codex_cli


def find_claude():
    return codex_cli._find_executable('claude')


def _environment():
    keep = ('HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SYSTEMROOT')
    env = {name: os.environ[name] for name in keep if name in os.environ}
    env['PATH'] = os.pathsep.join(str(path) for path in codex_cli._candidate_directories()
                                  if codex_cli._trusted_directory(path))
    return env


def run_claude(prompt, schema):
    executable = find_claude()
    if executable is None:
        raise codex_cli.CodexError('missing')
    if not isinstance(prompt, str) or not isinstance(schema, dict):
        raise codex_cli.CodexError('invalid_response')
    try:
        prompt_bytes = prompt.encode('utf-8')
        schema_json = json.dumps(schema, allow_nan=False)
        schema_bytes = schema_json.encode('utf-8')
    except (TypeError, ValueError, UnicodeError):
        raise codex_cli.CodexError('invalid_response') from None
    if len(prompt_bytes) > codex_cli._LIMIT or len(schema_bytes) > codex_cli._LIMIT:
        raise codex_cli.CodexError('invalid_response')
    try:
        with tempfile.TemporaryDirectory(prefix='pacefold-claude-', dir='/tmp') as directory:
            args = [executable, '--print', '--safe-mode', '--no-session-persistence',
                    '--tools', '', '--strict-mcp-config', '--output-format', 'json',
                    '--json-schema', schema_json]
            returncode, stdout, stderr = codex_cli._run_process(args, directory, _environment(), prompt_bytes)
            if returncode:
                detail = stderr.lower()
                if b'login' in detail or b'not authenticated' in detail or b'sign in' in detail:
                    raise codex_cli.CodexError('login')
                raise codex_cli.CodexError('unavailable')
            try:
                value = json.loads(stdout, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            except (ValueError, UnicodeError):
                raise codex_cli.CodexError('invalid_response') from None
            if (not isinstance(value, dict) or value.get('type') != 'result'
                    or value.get('subtype') != 'success' or value.get('is_error') is not False
                    or not isinstance(value.get('structured_output'), dict)):
                raise codex_cli.CodexError('invalid_response')
            return value['structured_output']
    except codex_cli.CodexError:
        raise
    except (OSError, ValueError):
        raise codex_cli.CodexError('unavailable') from None
