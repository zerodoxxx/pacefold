import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))
from coach_journal import journal_series, strength_summary


class JournalTest(unittest.TestCase):
    def test_transfer_v3_retains_existing_event_counts_without_sharing_health_or_sets(self):
        data = {'version': 3, 'days': [{'date': '2025-01-01', 'steps': 98765}],
                'events': [{'id': 'PRIVATE_ID', 'at': '2025-01-01T12:00:00Z', 'kind': 'smoked', 'count': 2}],
                'strongSessions': [{'start': '2025-01-01 12:00:00', 'sets': [{'exercise': 'PRIVATE_LIFT', 'reps': 4, 'load': 99}]}]}
        result = journal_series({'transfer': {'data': data}}, '2025-12-31')
        self.assertEqual(result['quit']['2025-01-01']['cigarettes'], 2)
        self.assertNotIn('PRIVATE_', json.dumps(result))
        self.assertNotIn('98765', json.dumps(result))

    def test_transfer_v2_keeps_event_counts_without_exposing_new_metrics(self):
        data = {'version': 2, 'days': [{'date': '2025-01-01', 'weightKg': 72,
                                      'restingHeartRateBpm': 61, 'hrvSDNNMs': 44,
                                      'activeEnergyKcal': 300}],
                'events': [{'id': 'PRIVATE_ID', 'at': '2025-01-01T12:00:00Z',
                            'kind': 'smoked', 'count': 2, 'trigger': 'PRIVATE_TRIGGER'}]}
        result = journal_series({'transfer': {'data': data}}, '2025-12-31')
        self.assertEqual(result['quit']['2025-01-01']['cigarettes'], 2)
        self.assertEqual(result['weight'], {})
        self.assertNotIn('PRIVATE_', json.dumps(result))
        self.assertNotIn('restingHeartRateBpm', json.dumps(result))
        self.assertNotIn('activeEnergyKcal', json.dumps(result))

    def test_whitelisted_journal_values_and_deduplicated_events(self):
        modules = {
            'today': {'data': {'days': {'2025-01-01': {'energy': 'High', 'plan': 'PRIVATE_NOTE'}, '2028-01-01': {'energy': 'Low'}}}},
            'nutrition': {'data': {'version': 1, 'days': {'2025-01-01': {'kg': 70, 'complete': True, 'foods': [{'name': 'PRIVATE_FOOD', 'unit': 'g', 'quantity': 2, 'kcal': 30, 'proteinG': 4}]}}}},
            'training': {'data': {'version': 1, 'waist': {'2025-01-01': 80}, 'preferences': {}}},
            'quit': {'data': {'events': [{'id': 'PRIVATE_ID', 'at': '2025-01-01T12:00:00Z', 'kind': 'smoked', 'count': 2, 'trigger': 'PRIVATE_TRIGGER'}]}},
            'transfer': {'data': {'events': [{'id': 'PRIVATE_ID', 'at': '2025-01-01T12:00:00Z', 'kind': 'smoked', 'count': 2}]}},
        }
        result = journal_series(modules, '2025-12-31')
        self.assertEqual(result['energy'], {'2025-01-01': 'High'})
        self.assertEqual(result['weight']['2025-01-01'], 70)
        self.assertEqual(result['waist']['2025-01-01'], 80)
        self.assertEqual(result['nutrition']['2025-01-01'], {'kcal': 60, 'protein': 8, 'complete': True})
        self.assertEqual(result['quit']['2025-01-01']['cigarettes'], 2)
        self.assertNotIn('PRIVATE_', json.dumps(result))

    def test_strength_summarizes_only_confirmed_units_and_two_days(self):
        sessions = [{'start': date + ' 09:00:00', 'sets': [{'exercise': 'PRIVATE_LIFT', 'reps': 5, 'load': n}]} for date, n in [('2025-01-01', 10), ('2025-01-02', 20), ('2025-02-01', 30), ('2025-02-02', 40)]]
        ranges = [{'from': '2025-01-01', 'to': '2025-01-31'}, {'from': '2025-02-01', 'to': '2025-02-28'}]
        modules = {'training': {'data': {'version': 1, 'preferences': {'units': [{'exercise': 'PRIVATE_LIFT', 'unit': 'kg', 'ranges': ranges}]}}}}
        jan, local = strength_summary(sessions, modules, '2025-01-01', '2025-01-31', '')
        feb, _ = strength_summary(sessions, modules, '2025-02-01', '2025-02-28', '')
        self.assertIn('15', ' '.join(jan))
        self.assertIn('35', ' '.join(feb))
        self.assertNotIn('PRIVATE_LIFT', ' '.join(jan + feb))
        self.assertIn('PRIVATE_LIFT', ' '.join(local))
        unknown, _ = strength_summary(sessions, {}, '2025-01-01', '2025-01-31', '')
        self.assertNotIn('15 kg', ' '.join(unknown))
        sparse, _ = strength_summary(sessions, modules, '2025-01-01', '2025-01-01', '')
        self.assertNotIn('10 kg', ' '.join(sparse))


if __name__ == '__main__':
    unittest.main()
