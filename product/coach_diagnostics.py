"""Bounded local diagnostics for the online Coach paths."""
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date, datetime, timedelta, timezone
import fcntl
import json
import os
import re
from pathlib import Path
import secrets
import stat
import sys
import threading
import time

MAX_BYTES = 1024 * 1024
_ACTIVE = ContextVar('coach_diagnostic_request', default=None)
_STAGE = ContextVar('coach_diagnostic_stage', default=None)
_OUTCOMES = frozenset(('started', 'ok', 'failed', 'clarification', 'no_match', 'ambiguous', 'no_data'))
_ERRORS = frozenset(('invalid_input', 'not_confirmed', 'missing', 'missing_key', 'login', 'timeout', 'busy', 'unavailable', 'invalid_response', 'network', 'provider_http', 'journal', 'internal', 'interrupted'))
_STAGES = frozenset(('plan', 'history', 'answer', 'openai'))
_METRICS = frozenset(('workouts', 'steps', 'sleep', 'weight', 'waist', 'restingHR',
                      'hrvSDNN', 'respiratoryRate', 'vo2max', 'energy', 'nutrition',
                      'quit', 'strength'))
_GROUPS = frozenset(('period', 'week', 'month', 'year'))
_MAX_ROW = 8192
_NAMES = ('coach.jsonl', 'coach.jsonl.1', 'coach.jsonl.2')
_LIVE = (Path(__file__).resolve().parent / 'live').resolve()
_LOCK = threading.RLock()


def _details(fields):
    result = {}
    if isinstance(fields.get('outcome'), str) and fields['outcome'] in _OUTCOMES:
        result['outcome'] = fields['outcome']
    if isinstance(fields.get('error'), str) and fields['error'] in _ERRORS:
        result['error'] = fields['error']
    for key, low, high in (('exit_code', -255, 255), ('http_status', 100, 599)):
        value = fields.get(key)
        if type(value) is int and low <= value <= high:
            result[key] = value
    metrics = fields.get('metrics')
    if (isinstance(metrics, list) and len(metrics) <= len(_METRICS)
            and all(isinstance(metric, str) and metric in _METRICS for metric in metrics)
            and len(set(metrics)) == len(metrics)):
        result['metrics'] = list(metrics)
    periods = fields.get('periods')
    if (isinstance(periods, list) and len(periods) <= 4
            and all(isinstance(period, dict) and set(period) == {'from', 'to'}
                    and _valid_day(period['from']) and _valid_day(period['to'])
                    and (not period['from'] or not period['to'] or period['from'] <= period['to'])
                    for period in periods)):
        result['periods'] = [dict(period) for period in periods]
    group = fields.get('group_by')
    if isinstance(group, str) and group in _GROUPS:
        result['group_by'] = group
    coverage = fields.get('coverage')
    if (isinstance(coverage, list) and len(coverage) <= 52
            and all(isinstance(item, dict) and set(item) == {'metric', 'period', 'recorded_days'}
                    and isinstance(item['metric'], str) and item['metric'] in _METRICS
                    and type(item['period']) is int and 1 <= item['period'] <= 4
                    and type(item['recorded_days']) is int and 0 <= item['recorded_days'] <= 3660000
                    for item in coverage)):
        result['coverage'] = [dict(item) for item in coverage]
    return result


def _valid_day(value):
    if not isinstance(value, str):
        return False
    if value == '':
        return True
    try:
        return len(value) == 10 and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _valid_event(row):
    base = {'timestamp', 'provider', 'request_id', 'stage'}
    extra = {'outcome', 'error', 'exit_code', 'http_status', 'status', 'duration_ms',
             'metrics', 'periods', 'group_by', 'coverage'}
    if not isinstance(row, dict) or not base <= row.keys() or not row.keys() <= base | extra:
        return False
    if (row['provider'] not in ('codex', 'claude', 'openai') or not isinstance(row['stage'], str)
            or row['stage'] not in _STAGES | {'start', 'finish'}
            or not isinstance(row['request_id'], str)
            or not re.fullmatch(r'[0-9a-f]{16}', row['request_id'])
            or not isinstance(row['timestamp'], str) or len(row['timestamp']) > 40):
        return False
    try:
        if datetime.fromisoformat(row['timestamp']).utcoffset() != timezone.utc.utcoffset(None):
            return False
    except ValueError:
        return False
    if 'status' in row and not (type(row['status']) is int and 100 <= row['status'] <= 599):
        return False
    if 'duration_ms' in row and not (type(row['duration_ms']) is int and 0 <= row['duration_ms'] <= 864000000):
        return False
    details = {key: value for key, value in row.items() if key in extra - {'status', 'duration_ms'}}
    return _details(details) == details


def note(**fields):
    current = _STAGE.get()
    if current is not None:
        current.update(_details(fields))


@contextmanager
def stage(name):
    trace = _ACTIVE.get()
    if trace is None or name not in _STAGES:
        yield
        return
    details = {}
    token = _STAGE.set(details)
    start = time.monotonic()
    try:
        yield
    except BaseException as error:
        details['outcome'] = 'failed'
        code = getattr(error, 'code', None)
        if 'error' not in details:
            details['error'] = code if isinstance(code, str) and code in _ERRORS else 'internal'
        raise
    finally:
        _STAGE.reset(token)
        trace._emit(name, duration_ms=max(0, round((time.monotonic() - start) * 1000)),
                    **({'outcome': 'ok'} | details))


class _Trace:
    def __init__(self, log, provider):
        self.log = log
        self.provider = provider
        self.request_id = secrets.token_hex(8)
        self.started = time.monotonic()
        self.finished = False
        self.token = None

    def _emit(self, stage_name, **fields):
        row = {'timestamp': datetime.now(timezone.utc).isoformat(), 'provider': self.provider,
               'request_id': self.request_id, 'stage': stage_name, **fields}
        self.log._write(row)

    def __enter__(self):
        self.token = _ACTIVE.set(self)
        self._emit('start', outcome='started')
        return self

    def finish(self, status, error=None):
        if self.finished:
            return
        self.finished = True
        fields = {'duration_ms': max(0, round((time.monotonic() - self.started) * 1000)),
                  'outcome': 'ok' if type(status) is int and 200 <= status < 400 else 'failed'}
        if type(status) is int and 100 <= status <= 599:
            fields['status'] = status
        if isinstance(error, str) and error in _ERRORS:
            fields['error'] = error
        self._emit('finish', **fields)

    def __exit__(self, typ, value, traceback):
        if not self.finished:
            self.finish(500, 'internal')
        _ACTIVE.reset(self.token)
        return False


class CoachLog:
    def __init__(self, state, inputs=()):
        self.state = Path(state).absolute()
        self.inputs = tuple(Path(path).absolute() for path in inputs if path is not None)
        self.directory = self.state.parent / 'logs'
        self._warned = False
        setting = os.environ.get('PACEFOLD_COACH_LOG_RETENTION_DAYS')
        self.retention_days = 3
        if setting is not None:
            try:
                value = int(setting) if re.fullmatch(r'[0-9]+', setting) else 0
            except ValueError:
                value = 0
            if value > 0:
                self.retention_days = value
            else:
                try:
                    print('Invalid Coach diagnostics retention. Using three days.', file=sys.stderr)
                except OSError:
                    pass
        self._next_cleanup = None

    def request(self, provider):
        if provider not in ('codex', 'claude', 'openai'):
            raise ValueError('Unknown provider')
        return _Trace(self, provider)

    def _warn(self):
        if not self._warned:
            self._warned = True
            try:
                print('Coach diagnostics are unavailable.', file=sys.stderr)
            except Exception:
                pass

    def _directory_fd(self, create=True):
        # The system aliases are the only symlinks permitted in the path.
        for part in (self.directory, *self.directory.parents):
            if part.is_symlink() and not (str(part) in ('/tmp', '/var') and str(part.resolve()) in ('/private/tmp', '/private/var')):
                raise OSError('Unsafe directory')
        resolved = self.directory.resolve()
        if resolved == _LIVE or _LIVE in resolved.parents:
            raise OSError('Unsafe directory')
        if create:
            try:
                self.directory.mkdir(mode=0o700)
            except FileExistsError:
                pass
        fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077 or not stat.S_ISDIR(info.st_mode):
            os.close(fd)
            raise OSError('Unsafe directory')
        return fd

    def _check_file(self, fd, name, *, full=False):
        try:
            handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        except FileNotFoundError:
            return None
        try:
            info = os.fstat(handle)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > MAX_BYTES:
                raise OSError('Unsafe file')
            for path in (self.state, *self.inputs):
                try:
                    other = path.stat()
                except OSError:
                    continue
                if (info.st_dev, info.st_ino) == (other.st_dev, other.st_ino):
                    raise OSError('Unsafe file')
            if full and not info.st_size:
                raise OSError('Unsafe file')
            if info.st_size:
                # Validate all bounded contents before rotation. Ordinary writes
                # check only the first line to avoid repeatedly scanning logs.
                with os.fdopen(os.dup(handle), 'rb') as source:
                    while True:
                        line = source.readline(_MAX_ROW + 1)
                        if not line:
                            break
                        try:
                            if not line.endswith(b'\n') or not _valid_event(json.loads(line)):
                                raise ValueError
                        except (ValueError, UnicodeError, TypeError):
                            raise OSError('Unsafe file') from None
                        if not full:
                            break
            return info.st_size
        finally:
            os.close(handle)

    def cleanup_if_due(self):
        """Expire old events at startup and at most once per hour."""
        with _LOCK:
            now = time.monotonic()
            if self._next_cleanup is not None and now < self._next_cleanup:
                return
            self._next_cleanup = now + 3600
            try:
                fd = self._directory_fd(create=False)
            except FileNotFoundError:
                return
            except Exception:
                self._warn()
                return
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                protected = {path.resolve() for path in (self.state, *self.inputs)}
                if any((self.directory / name).resolve() in protected for name in _NAMES):
                    raise OSError('Unsafe file')
                # Validate all candidates before modifying any file.
                sizes = [self._check_file(fd, name, full=True) for name in _NAMES]
                try:
                    cutoff = datetime.now(timezone.utc) - timedelta(days=self.retention_days)
                except OverflowError:
                    cutoff = datetime.min.replace(tzinfo=timezone.utc)
                for name, size in zip(_NAMES, sizes):
                    if size is None:
                        continue
                    handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                    with os.fdopen(handle, 'rb') as source:
                        lines = source.readlines()
                    fresh = [line for line in lines if datetime.fromisoformat(json.loads(line)['timestamp']) > cutoff]
                    if len(fresh) == len(lines):
                        continue
                    if not fresh:
                        os.unlink(name, dir_fd=fd)
                        continue
                    temporary = '.coach-cleanup-' + secrets.token_hex(16)
                    if (self.directory / temporary).resolve() in protected:
                        raise OSError('Unsafe file')
                    output = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
                    try:
                        with os.fdopen(output, 'wb') as destination:
                            destination.writelines(fresh)
                        os.replace(temporary, name, src_dir_fd=fd, dst_dir_fd=fd)
                    finally:
                        try:
                            os.unlink(temporary, dir_fd=fd)
                        except FileNotFoundError:
                            pass
            except Exception:
                self._warn()
            finally:
                os.close(fd)

    def _write(self, row):
        try:
            encoded = (json.dumps(row, separators=(',', ':'), ensure_ascii=True, allow_nan=False) + '\n').encode('ascii')
            if len(encoded) > MAX_BYTES:
                raise OSError('Oversized event')
            with _LOCK:
                fd = self._directory_fd()
                try:
                    deadline = time.monotonic() + 0.1
                    while True:
                        try:
                            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            break
                        except BlockingIOError:
                            if time.monotonic() >= deadline:
                                raise OSError('Diagnostic lock unavailable') from None
                            time.sleep(0.003)
                    # An explicitly selected input must never become a log, even
                    # when it does not exist at the start of the request.
                    protected = {path.resolve() for path in (self.state, *self.inputs)}
                    if any((self.directory / name).resolve() in protected for name in _NAMES):
                        raise OSError('Unsafe file')
                    sizes = [self._check_file(fd, name) for name in _NAMES]
                    if sizes[0] is not None and sizes[0] + len(encoded) > MAX_BYTES:
                        for name in _NAMES:
                            self._check_file(fd, name, full=True)
                        if sizes[1] is not None:
                            os.replace(_NAMES[1], _NAMES[2], src_dir_fd=fd, dst_dir_fd=fd)
                        os.replace(_NAMES[0], _NAMES[1], src_dir_fd=fd, dst_dir_fd=fd)
                    handle = os.open(_NAMES[0], os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=fd)
                    try:
                        if os.write(handle, encoded) != len(encoded):
                            raise OSError('Incomplete event')
                    finally:
                        os.close(handle)
                finally:
                    os.close(fd)
        except Exception:
            self._warn()
