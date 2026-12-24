"""Finder launcher lifecycle using an isolated fictional project."""
import http.client
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
from urllib.parse import urlsplit


PROJECT = Path(__file__).resolve().parents[3]
URL = re.compile(r'http://127\.0\.0\.1:\d+/')


@unittest.skipUnless(sys.platform == 'darwin', 'Finder commands require macOS')
class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='pacefold-launch-test-')
        self.root = Path(self.temp.name).resolve()
        product = self.root / 'product'
        product.mkdir()
        for path in (PROJECT / 'product').glob('*.py'):
            shutil.copy2(path, product / path.name)
        live = product / 'live'
        live.mkdir()
        (live / 'index.html').write_text('<title>Fictional Pacefold</title>')
        # Use the real server but a fictional receiver with no network listener.
        (product / 'shortcut_sync.py').write_text(
            'from pathlib import Path\n'
            'class ShortcutSync:\n'
            ' def __init__(self, state): self.state = Path(state)\n'
            ' def start(self): pass\n'
            ' def close(self): self.state.with_suffix(".closed").write_text("closed")\n'
        )
        for name in ('Start Pacefold.command', 'Stop Pacefold.command'):
            path = PROJECT / name
            if path.exists():
                shutil.copy2(path, self.root / name)
        self.env = dict(os.environ, BROWSER='/usr/bin/true')
        self.env.pop('OPENAI_API_KEY', None)
        self.foreground = None

    def tearDown(self):
        if self.foreground and self.foreground.poll() is None:
            self.foreground.terminate()
            self.foreground.communicate(timeout=5)
        # Only stop a service whose open journal and working directory both
        # identify this temporary project, even when the assertion failed.
        journal = self.root / 'private' / 'product' / 'journal.sqlite3'
        if journal.exists():
            found = subprocess.run(['lsof', '-t', str(journal)], capture_output=True, text=True)
            for item in found.stdout.splitlines():
                pid = int(item)
                cwd = subprocess.run(['lsof', '-a', '-p', item, '-d', 'cwd', '-Fn'], capture_output=True, text=True)
                command = subprocess.run(['ps', '-p', item, '-o', 'command='], capture_output=True, text=True)
                if f'n{self.root}\n' in cwd.stdout and 'product/serve.py' in command.stdout:
                    os.kill(pid, signal.SIGTERM)
        self.temp.cleanup()

    def command(self, name):
        path = self.root / name
        if not path.exists():
            self.fail(f'{name} is missing')
        process = subprocess.Popen([str(path)], cwd=self.root, env=self.env,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   text=True, start_new_session=True)
        try:
            output, _ = process.communicate(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGTERM)
            process.communicate(timeout=5)
            self.fail(f'{name} did not return after starting Pacefold')
        return process.returncode, output

    def assert_available(self, url):
        parsed = urlsplit(url)
        conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=3)
        try:
            conn.request('GET', '/')
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertIn(b'Fictional Pacefold', response.read())
        finally:
            conn.close()

    def test_start_survives_launcher_exit_and_stop_cleans_up(self):
        status, output = self.command('Start Pacefold.command')
        self.assertEqual(status, 0, output)
        match = URL.search(output)
        self.assertIsNotNone(match, output)
        url = match.group()
        self.assert_available(url)

        status, second = self.command('Start Pacefold.command')
        self.assertEqual(status, 0, second)
        self.assertEqual(URL.search(second).group(), url)
        self.assert_available(url)

        status, output = self.command('Stop Pacefold.command')
        self.assertEqual(status, 0, output)
        with self.assertRaises(OSError):
            self.assert_available(url)
        self.assertEqual((self.root / 'private/product/journal.closed').read_text(), 'closed')
        status, output = self.command('Stop Pacefold.command')
        self.assertEqual(status, 0, output)

    def test_existing_foreground_service_is_not_replaced_or_stopped(self):
        self.foreground = subprocess.Popen(
            [sys.executable, '-B', 'product/serve.py', '--port', '0'],
            cwd=self.root, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, start_new_session=True)
        self.assertTrue(select.select([self.foreground.stdout], [], [], 8)[0], 'foreground startup timed out')
        url = self.foreground.stdout.readline().strip()
        self.assertRegex(url, URL)
        self.assert_available(url)

        status, output = self.command('Start Pacefold.command')
        self.assertNotEqual(status, 0, output)
        self.assertIn('Control-C', output)
        self.assert_available(url)
        status, output = self.command('Stop Pacefold.command')
        self.assert_available(url)
        self.assertIsNone(self.foreground.poll())

    def test_start_and_stop_preserve_files_linked_from_launcher_state(self):
        # Starting must never overwrite an unrelated file through a link.
        runtime = self.root / 'private' / 'product' / 'launcher'
        sentinel = self.root / 'fictional-sentinel.txt'
        expected = 'Fictional content that must remain intact.\n'
        for name in ('service.log', 'service.json'):
            for kind in ('symlink', 'hardlink'):
                with self.subTest(name=name, kind=kind):
                    shutil.rmtree(runtime, ignore_errors=True)
                    runtime.mkdir(parents=True)
                    sentinel.write_text(expected)
                    if kind == 'symlink':
                        (runtime / name).symlink_to(sentinel)
                    else:
                        os.link(sentinel, runtime / name)
                    status, output = self.command('Start Pacefold.command')
                    self.assertEqual(sentinel.read_text(), expected, output)
                    if status == 0:
                        self.assertIsNotNone(URL.search(output), output)
                        stop_status, stop_output = self.command('Stop Pacefold.command')
                        self.assertEqual(stop_status, 0, stop_output)
                    else:
                        self.assertTrue(output.strip(), 'refusal must explain the problem')
                    self.assertEqual(sentinel.read_text(), expected)


if __name__ == '__main__':
    unittest.main()
