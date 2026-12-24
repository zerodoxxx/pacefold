"""Start and stop the default local service independently of Terminal."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import subprocess
import sys
import time
import webbrowser


ROOT = Path(__file__).resolve().parent.parent
URL = re.compile(r'^http://127\.0\.0\.1:([0-9]{1,5})/$')


def process_info(pid):
    result = subprocess.run(['ps', '-p', str(pid), '-o', 'lstart=', '-o', 'command='],
                            capture_output=True, text=True, errors='replace', check=False)
    parts = result.stdout.strip().split(None, 5)
    if result.returncode or len(parts) != 6:
        return None
    return ' '.join(parts[:5]), parts[5]


def in_project(pid):
    result = subprocess.run(['lsof', '-a', '-p', str(pid), '-d', 'cwd', '-Fn'],
                            capture_output=True, text=True, errors='replace', check=False)
    return any(line == f'n{ROOT}' for line in result.stdout.splitlines())


def is_service(command):
    executable = command.split(None, 1)[0].lower()
    return ('python' in executable and ('product/serve.py' in command or
            ('import serve' in command and 'selected_only=True' in command)))


def matches(state):
    if not isinstance(state, dict) or type(state.get('pid')) is not int or state['pid'] <= 1:
        return False
    info = process_info(state['pid'])
    return bool(info and info[0] == state.get('started') and is_service(info[1])
                and in_project(state['pid']))


def other_service():
    result = subprocess.run(['ps', '-axo', 'pid=,args='], capture_output=True,
                            text=True, errors='replace', check=False)
    if result.returncode:
        raise OSError('Could not inspect running services')
    for line in result.stdout.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2 and parts[0].isdigit() and is_service(parts[1]):
            if in_project(int(parts[0])):
                return True
    return False


def read_file(directory, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW
    try:
        fd = os.open(name, flags, dir_fd=directory)
    except FileNotFoundError:
        return ''
    with os.fdopen(fd, 'r', errors='replace') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise OSError('Unsafe launcher file')
        return file.read(16384)


def read_state(directory):
    try:
        return json.loads(read_file(directory, 'service.json'))
    except ValueError:
        return None


def replace_file(directory, name):
    temporary = '.new-' + secrets.token_hex(12)
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW,
                 0o600, dir_fd=directory)
    try:
        os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
    except BaseException:
        os.close(fd)
        os.unlink(temporary, dir_fd=directory)
        raise
    return fd


def lock_runtime():
    directory = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for name in ('private', 'product', 'launcher'):
            try:
                os.mkdir(name, mode=0o700, dir_fd=directory)
            except FileExistsError:
                pass
            next_directory = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                                     dir_fd=directory)
            os.close(directory)
            directory = next_directory
        os.fchmod(directory, 0o700)
        try:
            fd = os.open('lock', os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW,
                         0o600, dir_fd=directory)
        except FileExistsError:
            fd = os.open('lock', os.O_RDWR | os.O_NOFOLLOW, dir_fd=directory)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            os.close(fd)
            raise OSError('Unsafe launcher lock')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
        except BaseException:
            os.close(fd)
            raise
        return directory, fd
    except BaseException:
        os.close(directory)
        raise


def background(directory, fd):
    # The inherited lock spans spawn through recording the eventual service PID.
    try:
        info = process_info(os.getpid())
        if not info:
            return 1
        with os.fdopen(replace_file(directory, 'service.json'), 'w') as state:
            json.dump({'pid': os.getpid(), 'started': info[0]}, state)
        os.set_inheritable(fd, False)
        os.set_inheritable(directory, False)
        os.execv(sys.executable, [sys.executable, '-B', 'product/serve.py', '--port', '0'])
    finally:
        os.close(fd)
        os.close(directory)
    return 1


def wait_ready(directory, state):
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        if not matches(state):
            output = read_file(directory, 'service.log')
            messages = ('Could not open the journal.', 'Could not use that port.',
                        'Could not start the local app.', 'The port is invalid.')
            for line in output.splitlines():
                if line.startswith(messages):
                    print(line, file=sys.stderr)
                    return None
            print('Could not start Pacefold. Check the inputs and journal.', file=sys.stderr)
            return None
        for line in read_file(directory, 'service.log').splitlines():
            match = URL.fullmatch(line.strip())
            if match and 1 <= int(match.group(1)) <= 65535:
                return line.strip()
        time.sleep(0.1)
    print('Pacefold is still starting. Open Start again in a moment.', file=sys.stderr)
    return None


def open_browser(url):
    print(url, flush=True)
    try:
        opened = webbrowser.open(url)
    except Exception:
        opened = False
    if not opened:
        print('Could not open the browser. Open the address above manually.', file=sys.stderr)
        return 1
    print('Pacefold is running. You can close Terminal. Use Stop Pacefold.command to stop it.')
    return 0


def start():
    directory, fd = lock_runtime()
    try:
        state = read_state(directory)
        if not matches(state):
            if other_service():
                print('Pacefold is already running in Terminal. Stop it with Control-C first.', file=sys.stderr)
                return 1
            print('Starting Pacefold. Reading your exports may take a moment.', flush=True)
            with os.fdopen(replace_file(directory, 'service.log'), 'w') as output:
                subprocess.Popen([sys.executable, '-B', str(Path(__file__).resolve()),
                                  'background', str(directory), str(fd)], cwd=ROOT, stdin=subprocess.DEVNULL,
                                 stdout=output, stderr=output, start_new_session=True,
                                 pass_fds=(directory, fd))
            # The child retains this lock until it has stored its identity and execs.
            os.close(fd)
            os.close(directory)
            fd = directory = None
            directory, fd = lock_runtime()
            state = read_state(directory)
        if not state:
            print('Could not start Pacefold. Please try again.', file=sys.stderr)
            return 1
        url = wait_ready(directory, state)
        return open_browser(url) if url else 1
    finally:
        if fd is not None:
            os.close(fd)
        if directory is not None:
            os.close(directory)


def stop():
    directory, fd = lock_runtime()
    try:
        state = read_state(directory)
        if not matches(state):
            try:
                os.unlink('service.json', dir_fd=directory)
            except FileNotFoundError:
                pass
            print('Pacefold is already stopped.')
            return 0
        pid = state['pid']
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and matches(state):
            time.sleep(0.1)
        if matches(state):
            print('Pacefold is still stopping. Try Stop again.', file=sys.stderr)
            return 1
        os.unlink('service.json', dir_fd=directory)
        print('Pacefold stopped.')
        return 0
    finally:
        os.close(fd)
        os.close(directory)


def main():
    os.umask(0o077)
    try:
        if len(sys.argv) == 4 and sys.argv[1] == 'background':
            return background(int(sys.argv[2]), int(sys.argv[3]))
        if len(sys.argv) == 2 and sys.argv[1] == 'start':
            return start()
        if len(sys.argv) == 2 and sys.argv[1] == 'stop':
            return stop()
        print('Choose start or stop.', file=sys.stderr)
    except (OSError, ValueError):
        print('Pacefold could not complete the request. Check access to the project folder.', file=sys.stderr)
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
