"""Fictional loopback-only Shortcut sender for the browser journey."""
import getpass
import json
from pathlib import Path
import subprocess
import sys
import threading

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
import shortcut_sync

state, key_path = sys.argv[1:]
original = shortcut_sync.ShortcutSync


class TestSync(original):
    def __init__(self, path):
        super().__init__(path, _test_address='127.0.0.1', _test_port=0)
        threading.Thread(target=self.sender, daemon=True).start()

    def _status(self):
        result = super()._status()
        result.update(host='Pacefold-Mac.local', address='192.168.1.20', user='person')
        return result

    def sender(self):
        for line in sys.stdin:
            request = {}
            try:
                request = json.loads(line)
                action = request['action']
                if action == 'public':
                    result = {'key': Path(key_path + '.pub').read_text().strip()}
                elif action == 'status':
                    result = {'running': bool(self.listener and self.listener.running)}
                elif action in ('send', 'wrong-key', 'arbitrary', 'send-raw'):
                    port = self.listener.port if self.listener else self.port
                    known = Path(key_path).parent / 'known_hosts'
                    if self.listener and not known.exists():
                        host = subprocess.run(['/usr/bin/ssh-keygen', '-y', '-f',
                                               str(self.directory / 'host_ed25519')],
                                              capture_output=True, text=True, check=True, timeout=10).stdout.strip()
                        known.write_text(f'[127.0.0.1]:{port} {host}\n')
                    actual_key = key_path + '-wrong' if action == 'wrong-key' else key_path
                    args = ['/usr/bin/ssh', '-F', '/dev/null', '-p', str(port), '-o', 'BatchMode=yes',
                            '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
                            '-o', 'StrictHostKeyChecking=yes', '-o', f'UserKnownHostsFile={known}',
                            '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=3',
                            '-i', actual_key, f'{getpass.getuser()}@127.0.0.1',
                            '/bin/echo UNRESTRICTED' if action == 'arbitrary' else 'ignored']
                    payload = request['data'] if action == 'send-raw' else json.dumps(request['data'])
                    completed = subprocess.run(args, input=payload,
                                               capture_output=True, text=True, timeout=10)
                    result = {'exit': completed.returncode, 'output': completed.stdout.strip()}
                else:
                    raise ValueError('Unknown action')
                print('TEST_RESULT ' + json.dumps({'id': request['id'], **result}), flush=True)
            except Exception:
                print('TEST_RESULT ' + json.dumps({'id': request.get('id'), 'error': 'Sender failed'}), flush=True)


shortcut_sync.ShortcutSync = TestSync
import serve
sys.argv = ['serve.py', '--empty', '--state', state, '--port', '0']
raise SystemExit(serve.main())
