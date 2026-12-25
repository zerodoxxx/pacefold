"""Private, opt-in inbox for a single Shortcuts step-count sender."""
from datetime import date, datetime, timedelta, timezone
import fcntl
import getpass
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import threading
import time

from phone_validation import validate_upload
from shortcut_ssh import SSHListener, key_fingerprint, normalize_key, wire_kind

_NETWORKS = tuple(ipaddress.ip_network(value) for value in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
_HEALTH_PRESETS = ('health', 'activity')


def _health_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('Invalid health date')
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value or not date.min < parsed <= date.today():
        raise ValueError('Invalid health date')
    return value


def _private_address(value):
    try:
        ip = ipaddress.ip_address(value)
        return ip.version == 4 and any(ip in network for network in _NETWORKS)
    except ValueError:
        return False


def _network():
    """Select an active Wi-Fi interface, never a VPN or wildcard address."""
    try:
        result = subprocess.run(['/usr/sbin/networksetup', '-listallhardwareports'], capture_output=True, text=True, check=True, timeout=3)
        match = re.search(r'Hardware Port: (?:Wi-Fi|AirPort)\nDevice: (en[0-9]+)\n', result.stdout)
        if not match:
            return '', ''
        address = subprocess.run(['/usr/sbin/ipconfig', 'getifaddr', match.group(1)], capture_output=True, text=True, check=True, timeout=3).stdout.strip()
        if not _private_address(address):
            return '', ''
        name = subprocess.run(['/usr/sbin/scutil', '--get', 'LocalHostName'], capture_output=True, text=True, timeout=3)
        hostname = name.stdout.strip() if name.returncode == 0 else ''
        if not re.fullmatch(r'[A-Za-z0-9-]{1,63}', hostname):
            hostname = ''
        return address, hostname + '.local' if hostname else address
    except (OSError, subprocess.SubprocessError):
        return '', ''


def _safe_file(path):
    if path.is_symlink():
        raise ValueError('Unsafe file')
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Unsafe file')


def _validate(raw):
    if not isinstance(raw, bytes) or len(raw) > 4096:
        raise ValueError('Invalid transfer')
    data = validate_upload(raw)
    if (data['version'] != 1 or data['events'] or len(data['days']) != 1 or
            set(data['days'][0]) != {'date', 'steps'} or
            date.fromisoformat(data['days'][0]['date']) > date.today()):
        raise ValueError('Invalid transfer')
    return data


def diagnose_transfer(raw):
    """Return a fixed diagnostic without disclosing any part of the transfer."""
    suffix = ' No reading was changed.'
    if not raw:
        return 'Invalid transfer: no input was received.' + suffix
    if len(raw) > 4096:
        return 'Invalid transfer: input exceeds the size limit.' + suffix
    if raw.startswith(b'\xef\xbb\xbf'):
        raw = raw[3:]
        if raw.startswith(b'\xef\xbb\xbf'):
            return 'Invalid transfer: the input format is not valid JSON.' + suffix
    try:
        text = raw.decode('utf-8')
    except UnicodeError:
        return 'Invalid transfer: the text encoding is not UTF-8.' + suffix
    try:
        def pairs(items):
            result = {}
            for key, value in items:
                if key in result:
                    raise ValueError('Duplicate field')
                result[key] = value
            return result
        def reject_constant(_value):
            raise ValueError('Invalid number')
        data = json.loads(text, object_pairs_hook=pairs, parse_constant=reject_constant)
    except (ValueError, RecursionError):
        if re.search(r'"steps"\s*:\s*[,}]', text):
            return 'Invalid transfer: the steps value is missing.' + suffix
        return 'Invalid transfer: the input format is not valid JSON.' + suffix
    if (not isinstance(data, dict) or set(data) != {'version', 'days', 'events'} or
            type(data['version']) is not int or data['version'] != 1 or
            type(data['days']) is not list or len(data['days']) != 1 or
            type(data['events']) is not list or data['events'] or
            type(data['days'][0]) is not dict):
        return 'Invalid transfer: the structure is unexpected.' + suffix
    day = data['days'][0]
    if set(day) - {'date', 'steps'}:
        return 'Invalid transfer: the structure is unexpected.' + suffix
    if 'date' not in day or day['date'] == '':
        return 'Invalid transfer: the date is missing or blank.' + suffix
    if not isinstance(day['date'], str):
        return 'Invalid transfer: the date is missing or invalid.' + suffix
    try:
        day_date = date.fromisoformat(day['date'])
        if day_date.isoformat() != day['date']:
            raise ValueError('Invalid date')
    except ValueError:
        return 'Invalid transfer: the date is missing or invalid.' + suffix
    if day_date > date.today():
        return 'Invalid transfer: the date is in the future. Check both device clocks.' + suffix
    if ('steps' not in day or type(day['steps']) is not int or
            not 0 <= day['steps'] <= 2 ** 53 - 1):
        return 'Invalid transfer: the steps value is missing or invalid.' + suffix
    return None


class ShortcutSync:
    def __init__(self, state, *, export_date=None, _test_address=None, _test_port=0):
        self.directory = Path(state).parent / (Path(state).name + '.shortcut-sync')
        self.path = self.directory / 'state.json'
        self.test_address = _test_address
        self.port = _test_port if _test_address is not None else 8744
        self.listener = None
        self.lock_fd = None
        self.lock = threading.RLock()
        self.operation = threading.RLock()
        self.state = {}
        self.closed = False
        self.error = None
        self._network_cache = ('', '')
        self._network_at = 0
        self._key_fingerprint = None
        self.export_date = _health_date(export_date) if export_date is not None else None

    def _address(self):
        if self.test_address is not None:
            return self.test_address, self.test_address
        now = time.monotonic()
        if now - self._network_at > 5:
            self._network_cache = _network()
            self._network_at = now
        return self._network_cache

    def _open(self):
        if self.lock_fd is not None:
            return
        if self.directory.is_symlink():
            raise ValueError('Unsafe directory')
        self.directory.mkdir(mode=0o700, exist_ok=True)
        info = self.directory.stat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Unsafe directory')
        lock_path = self.directory / 'receiver.lock'
        _safe_file(lock_path)
        fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError('Unsafe lock')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            _safe_file(self.path)
            state = json.loads(self.path.read_text()) if self.path.exists() else {}
            if not isinstance(state, dict) or set(state) - {'key', 'pending', 'applied', 'lastSync', 'knownFields', 'healthBaseline', 'healthThrough'}:
                raise ValueError('Invalid state')
            if 'healthBaseline' in state:
                _health_date(state['healthBaseline'])
            through = state.get('healthThrough', {})
            if type(through) is not dict or set(through) - set(_HEALTH_PRESETS):
                raise ValueError('Invalid state')
            for value in through.values():
                _health_date(value)
            known = state.get('knownFields', [])
            if not isinstance(known, list) or any(not isinstance(x, str) for x in known):
                raise ValueError('Invalid state')
            if state.get('key') is not None and normalize_key(state['key']) != state['key']:
                raise ValueError('Invalid key')
            pending = state.get('pending')
            if pending is not None:
                if not isinstance(pending, dict) or not re.fullmatch(r'[0-9a-f]{64}', pending.get('id', '')):
                    raise ValueError('Invalid pending transfer')
                data = pending.get('data')
                if isinstance(data, dict) and data.get('version') == 3:
                    from phone_validation import validate_transfer
                    validate_transfer(data)
                    if data['events']:
                        raise ValueError('Invalid state')
                else:
                    _validate(json.dumps(data, allow_nan=False).encode())
                if 'skipped' in pending and (type(pending['skipped']) is not int or pending['skipped'] < 0):
                    raise ValueError('Invalid state')
                if 'healthPreset' in pending and (pending['healthPreset'] not in _HEALTH_PRESETS
                        or not isinstance(data, dict) or data.get('version') != 3
                        or not data.get('days')):
                    raise ValueError('Invalid state')
            if state.get('applied') is not None and not re.fullmatch(r'[0-9a-f]{64}', state['applied']):
                raise ValueError('Invalid receipt')
            self.state = state
            self._key_fingerprint = key_fingerprint(state['key']) if state.get('key') else None
            self.lock_fd = fd
            if state.get('key') and self.export_date and self.export_date > state.get('healthBaseline', ''):
                self._save(dict(self.state, healthBaseline=self.export_date))
        except BaseException:
            self.lock_fd = None
            os.close(fd)
            raise

    def _save(self, value):
        temp = self.directory / ('.tmp-' + secrets.token_hex(16))
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
            with os.fdopen(fd, 'w') as out:
                json.dump(value, out, separators=(',', ':'), allow_nan=False)
                out.flush()
                os.fsync(out.fileno())
            _safe_file(self.path)
            os.replace(temp, self.path)
            fd = os.open(self.directory, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            self.state = value
        finally:
            if temp.exists():
                temp.unlink()

    def _launch(self):
        address, _ = self._address()
        if not address:
            self.error = 'network'
            return
        try:
            listener = SSHListener(self.directory, address, self.port, self.state['key'], self._receive)
            listener.start()
            self.listener = listener
            self.error = None
        except Exception:
            self.error = 'start'

    def start(self):
        with self.operation:
            if self.closed:
                raise ValueError('Receiver closed')
            if self.error == 'revoke':
                return
            if not self.directory.exists() and not self.directory.is_symlink():
                return
            try:
                self._open()
            except BlockingIOError:
                self.error = 'locked'
                return
            marker = self.directory / 'revoking'
            if marker.exists() or marker.is_symlink():
                self._finish_revoke()
            if self.state.get('key') and self.listener is None:
                self._launch()

    def _finish_revoke(self):
        marker = self.directory / 'revoking'
        _safe_file(marker)
        value = dict(self.state)
        value.pop('key', None)
        value.pop('lastSync', None)
        value.pop('applied', None)
        value.pop('knownFields', None)
        value.pop('healthBaseline', None)
        value.pop('healthThrough', None)
        self._save(value)
        self._key_fingerprint = None
        marker.unlink()
        fd = os.open(self.directory, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def _mark_revoke(self):
        marker = self.directory / 'revoking'
        _safe_file(marker)
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        fd = os.open(self.directory, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def _stop_stale(self):
        address, _ = self._address()
        with self.lock:
            if not self.listener or getattr(self.listener, 'address', address) == address:
                return
            listener, self.listener = self.listener, None
            self.error = 'network'
        listener.close()

    def close(self):
        with self.operation:
            with self.lock:
                self.closed = True
                listener, self.listener = self.listener, None
            if listener:
                listener.close()
            with self.lock:
                if self.lock_fd is not None:
                    os.close(self.lock_fd)
                    self.lock_fd = None

    def _status(self):
        address, host = self._address()
        result = {'paired': bool(self.state.get('key')) or self.error == 'revoke',
                  'running': bool(self.listener and self.listener.running),
                  'address': address, 'host': host, 'port': getattr(self.listener, 'port', self.port), 'user': getpass.getuser()}
        result['knownFields'] = sorted(set(self.state.get('knownFields', [])) | ({'steps'} if self.state.get('lastSync') and 'knownFields' not in self.state else set()))
        if self.state.get('key'):
            result['keyFingerprint'] = self._key_fingerprint
            starts = {preset: self._health_start(preset) for preset in _HEALTH_PRESETS}
            starts = {preset: start for preset, start in starts.items() if start}
            if starts:
                result['healthStart'] = starts
        if self.listener and self.listener.host_fingerprint:
            result['hostFingerprint'] = self.listener.host_fingerprint
        for name in ('pending', 'lastSync'):
            if self.state.get(name):
                result[name] = self.state[name]
        if self.error:
            result['error'] = self.error
        return result

    def _health_start(self, preset):
        if preset not in _HEALTH_PRESETS:
            raise ValueError('Invalid health preset')
        dates = [value for value in (self.state.get('healthBaseline'),
                 self.state.get('healthThrough', {}).get(preset)) if value]
        return max(dates) if dates else None

    def control(self, request):
        if not isinstance(request, dict) or request.get('action') not in ('status', 'authorize', 'retry', 'revoke', 'ack', 'discard'):
            raise ValueError('Invalid control')
        action = request['action']
        with self.operation:
            if self.closed:
                raise ValueError('Receiver closed')
            self._stop_stale()
            marker = self.directory / 'revoking'
            if action in ('authorize', 'retry') and (self.error == 'revoke' or marker.exists() or marker.is_symlink()):
                raise ValueError('Finish removing the previous pairing first')
            if action == 'authorize':
                key = normalize_key(request.get('key'))
                fingerprint = key_fingerprint(key)
                self._open()
                with self.lock:
                    if self.state.get('key') and self.state['key'] != key:
                        raise ValueError('Revoke existing key first')
                    if not self.state.get('key'):
                        if self.state.get('pending'):
                            raise ValueError('Review the previous pending transfer first')
                        value = dict(self.state, key=key)
                        value.pop('lastSync', None)
                        value.pop('applied', None)
                        value.pop('knownFields', None)
                        value.pop('healthBaseline', None)
                        value.pop('healthThrough', None)
                        if self.export_date:
                            value['healthBaseline'] = self.export_date
                        self._save(value)
                        self._key_fingerprint = fingerprint
                if self.listener is None:
                    self._launch()
            elif action == 'retry':
                self._network_at = 0
                self._stop_stale()
                if self.state.get('key') and self.listener is None:
                    self._launch()
            elif action == 'revoke':
                # Block reconnection even if storage fails before the marker exists.
                self.error = 'revoke'
                with self.lock:
                    listener, self.listener = self.listener, None
                if listener:
                    listener.close()
                with self.lock:
                    if self.lock_fd is not None:
                        self._mark_revoke()
                        self._finish_revoke()
                self.error = None
            elif action in ('ack', 'discard'):
                with self.lock:
                    pending = self.state.get('pending')
                    if not pending or request.get('id') != pending['id']:
                        raise ValueError('Pending transfer changed')
                    value = dict(self.state)
                    value.pop('pending')
                    if action == 'ack':
                        value['applied'] = pending['id']
                        data = pending['data']
                        if data.get('days'):
                            fields = set(value.get('knownFields', []))
                            if value.get('lastSync') and 'knownFields' not in value:
                                fields.add('steps')
                            for day in data['days']:
                                fields.update(set(day) - {'date'})
                            value['knownFields'] = sorted(fields)
                            value['lastSync'] = datetime.now(timezone.utc).isoformat()
                        preset = pending.get('healthPreset')
                        if preset and value.get('key'):
                            through = dict(value.get('healthThrough', {}))
                            through[preset] = max(through.get(preset, ''), max(day['date'] for day in data['days']))
                            value['healthThrough'] = through
                    self._save(value)
            with self.lock:
                return self._status()

    def _receive(self, raw):
        kind = None
        try:
            kind = wire_kind(raw)
            if raw.startswith(b'\xef\xbb\xbf'):
                if raw[3:].startswith(b'\xef\xbb\xbf'):
                    return 'Invalid transfer: the input format is not valid JSON. No reading was changed.'
                raw = raw[3:]
            if kind == 'healthRange':
                try:
                    lines = raw.replace(b'\r\n', b'\n').decode('utf-8').split('\n')
                    if lines[-1] == '':
                        lines.pop()
                    if (len(lines) != 3 or lines[0] != 'Pacefold Health Range 1'
                            or lines[1] not in _HEALTH_PRESETS):
                        raise ValueError('Invalid health range')
                    phone_date = _health_date(lines[2])
                    if phone_date != date.today().isoformat():
                        return 'Check the date on both devices and try again. No reading was changed.'
                except (ValueError, UnicodeError):
                    return 'Invalid range request. No reading was changed.'
                with self.lock:
                    if self.closed or not self.state.get('key') or self.listener is None:
                        return 'Connection no longer authorized.'
                    if self.state.get('pending'):
                        return 'An earlier transfer is pending. Open Pacefold and review it first.'
                    start = self._health_start(lines[1])
                    if not start:
                        return 'Export Apple Health data and open it in Pacefold before syncing.'
                    previous = (date.fromisoformat(start) - timedelta(days=1)).isoformat()
                    return f'{start}|{previous}'
            skipped = 0
            preset = start = end = None
            if kind in ('health', 'health2'):
                from health_summary import parse_health
                from phone_validation import validate_transfer
                normalized = raw.replace(b'\r\n', b'\n')
                if kind == 'health2':
                    from health_summary import parse_health_v2
                    data, skipped, preset, start, end = parse_health_v2(normalized)
                    if (preset not in _HEALTH_PRESETS or _health_date(start) > _health_date(end)
                            or any(not start <= _health_date(day['date']) <= end for day in data['days'])):
                        raise ValueError('Invalid health range')
                else:
                    data, skipped = parse_health(normalized)
                validate_transfer(data)
                if data.get('events') or data.get('strongSessions') or not any(set(day) - {'date'} for day in data['days']):
                    raise ValueError('No supported measurements')
            elif kind == 'strong':
                from strong import parse_shared_csv
                from phone_validation import validate_transfer
                data = parse_shared_csv(raw)
                validate_transfer(data)
                if data.get('events') or data.get('days') or not data.get('strongSessions'):
                    raise ValueError('Invalid Strong summary')
            else:
                data = _validate(raw)
            canonical = json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False).encode()
            if len(canonical) > 2 * 1024 * 1024:
                raise ValueError('Invalid transfer')
            if kind == 'health2':
                receipt = b'Pacefold Health 2\n' + preset.encode() + b'\n' + start.encode() + b'\n' + end.encode() + b'\n' + canonical
            else:
                receipt = canonical if kind != 'legacy' else raw
            digest = hashlib.sha256(receipt).hexdigest()
            with self.lock:
                if self.closed or not self.state.get('key') or self.listener is None:
                    return 'Connection no longer authorized.'
                if self.state.get('pending', {}).get('id') == digest:
                    return 'Already received. Processing is pending in Pacefold.'
                if self.state.get('applied') == digest:
                    return 'Already applied in Pacefold.'
                if self.state.get('pending'):
                    return 'An earlier transfer is pending. Open Pacefold and review it first.'
                if kind == 'health2':
                    expected = self._health_start(preset)
                    if not expected or start != expected or end != date.today().isoformat():
                        return 'Invalid range. Request the current range and try again. No reading was changed.'
                item = {'id': digest, 'data': data}
                if kind in ('health', 'health2'):
                    item['skipped'] = skipped
                if kind == 'health2':
                    item['healthPreset'] = preset
                self._save(dict(self.state, pending=item))
                return 'Received on Mac. Open Pacefold to process this reading.'
        except OSError:
            return 'Could not save the transfer. No reading was changed.'
        except (ValueError, TypeError, ImportError):
            if kind in ('health', 'health2', 'healthRange', 'strong') or isinstance(raw, bytes) and len(raw) > 4096:
                return 'Invalid transfer: the health or workout summary could not be processed. No reading was changed.'
            return diagnose_transfer(raw) or 'Could not save the transfer. No reading was changed.'
