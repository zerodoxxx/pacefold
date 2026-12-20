import tempfile
import unittest
from pathlib import Path

import strong


class StrongImportTest(unittest.TestCase):
    def read(self, content):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'sets.csv'
            path.write_text(content, encoding='utf-8')
            return strong.read_strong(path)

    def test_sessions_values_duplicates_and_private_fields(self):
        result = self.read('Date,Workout Name,Exercise Name,Weight,Reps,Set Order,Notes\n'
                           '2026-01-01 10:00:00,Secret workout,Squat,20,5,1,secret note\n'
                           '2026-01-01 10:00:00,Secret workout,Squat,20,5,1,secret note\n'
                           '2026-01-01 10:00:00,Other workout,Pull,0,,1,secret note\n'
                           '2026-01-02 10:00:00,Third,Row,nan,inf,1,secret note\n'
                           'bad,Third,Row,1,1,1,secret note\n')
        self.assertEqual(result['rows'], 5)
        self.assertEqual(len(result['sessions']), 3)
        self.assertEqual(len(result['sessions'][0]['sets']), 2)
        self.assertEqual(result['sessions'][1]['sets'][0]['load'], 0)
        self.assertIsNone(result['sessions'][1]['sets'][0]['reps'])
        self.assertIsNone(result['sessions'][2]['sets'][0]['load'])
        self.assertTrue(any('repeat' in k.lower() and v == 1 for k, v in result['issues'].items()))
        self.assertNotIn('secret', str(result).lower())
        self.assertNotIn('workout', str(result).lower())

    def test_empty_bad_headers_and_broken_csv(self):
        self.assertEqual(self.read('Date,Workout Name,Exercise Name,Weight,Reps\n')['sessions'], [])
        with self.assertRaises(ValueError):
            self.read('Date,Weight\n')
        with self.assertRaises(ValueError):
            self.read('Date,Workout Name,Exercise Name,Weight,Reps\n"unfinished')


if __name__ == '__main__':
    unittest.main()
