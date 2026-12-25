"""Run a bounded Codex request in an isolated temporary working directory."""
import json

import coach_diagnostics
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading

_TIMEOUT = 60
_LIMIT = 256 * 1024
_ROOT = Path(__file__).resolve().parent.parent


class CodexError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _candidate_directories():
    home = Path.home()
    values = os.environ.get('PATH', '').split(os.pathsep)
    values.extend([str(home / '.local' / 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])
    return [Path(value) for value in values if value]


def _trusted_directory(path):
    try:
        if not path.is_absolute():
            return False
        resolved = path.resolve(strict=True)
        if resolved == _ROOT or _ROOT in resolved.parents:
            return False
        stat = resolved.stat()
        return resolved.is_dir() and stat.st_uid in (0, os.getuid()) and not stat.st_mode & 0o022
    except (OSError, RuntimeError):
        return False


def _find_executable(name):
    for directory in _candidate_directories():
        if _trusted_directory(directory):
            candidate = directory / name
            if candidate.is_file() and os.access(candidate, os.X_OK):
                try:
                    target = candidate.resolve(strict=True)
                    if target == _ROOT or _ROOT in target.parents:
                        continue
                except (OSError, RuntimeError):
                    continue
                return str(candidate)
    return None


def find_codex():
    return _find_executable('codex')


def _environment():
    keep = ('HOME', 'CODEX_HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SYSTEMROOT')
    env = {name: os.environ[name] for name in keep if name in os.environ}
    env['PATH'] = os.pathsep.join(str(path) for path in _candidate_directories() if _trusted_directory(path))
    return env


def _collect(stream, result):
    total = 0
    try:
        while True:
            chunk = stream.read(8192)
            if not chunk:
                break
            total += len(chunk)
            if total <= _LIMIT:
                result.append(chunk)
            else:
                result.append(None)
                break
    except OSError:
        result.append(None)
    finally:
        stream.close()


def _send(stream, prompt):
    try:
        stream.write(prompt)
        stream.close()
    except (OSError, ValueError):
        pass


def _run_process(args, directory, environment, prompt_bytes):
    process = subprocess.Popen(args, cwd=directory, env=environment, stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    stdout, stderr = [], []
    threads = [threading.Thread(target=_collect, args=(process.stdout, stdout), daemon=True),
               threading.Thread(target=_collect, args=(process.stderr, stderr), daemon=True),
               threading.Thread(target=_send, args=(process.stdin, prompt_bytes), daemon=True)]
    for thread in threads:
        thread.start()
    try:
        process.wait(timeout=_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise CodexError('timeout') from None
    finally:
        # Stop any inherited subprocesses that could keep the pipes open.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
        coach_diagnostics.note(exit_code=process.returncode)
        for thread in threads:
            thread.join(timeout=1)
    if None in stdout or None in stderr:
        raise CodexError('invalid_response')
    return process.returncode, b''.join(stdout), b''.join(stderr)


def run_codex(prompt, schema, *, model=None, effort="low"):
    executable = find_codex()
    if executable is None:
        raise CodexError('missing')
    if (not isinstance(prompt, str) or not isinstance(schema, dict)
            or model not in (None, 'gpt-6.3-astra') or effort not in ('low', 'medium')):
        raise CodexError('invalid_response')
    try:
        prompt_bytes = prompt.encode('utf-8')
        schema_bytes = json.dumps(schema, allow_nan=False).encode('utf-8')
    except (TypeError, ValueError, UnicodeError):
        raise CodexError('invalid_response') from None
    if len(prompt_bytes) > _LIMIT or len(schema_bytes) > _LIMIT:
        raise CodexError('invalid_response')
    try:
        with tempfile.TemporaryDirectory(prefix='pacefold-codex-', dir='/tmp') as directory:
            schema_path = Path(directory) / 'schema.json'
            fd = os.open(schema_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as handle:
                handle.write(schema_bytes)
            args = [executable, 'exec', '--ignore-user-config', '--skip-git-repo-check',
                    '--ephemeral', '--sandbox', 'read-only', '--no-subagents']
            for feature in ('shell_tool', 'unified_exec', 'apps', 'plugins', 'computer_use',
                            'hooks', 'multi_agent_v2', 'image_generation'):
                args.extend(['--disable', feature])
            if model is not None:
                args.extend(['--model', model])
            args.extend(['-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
                         '-c', f'model_reasoning_effort="{effort}"', '--output-schema', str(schema_path),
                         '--color', 'never', '-'])
            returncode, stdout, stderr = _run_process(args, directory, _environment(), prompt_bytes)
            if returncode:
                detail = stderr.lower()
                if b'login' in detail or b'not authenticated' in detail or b'sign in' in detail:
                    raise CodexError('login')
                raise CodexError('unavailable')
            try:
                value = json.loads(stdout, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            except (ValueError, UnicodeError):
                raise CodexError('invalid_response') from None
            if not isinstance(value, dict):
                raise CodexError('invalid_response')
            return value
    except CodexError:
        raise
    except (OSError, ValueError):
        raise CodexError('unavailable') from None
