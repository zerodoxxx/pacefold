"""Isolated SSH transport for a single Shortcut key."""
import base64
import csv
import getpass
import ipaddress
import io
import os
from pathlib import Path
import select
import shlex
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

LIMIT = 2 * 1024 * 1024
HEALTH_LIMIT = 256 * 1024
NETWORKS = tuple(ipaddress.ip_network(x) for x in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))


def normalize_key(text):
    if not isinstance(text, str) or '\n' in text or '\r' in text:
        raise ValueError('Invalid public key')
    fields = text.split()
    if len(fields) < 2 or fields[0] != 'ssh-ed25519' or any(x.startswith(('ssh-', 'ecdsa-', 'sk-')) for x in fields[2:]):
        raise ValueError('Invalid public key')
    try:
        raw = base64.b64decode(fields[1], validate=True)
        if raw != struct.pack('>I', 11) + b'ssh-ed25519' + struct.pack('>I', 32) + raw[19:] or len(raw) != 51:
            raise ValueError('Invalid public key')
    except (ValueError, TypeError):
        raise ValueError('Invalid public key') from None
    return 'ssh-ed25519 ' + fields[1]


def key_fingerprint(key):
    canonical = normalize_key(key)
    with tempfile.TemporaryDirectory(prefix='pacefold-key-') as directory:
        path = Path(directory) / 'key.pub'
        path.write_text(canonical + '\n')
        result = subprocess.run(['/usr/bin/ssh-keygen', '-l', '-f', str(path)], capture_output=True, text=True, timeout=5)
        if result.returncode or len(result.stdout.split()) < 2:
            raise ValueError('Invalid public key')
        return result.stdout.split()[1]


def _read_exact(sock, count):
    parts = bytearray()
    while len(parts) < count:
        data = sock.recv(count - len(parts))
        if not data:
            raise ValueError('Incomplete input')
        parts.extend(data)
    return bytes(parts)


def wire_kind(data):
    """Recognize supported envelopes before increasing the input limit."""
    if not isinstance(data, bytes) or len(data) > LIMIT:
        raise ValueError('Invalid transfer')
    sample = data[3:] if data.startswith(b'\xef\xbb\xbf') else data
    if sample.startswith((b'Pacefold Health Range 1\n', b'Pacefold Health Range 1\r\n')):
        if len(data) > 4096:
            raise ValueError('Invalid transfer')
        return 'healthRange'
    if sample.startswith((b'Pacefold Health 2\n', b'Pacefold Health 2\r\n')):
        if len(data) > HEALTH_LIMIT:
            raise ValueError('Invalid transfer')
        return 'health2'
    if sample.startswith(b'Pacefold Health 1\n') or sample.startswith(b'Pacefold Health 1\r\n'):
        if len(data) > HEALTH_LIMIT:
            raise ValueError('Invalid transfer')
        return 'health'
    header = sample.split(b'\n', 1)[0]
    if len(header) <= 4096:
        try:
            line = header.decode('utf-8')
            for delimiter in (',', ';'):
                fields = next(csv.reader(io.StringIO(line), delimiter=delimiter, strict=True))
                if {'Date', 'Workout Name', 'Exercise Name', 'Weight', 'Reps'}.issubset(fields):
                    return 'strong'
        except (UnicodeError, csv.Error, StopIteration):
            pass
    if len(data) <= 4096:
        return 'legacy'
    raise ValueError('Invalid transfer')


def _helper(path):
    try:
        data = sys.stdin.buffer.read(LIMIT + 1)
        if not data:
            sys.stdout.write('Invalid transfer: no input was received. No reading was changed.\n')
            return 0
        try:
            wire_kind(data)
        except ValueError:
            sys.stdout.write('Invalid transfer: input exceeds the size limit. No reading was changed.\n')
            return 1
        if data.startswith(b'\xef\xbb\xbf'):
            data = data[3:]
            if not data:
                sys.stdout.write('Invalid transfer: no input was received. No reading was changed.\n')
                return 0
            if data.startswith(b'\xef\xbb\xbf'):
                sys.stdout.write('Invalid transfer: the input format is not valid JSON. No reading was changed.\n')
                return 0
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(10)
            conn.connect(path)
            conn.sendall(struct.pack('>I', len(data)) + data)
            length = struct.unpack('>I', _read_exact(conn, 4))[0]
            if length > 1024:
                return 1
            result = _read_exact(conn, length)
        if result == b'Invalid transfer or could not save. No reading was changed.':
            from shortcut_sync import diagnose_transfer
            result = (diagnose_transfer(data) or 'Could not save the transfer. No reading was changed.').encode()
        sys.stdout.buffer.write(result + b'\n')
        return 0
    except (OSError, ValueError):
        return 1


def _connection(config, sockfd, watchfd):
    conn = socket.socket(fileno=int(sockfd))
    child = subprocess.Popen(['/usr/sbin/sshd', '-i', '-e', '-f', config], stdin=conn, stdout=conn,
                             stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    conn.close()
    deadline = time.monotonic() + 30
    try:
        while child.poll() is None:
            if time.monotonic() >= deadline:
                break
            readable, _, _ = select.select([int(watchfd)], [], [], 1)
            if readable and not os.read(int(watchfd), 1):
                break
    finally:
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
    return child.returncode or 0


class SSHListener:
    def __init__(self, directory, address, port, public_key, receive):
        ip = ipaddress.ip_address(address)
        if ip.version != 4 or not (ip == ipaddress.ip_address('127.0.0.1') or any(ip in n for n in NETWORKS)):
            raise ValueError('Invalid local address')
        if type(port) is not int or not 0 <= port <= 65535 or not callable(receive):
            raise ValueError('Invalid listener')
        self.directory, self.address, self.port = Path(directory), address, port
        if '\n' in str(self.directory) or '\r' in str(self.directory):
            raise ValueError('Unsafe directory')
        info = self.directory.lstat()
        if not self.directory.is_dir() or self.directory.is_symlink() or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Unsafe directory')
        self.public_key = normalize_key(public_key)
        self.receive = receive
        self.host_fingerprint = None
        self.running = False
        self._children = []
        self._threads = []
        self._stopping = threading.Event()
        self._temp = None
        self._socket = None
        self._ipc = None
        self._watch_write = None

    def start(self):
        if self.running or self._temp is not None:
            raise ValueError('Already started')
        self._stopping.clear()
        self._threads.clear()
        self._children.clear()
        try:
            host = self.directory / 'host_ed25519'
            if host.is_symlink() or host.with_suffix('.pub').is_symlink():
                raise ValueError('Unsafe host key')
            if not host.exists():
                subprocess.run(['/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(host)],
                               check=True, capture_output=True, timeout=10)
            if not host.is_file() or host.stat().st_uid != os.getuid() or host.stat().st_mode & 0o077:
                raise ValueError('Unsafe host key')
            public = subprocess.run(['/usr/bin/ssh-keygen', '-y', '-f', str(host)], check=True,
                                    capture_output=True, text=True, timeout=10).stdout.strip()
            self.host_fingerprint = key_fingerprint(public)
            self._temp = Path(tempfile.mkdtemp(prefix='pfssh-', dir='/tmp')).resolve()
            ipc_path = str(self._temp / 'input.sock')
            self._ipc = socket.socket(socket.AF_UNIX)
            self._ipc.bind(ipc_path)
            self._ipc.listen(4)
            self._ipc.settimeout(.5)
            helper = ' '.join(shlex.quote(s) for s in (sys.executable, str(Path(__file__).resolve()), '--helper', ipc_path))
            authorized = self._temp / 'authorized'
            authorized.write_text('restrict,command="' + helper.replace('\\', '\\\\').replace('"', '\\"') + '" ' + self.public_key + '\n')
            authorized.chmod(0o600)
            def cfg(path):
                return '"' + str(path).replace('\\', '\\\\').replace('"', '\\"') + '"'
            config = self._temp / 'sshd_config'
            config.write_text(f'''HostKey {cfg(host)}
AuthorizedKeysFile {cfg(authorized)}
StrictModes no
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
UsePAM no
AllowUsers {getpass.getuser()}
AllowAgentForwarding no
AllowTcpForwarding no
AllowStreamLocalForwarding no
X11Forwarding no
PermitTTY no
PermitUserRC no
PermitTunnel no
LoginGraceTime 15
PrintMotd no
LogLevel QUIET
''')
            subprocess.run(['/usr/sbin/sshd', '-t', '-f', str(config)], check=True, capture_output=True, timeout=10)
            self._socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            self._socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            self._socket.bind((self.address, self.port))
            self.port = self._socket.getsockname()[1]
            self._socket.listen(8)
            self._socket.settimeout(.5)
            self._watch_read, self._watch_write = os.pipe()
            self.running = True
            for target, arg in ((self._accept, str(config)), (self._accept_ipc, None)):
                thread = threading.Thread(target=target, args=(arg,), daemon=True)
                thread.start()
                self._threads.append(thread)
        except Exception:
            self.close()
            raise

    def _accept(self, config):
        while not self._stopping.is_set():
            try:
                conn, _ = self._socket.accept()
                self._children = [c for c in self._children if c.poll() is None]
                if len(self._children) >= 8:
                    conn.close()
                    continue
                child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--connection', config,
                                          str(conn.fileno()), str(self._watch_read)],
                                         pass_fds=(conn.fileno(), self._watch_read),
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                conn.close()
                self._children.append(child)
            except socket.timeout:
                continue
            except OSError:
                break

    def _accept_ipc(self, _):
        while not self._stopping.is_set():
            try:
                conn, _ = self._ipc.accept()
                with conn:
                    conn.settimeout(10)
                    length = struct.unpack('>I', _read_exact(conn, 4))[0]
                    if not length or length > LIMIT:
                        continue
                    data = _read_exact(conn, length)
                    result = self.receive(data)
                    if not isinstance(result, str) or len(result.encode()) > 1024:
                        continue
                    output = result.encode()
                    conn.sendall(struct.pack('>I', len(output)) + output)
            except socket.timeout:
                continue
            except Exception:
                if self._stopping.is_set():
                    break

    def close(self):
        self.running = False
        self._stopping.set()
        for sock in (self._socket, self._ipc):
            if sock is not None:
                sock.close()
        if self._watch_write is not None:
            os.close(self._watch_write)
            self._watch_write = None
        for thread in self._threads:
            thread.join(timeout=12)
        for child in self._children:
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if hasattr(self, '_watch_read'):
            os.close(self._watch_read)
            del self._watch_read
        if self._temp is not None:
            shutil.rmtree(self._temp)
            self._temp = None


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--helper':
        sys.exit(_helper(sys.argv[2]))
    if len(sys.argv) == 5 and sys.argv[1] == '--connection':
        sys.exit(_connection(*sys.argv[2:]))
    sys.exit(1)
