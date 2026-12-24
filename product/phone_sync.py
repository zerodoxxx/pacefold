"""Opt-in local phone receiver. The dashboard continues to use its loopback service."""
import base64
import fcntl
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import os
import re
from pathlib import Path
import secrets
import socket
import ssl
import stat
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from phone_validation import validate_upload

LIMIT = 2 * 1024 * 1024
PRIVATE_NETWORKS = tuple(ipaddress.ip_network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))


def make_qr(payload):
    helper = Path(__file__).with_name('PairQR.swift')
    completed = subprocess.run(['/usr/bin/swift', str(helper)], input=json.dumps(payload).encode(),
                               capture_output=True, timeout=60, check=True)
    return 'data:image/png;base64,' + base64.b64encode(completed.stdout).decode('ascii')


def safe_file(path):
    if path.is_symlink():
        raise ValueError('Unsafe sync file')
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Unsafe sync file')


class PhoneSync:
    def __init__(self, state, address, port, *, _test_loopback=False):
        try:
            ip = ipaddress.ip_address(address)
            valid = ip.version == 4 and (any(ip in network for network in PRIVATE_NETWORKS) or
                                           (_test_loopback and ip.is_loopback))
            if not valid or not isinstance(port, int) or not 0 <= port <= 65535:
                raise ValueError('Invalid sync address')
        except ValueError:
            raise ValueError('Invalid sync address') from None
        self.address, self.port = address, port
        self.directory = Path(state).parent / (Path(state).name + '.phone-sync')
        if self.directory.is_symlink():
            raise ValueError('Unsafe sync directory')
        self.directory.mkdir(mode=0o700, exist_ok=True)
        info = self.directory.stat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Unsafe sync directory')
        self.server = None
        self.thread = None
        self.lock_fd = None
        lock_path = self.directory / 'receiver.lock'
        safe_file(lock_path)
        fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError('Unsafe sync lock')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.lock_fd = fd
            self._initialize()
        except BaseException:
            os.close(fd)
            self.lock_fd = None
            raise

    def _initialize(self):
        self.path = self.directory / 'state.json'
        self.cert = self.directory / 'certificate.pem'
        self.key = self.directory / 'certificate-key.pem'
        for path in (self.path, self.cert, self.key):
            safe_file(path)
        if self.cert.exists() != self.key.exists():
            raise ValueError('Incomplete sync certificate')
        if not self.cert.exists():
            subprocess.run(['/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                            '-keyout', str(self.key), '-out', str(self.cert), '-days', '3650',
                            '-subj', '/CN=Pacefold local sync'], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=True, timeout=30)
            os.chmod(self.key, 0o600)
            os.chmod(self.cert, 0o600)
        self.pin = hashlib.sha256(ssl.PEM_cert_to_DER_cert(self.cert.read_text())).hexdigest()
        self.lock = threading.RLock()
        self._pair_code = None
        self._pair_expiry = 0
        self._state = json.loads(self.path.read_text()) if self.path.exists() else {}
        if not isinstance(self._state, dict):
            raise ValueError('Invalid sync state')

        key = self._state.get('key')
        if key is not None and (not isinstance(key, str) or re.fullmatch(r'[0-9a-f]{64}', key) is None):
            raise ValueError('Invalid sync credential')
        pending = self._state.get('pending')
        if pending is not None:
            if (not isinstance(pending, dict) or not isinstance(pending.get('id'), str)
                    or re.fullmatch(r'[0-9a-f]{64}', pending['id']) is None):
                raise ValueError('Invalid pending upload')
            validate_upload(json.dumps(pending.get('data'), allow_nan=False).encode())

    def _save(self, value):
        temp = self.directory / ('.tmp-' + secrets.token_hex(16))
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
            with os.fdopen(fd, 'w') as out:
                json.dump(value, out, separators=(',', ':'), allow_nan=False)
                out.flush()
                os.fsync(out.fileno())
            safe_file(self.path)
            os.replace(temp, self.path)
            directory_fd = os.open(self.directory, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
            self._state = value
        finally:
            if temp.exists():
                temp.unlink()

    def start(self):
        owner = self
        class Handler(BaseHTTPRequestHandler):
            def setup(self):
                super().setup()
                self.connection.settimeout(5)
            def log_message(self, *args):
                pass
            def do_POST(self):
                try:
                    if len(self.headers.get_all('Content-Length', [])) != 1 or self.headers.get('Transfer-Encoding'):
                        return self.respond(400, {'error': 'Invalid request'})
                    length = int(self.headers['Content-Length'])
                    if length < 0 or length > LIMIT:
                        return self.respond(413, {'error': 'Request too large'})
                    raw = self.rfile.read(length)
                    if len(raw) != length:
                        return self.respond(400, {'error': 'Invalid request'})
                    code, result = owner._receive(self.path, self.headers, raw)
                    return self.respond(code, result)
                except (ValueError, OSError, UnicodeError, json.JSONDecodeError):
                    return self.respond(400, {'error': 'Request refused'})
            def respond(self, code, body):
                raw = json.dumps(body, separators=(',', ':')).encode()
                self.send_response(code)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        class Server(ThreadingHTTPServer):
            daemon_threads = False
            def get_request(self):
                connection, address = super().get_request()
                return self.context.wrap_socket(connection, server_side=True, do_handshake_on_connect=False), address
            def handle_error(self, request, client_address):
                pass
        if self.lock_fd is None or self.server is not None:
            raise ValueError('Sync receiver is not available')
        try:
            self.server = Server((self.address, self.port), Handler)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(self.cert, self.key)
            self.server.context = context
            self.port = self.server.server_port
            thread = threading.Thread(target=self.server.serve_forever, daemon=True)
            thread.start()
            self.thread = thread
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.server:
            if self.thread is not None:
                self.server.shutdown()
                self.thread.join()
                self.thread = None
            self.server.server_close()
            self.server = None
        with self.lock:
            if self.lock_fd is not None:
                os.close(self.lock_fd)
                self.lock_fd = None

    def control(self, request):
        if not isinstance(request, dict) or request.get('action') not in ('status', 'pair', 'revoke', 'ack', 'discard'):
            raise ValueError('Invalid sync control')
        action = request['action']
        with self.lock:
            if self.lock_fd is None:
                raise ValueError('Sync receiver is closed')
            if action == 'pair':
                code = secrets.token_hex(32)
                try:
                    hostname = subprocess.run(['/usr/sbin/scutil', '--get', 'LocalHostName'], capture_output=True,
                                              text=True, timeout=5, check=True).stdout.strip() + '.local'
                except (OSError, subprocess.SubprocessError):
                    hostname = ''
                qr = make_qr({'version': 1, 'address': self.address, 'hostname': hostname,
                              'port': self.port, 'pin': self.pin, 'code': code})
                self._pair_code, self._pair_expiry = code, time.monotonic() + 300
                return {'paired': bool(self._state.get('key')), 'qr': qr, 'expiresIn': 300}
            if action == 'revoke':
                value = dict(self._state)
                value.pop('key', None)
                self._save(value)
                self._pair_code, self._pair_expiry = None, 0
            elif action in ('ack', 'discard'):
                pending = self._state.get('pending')
                if not pending or request.get('id') != pending['id']:
                    raise ValueError('Pending upload changed')
                value = dict(self._state)
                value.pop('pending')
                if action == 'ack':
                    value['applied'] = pending['id']
                    value['lastSync'] = datetime.now(timezone.utc).isoformat()
                self._save(value)
            result = {'paired': bool(self._state.get('key'))}
            if self._state.get('pending'):
                result['pending'] = self._state['pending']
            if self._state.get('lastSync'):
                result['lastSync'] = self._state['lastSync']
            return result

    def _receive(self, path, headers, raw):
        with self.lock:
            if self.lock_fd is None:
                raise ValueError('Sync receiver is closed')
            if path == '/pair':
                payload = json.loads(raw)
                code = payload.get('code') if isinstance(payload, dict) else None
                if not isinstance(code, str) or not code.isascii() or not self._pair_code or time.monotonic() >= self._pair_expiry or not secrets.compare_digest(code, self._pair_code):
                    return 401, {'error': 'Pairing refused'}
                key = secrets.token_hex(32)
                value = dict(self._state, key=key)
                self._save(value)
                self._pair_code, self._pair_expiry = None, 0
                return 200, {'key': key}
            if path != '/inbox':
                return 404, {'error': 'Not found'}
            key = self._state.get('key')
            auth = headers.get_all('Authorization', [])
            if not isinstance(key, str) or len(auth) != 1 or not auth[0].isascii() or not secrets.compare_digest(auth[0], 'Bearer ' + key):
                return 401, {'error': 'Request refused'}
            data = validate_upload(raw)
            digest = hashlib.sha256(raw).hexdigest()
            if self._state.get('pending', {}).get('id') == digest:
                return 202, {'status': 'pending'}
            if self._state.get('applied') == digest:
                return 200, {'status': 'applied'}
            if self._state.get('pending'):
                return 409, {'error': 'Another transfer is pending'}
            value = dict(self._state, pending={'id': digest, 'data': data})
            self._save(value)
            return 202, {'status': 'pending'}
