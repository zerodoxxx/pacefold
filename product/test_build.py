import os
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class BuildTest(unittest.TestCase):
    def test_private_default_inputs_and_explicit_selection(self):
        # Root-level decoys catch accidental reintroduction of the old defaults.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = Path(__file__).resolve().parent
            shutil.copytree(source, root / 'product')
            private_apple = root / 'private/apple_health_export/export.xml'
            private_strong = root / 'private/strong_workouts.csv'
            old_apple = root / 'apple_health_export/export.xml'
            old_strong = root / 'strong_workouts.csv'
            private_apple.parent.mkdir(parents=True)
            old_apple.parent.mkdir(parents=True)

            def write_inputs(apple_path, strong_path, weight, exercise):
                apple_path.write_text(
                    '<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" '
                    f'sourceName="scale" unit="kg" value="{weight}" '
                    'startDate="2024-01-01 12:00:00 +0000" '
                    'endDate="2024-01-01 12:00:00 +0000"/></HealthData>',
                    encoding='utf-8')
                strong_path.write_text(
                    'Date,Workout Name,Exercise Name,Weight,Reps\n'
                    f'2024-01-01 12:00:00,Session,{exercise},40,5\n',
                    encoding='utf-8')

            write_inputs(private_apple, private_strong, 70, 'Squat')
            write_inputs(old_apple, old_strong, 91, 'Row')
            inputs = (private_apple, private_strong, old_apple, old_strong)
            originals = tuple(path.read_bytes() for path in inputs)
            env = os.environ.copy()
            env.pop('OPENAI_API_KEY', None)

            def build_report(*args):
                result = subprocess.run(
                    [sys.executable, '-B', str(root / 'product/build.py'), *map(str, args)],
                    cwd=root, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                html = (root / 'private/product/index.html').read_text(encoding='utf-8')
                return json.loads(html.split('<script type="application/json" id="history-data">', 1)[1].split('</script>', 1)[0])

            report = build_report()
            self.assertEqual(report['apple']['mass'][0]['value'], 70)
            self.assertEqual(report['strong']['sessions'][0]['sets'][0]['exercise'], 'Squat')
            report = build_report('--apple', old_apple, '--strong', old_strong)
            self.assertEqual(report['apple']['mass'][0]['value'], 91)
            self.assertEqual(report['strong']['sessions'][0]['sets'][0]['exercise'], 'Row')

            # Replace only the network server boundary. Parsing and the temporary
            # SQLite journal use the same code as the real entry point.
            runner = '''
import json, sys
sys.path.insert(0, sys.argv.pop(1))
import serve
class Server:
    def __init__(self, address, handler):
        assert address[0] == '127.0.0.1'
        self.server_port = 1
    def serve_forever(self):
        print(json.dumps({'history': self.history, 'sources': self.sources}))
    def server_close(self):
        pass
serve.LocalServer = Server
selected = sys.argv.pop(1) == 'selected'
sys.exit(serve.main(selected_only=selected))
'''
            def start_app(selected=False, *args):
                result = subprocess.run(
                    [sys.executable, '-B', '-c', runner, str(root / 'product'),
                     'selected' if selected else 'default', '--state',
                     str(root / 'private/product/journal.sqlite3'), *map(str, args)],
                    cwd=root, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout.splitlines()[-1])

            loaded = start_app()
            self.assertEqual(loaded['history']['apple']['mass'][0]['value'], 70)
            self.assertEqual(loaded['history']['strong']['sessions'][0]['sets'][0]['exercise'], 'Squat')
            overridden = start_app(False, '--apple', old_apple, '--strong', old_strong)
            self.assertEqual(overridden['history']['apple']['mass'][0]['value'], 91)
            self.assertEqual(overridden['history']['strong']['sessions'][0]['sets'][0]['exercise'], 'Row')
            self.assertEqual(start_app(False, '--empty')['sources'], {'apple': 'skipped', 'strong': 'skipped'})
            skipped = start_app(True, '--apple', private_apple)
            self.assertEqual(skipped['sources'], {'apple': 'ready', 'strong': 'skipped'})
            self.assertEqual(skipped['history']['strong'], {})
            private_apple.unlink()
            private_strong.unlink()
            self.assertEqual(start_app()['sources'], {'apple': 'missing', 'strong': 'missing'})
            missing_report = subprocess.run(
                [sys.executable, '-B', str(root / 'product/build.py')],
                cwd=root, env=env, capture_output=True, text=True)
            self.assertNotEqual(missing_report.returncode, 0)
            self.assertEqual(old_apple.read_bytes(), originals[2])
            self.assertEqual(old_strong.read_bytes(), originals[3])
            write_inputs(private_apple, private_strong, 70, 'Squat')
            self.assertEqual(originals, tuple(path.read_bytes() for path in inputs))

    def test_private_snapshot_and_failed_rebuild(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = Path(__file__).resolve().parent
            shutil.copytree(source, root / 'product')
            apple = root / 'apple.xml'
            strong = root / 'strong.csv'
            apple.write_text('<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="&lt;/script&gt;" unit="kg" value="70" startDate="2024-01-01 12:00:00 +0000" endDate="2024-01-01 12:00:00 +0000"/></HealthData>')
            strong.write_text('Date,Workout Name,Exercise Name,Weight,Reps,Notes\n2024-01-01 12:00:00,Session,Squat,40,5,secret-sentinel\n')
            originals = apple.read_bytes(), strong.read_bytes()
            command = [sys.executable, '-B', str(root / 'product/build.py'), '--apple', str(apple), '--strong', str(strong)]
            result = subprocess.run(command, cwd=root, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            output = root / 'private/product/index.html'
            html = output.read_text()
            self.assertNotIn('secret-sentinel', html)
            self.assertIn('\\u003c/script\\u003e', html)
            self.assertEqual(os.stat(output).st_mode & 0o777, 0o600)
            self.assertEqual(originals, (apple.read_bytes(), strong.read_bytes()))
            apple.write_text('<broken')
            result = subprocess.run(command, cwd=root, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(output.read_text(), html)


if __name__ == '__main__':
    unittest.main()
