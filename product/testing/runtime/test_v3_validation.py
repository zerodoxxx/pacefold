import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import phone_validation


class TransferValidationTest(unittest.TestCase):
    def test_v3_sparse_summaries_and_sessions_round_trip(self):
        data = {'version': 3, 'days': [{'date': '2025-01-01', 'steps': 0,
                  'sleepMinutes': 420, 'activeEnergyKcal': 12.5}], 'events': [],
                'strongSessions': [{'start': '2025-01-01 08:15:00',
                  'sets': [{'exercise': 'Squat', 'reps': 5, 'load': 40},
                           {'exercise': 'Squat', 'reps': None, 'load': None}]}]}
        self.assertEqual(phone_validation.validate_transfer(data), data)
        self.assertEqual(phone_validation.validate_upload(json.dumps(data).encode()), data)

    def test_rejects_private_fields_invalid_values_and_duplicate_sessions(self):
        base = {'version': 3, 'days': [], 'events': []}
        session = {'start': '2025-01-01 08:15:00', 'sets': [{'exercise': 'Squat', 'reps': 5, 'load': 40}]}
        invalid = [dict(base, notes='private'), dict(base, days=[{'date': '2025-01-01', 'steps': True}]),
                   dict(base, days=[{'date': '2025-01-01', 'steps': -1}]),
                   dict(base, days=[{'date': '2025-01-01', 'weightKg': float('nan')}]),
                   dict(base, days=[{'date': '2025-01-01', 'notes': 'private'}]),
                   dict(base, strongSessions=[session, session]),
                   dict(base, strongSessions=[dict(session, notes='private')]),
                   dict(base, strongSessions=[dict(session, start='2025-02-30 08:15:00')]),
                   dict(base, strongSessions=[dict(session, sets=[])]),
                   dict(base, strongSessions=[dict(session, sets=[{'exercise': 'Squat\nsecret', 'reps': 5, 'load': 1}])]),
                   dict(base, strongSessions=[dict(session, sets=[{'exercise': 'Squat', 'reps': True, 'load': 1}])])]
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValueError):
                phone_validation.validate_transfer(data)

    def test_saved_empty_allowed_upload_empty_rejected_and_old_versions_supported(self):
        for version in (1, 2, 3):
            data = {'version': version, 'days': [], 'events': []}
            self.assertEqual(phone_validation.validate_transfer(data), data)
            with self.assertRaises(ValueError):
                phone_validation.validate_upload(json.dumps(data).encode())
        for version in (1, 2):
            data = {'version': version, 'days': [{'date': '2025-01-01', 'steps': 100}], 'events': []}
            self.assertEqual(phone_validation.validate_upload(json.dumps(data).encode()), data)

    def test_duplicate_keys_rejected(self):
        with self.assertRaises(ValueError):
            phone_validation.validate_upload(b'{"version":3,"version":3,"days":[],"events":[]}')

    def test_missing_optional_catalog_only_blocks_v3(self):
        with patch.object(phone_validation, '_METRICS', None):
            self.assertEqual(phone_validation.validate_transfer({'version': 1, 'days': [], 'events': []})['version'], 1)
            self.assertEqual(phone_validation.validate_transfer({'version': 2, 'days': [], 'events': []})['version'], 2)
            with self.assertRaises(ValueError):
                phone_validation.validate_transfer({'version': 3, 'days': [], 'events': []})

    def test_finite_safe_limits_and_zero(self):
        for field, good, bad in [('steps', 0, 2 ** 53), ('sleepMinutes', 1440, 1441),
                                 ('weightKg', 1, 0), ('hrvSDNNMs', 0, -1)]:
            make = lambda value: {'version': 3, 'days': [{'date': '2025-01-01', field: value}], 'events': []}
            self.assertEqual(phone_validation.validate_transfer(make(good)), make(good))
            with self.subTest(field=field), self.assertRaises(ValueError):
                phone_validation.validate_transfer(make(bad))


if __name__ == '__main__':
    unittest.main()
