import getpass
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from shortcut_ssh import SSHListener, normalize_key, key_fingerprint


class ShortcutSSHTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='pacefold test ')
        self.root = Path(self.temp.name)
        self.known_temp = tempfile.TemporaryDirectory(prefix='pfknown-', dir='/tmp')
        self.known = Path(self.known_temp.name) / 'known'
        self.state = self.root / 'state with spaces'
        self.state.mkdir(mode=0o700)
        for name in ('good', 'bad'):
            subprocess.run(['/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-N', '',
                            '-f', str(self.root / name)], check=True, capture_output=True)
        self.public = (self.root / 'good.pub').read_text().strip()
        self.received = []
        self.listener = SSHListener(self.state, '127.0.0.1', 0, self.public,
                                    lambda data: self.received.append(data) or 'Received')
        self.listener.start()

    def tearDown(self):
        self.listener.close()
        self.known_temp.cleanup()
        self.temp.cleanup()

    def client(self, key='good', command='ignored', extra=(), data=b'fictional'):
        args = ['/usr/bin/ssh', '-F', '/dev/null', '-p', str(self.listener.port),
                '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
                '-o', 'StrictHostKeyChecking=accept-new', '-o', f'UserKnownHostsFile={self.known}',
                '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=3',
                '-i', str(self.root / key), *extra, f'{getpass.getuser()}@127.0.0.1', command]
        return subprocess.run(args, input=data, capture_output=True, timeout=8)

    def test_delivery_and_restrictions(self):
        good = self.client(command='/bin/echo UNRESTRICTED')
        self.assertEqual(good.returncode, 0, good.stderr.decode(errors='replace'))
        self.assertEqual(good.stdout.strip(), b'Received')
        self.assertEqual(self.received, [b'fictional'])
        self.assertNotEqual(self.client(key='bad').returncode, 0)
        self.assertNotEqual(self.client(extra=['-tt']).returncode, 0)
        self.assertNotEqual(self.client(extra=['-W', '127.0.0.1:1']).returncode, 0)
        self.assertNotEqual(self.client(data=b'x' * 4097).returncode, 0)
        self.assertEqual(self.received, [b'fictional'])
        known_fields = self.known.read_text().split()
        (self.root / 'seen.pub').write_text(' '.join(known_fields[1:3]) + '\n')
        fp = subprocess.run(['/usr/bin/ssh-keygen', '-l', '-f', str(self.root / 'seen.pub')],
                            capture_output=True, text=True, check=True).stdout.split()[1]
        self.assertEqual(self.listener.host_fingerprint, fp)

    def test_large_input_requires_a_recognized_format(self):
        header = b'Date,Workout Name,Exercise Name,Weight,Reps,Notes\n'
        raw = header + b'2020-01-02 10:00:00,Day,Squat,20,5,' + b'x' * 5000
        result = self.client(data=raw)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(self.received, [raw])
        self.assertNotEqual(self.client(data=b'x' * 4097).returncode, 0)
        self.assertNotEqual(self.client(data=b'Pacefold Health 1\n' + b'x' * (256 * 1024)).returncode, 0)
        self.assertEqual(self.received, [raw])

    def test_incremental_envelopes_preserve_authenticated_bounded_input(self):
        request = b'Pacefold Health Range 1\nhealth\n2020-01-02\n'
        batch = b'Pacefold Health 2\nhealth\n2020-01-01\n2020-01-02\n' + b'x' * 5000
        self.assertEqual(self.client(data=request).returncode, 0)
        self.assertEqual(self.client(data=batch).returncode, 0)
        self.assertNotEqual(self.client(key='bad', data=request).returncode, 0)
        self.assertNotEqual(self.client(data=request + b'x' * 4096).returncode, 0)
        self.assertNotEqual(self.client(data=batch + b'x' * (256 * 1024)).returncode, 0)
        self.assertEqual(self.received, [request, batch])

    def test_legacy_receiver_error_is_classified_without_exposing_input(self):
        self.listener.close()
        self.listener = SSHListener(self.state, '127.0.0.1', 0, self.public,
                                    lambda data: 'Invalid transfer or could not save. No reading was changed.')
        self.listener.start()
        result = self.client(data=b'{"version":1,"days":[{"date":"bad-secret","steps":5}],"events":[]}')
        self.assertEqual(result.returncode, 0)
        self.assertIn(b'date', result.stdout.lower())
        self.assertNotIn(b'bad-secret', result.stdout)
        self.assertNotIn(b'bad-secret', result.stderr)
        self.assertNotEqual(self.client(key='bad').returncode, 0)

    def test_bom_is_removed_before_legacy_receiver(self):
        self.assertEqual(self.client(data=b'\xef\xbb\xbffictional').returncode, 0)
        self.assertEqual(self.received, [b'fictional'])
        duplicate = self.client(data=b'\xef\xbb\xbf\xef\xbb\xbffictional')
        self.assertIn(b'format', duplicate.stdout.lower())
        self.assertEqual(self.received, [b'fictional'])
        empty = self.client(data=b'\xef\xbb\xbf')
        self.assertIn(b'no input', empty.stdout.lower())
        self.assertEqual(self.received, [b'fictional'])

    def test_close_rebind_and_persistent_identity(self):
        port, fp = self.listener.port, self.listener.host_fingerprint
        self.listener.close()
        self.assertFalse(self.listener.running)
        with socket.socket() as check:
            check.bind(('127.0.0.1', port))
        self.listener = SSHListener(self.state, '127.0.0.1', 0, self.public, lambda data: 'Received')
        self.listener.start()
        self.assertEqual(self.listener.host_fingerprint, fp)

    def test_key_validation(self):
        canonical = normalize_key(self.public)
        self.assertEqual(len(canonical.split()), 2)
        self.assertTrue(key_fingerprint(canonical).startswith('SHA256:'))
        for invalid in ('', 'ssh-ed25519 invalid', 'command="echo bad" ' + self.public,
                        self.public + '\n' + self.public, 'ssh-rsa AAAA'):
            with self.subTest(invalid=invalid[:20]), self.assertRaises(ValueError):
                normalize_key(invalid)


if __name__ == '__main__':
    unittest.main()
