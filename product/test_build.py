import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class BuildTest(unittest.TestCase):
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
