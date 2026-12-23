import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from coach_history import summarize


def plan(metrics, periods, group='period'):
    return {'metrics': metrics, 'periods': periods, 'groupBy': group, 'exercise': ''}


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.history = {'apple': {'steps': [
            {'date': '2025-01-01', 'source': 'PRIVATE_PHONE', 'count': 100},
            {'date': '2025-01-02', 'source': 'PRIVATE_PHONE', 'count': 200},
            {'date': '2025-03-01', 'source': 'PRIVATE_PHONE', 'count': 400},
            {'date': '2025-01-01', 'source': 'OTHER_DEVICE', 'count': 900},
        ], 'sleep': [{'date': '2025-01-01', 'minutes': 420}]},
            'strong': {'sessions': [{'start': '2025-01-01 10:00:00', 'sets': []},
                                    {'start': '2025-01-01 11:00:00', 'sets': []},
                                    {'start': '2025-03-01 10:00:00', 'sets': []}]}}

    def ask(self, metrics, periods, group='period'):
        return summarize(self.history, {}, plan(metrics, periods, group), '2025-03-07')

    def test_compared_workouts_count_sessions_and_keep_dates(self):
        shared, _ = self.ask(['workouts'], [{'from': '2025-01-01', 'to': '2025-01-31'}, {'from': '2025-03-01', 'to': '2025-03-07'}])
        result = '\n'.join(shared)
        self.assertIn('2025-01-01', result)
        self.assertIn('2 sessions', result)
        self.assertIn('1 session on 1 recorded day', result)

    def test_consistent_steps_source_and_single_day_privacy(self):
        shared, local = self.ask(['steps', 'sleep'], [{'from': '2025-01-01', 'to': '2025-01-31'}, {'from': '2025-03-01', 'to': '2025-03-07'}])
        self.assertNotIn('PRIVATE_PHONE', '\n'.join(shared))
        self.assertIn('PRIVATE_PHONE', '\n'.join(local))
        self.assertIn('150', '\n'.join(shared))
        self.assertNotIn('420', '\n'.join(shared))
        self.assertIn('420', '\n'.join(local))

    def test_all_history_groups_include_old_and_recent(self):
        shared, _ = self.ask(['workouts'], [{'from': '', 'to': ''}], 'month')
        result = '\n'.join(shared)
        self.assertIn('2025-01', result)
        self.assertIn('2025-03', result)

    def test_relative_month_plan_and_journal_weight_override(self):
        self.history['strong']['sessions'].append({'start': '2025-02-03 08:00:00', 'sets': []})
        self.history['apple']['mass'] = [
            {'date': '2025-02-03', 'value': 200, 'unit': 'lb'},
            {'date': '2025-02-04', 'value': 80, 'unit': 'kg'},
        ]
        modules = {'nutrition': {'data': {'version': 1, 'days': {'2025-02-03': {'kg': 70}}}}}
        p = plan(['workouts', 'weight'], [{'from': '2025-02-01', 'to': '2025-02-28'}])
        shared, _ = summarize(self.history, modules, p, '2025-03-07')
        self.assertIn('1 session on 1 recorded day', '\n'.join(shared))
        self.assertIn('75 kg', '\n'.join(shared))

    def test_numeric_mean_median_and_steps_total(self):
        self.history['apple']['steps'].append({'date': '2025-01-03', 'source': 'PRIVATE_PHONE', 'count': 900})
        self.history['apple']['sleep'].extend([{'date': '2025-01-02', 'minutes': 420}, {'date': '2025-01-03', 'minutes': 600}])
        shared, local = self.ask(['steps', 'sleep'], [{'from': '2025-01-01', 'to': '2025-01-31'}])
        result = '\n'.join(shared)
        self.assertIn('median 200 steps', result)
        self.assertIn('mean 400 steps', result)
        self.assertIn('total 1200 steps', result)
        self.assertIn('mean 480 minutes', result)
        self.assertIn('total 1440 minutes', result)
        self.assertIn('Apple Health', '\n'.join(local))
        self.assertNotIn('PRIVATE_PHONE', result)

    def test_grouped_period_shows_effective_bucket_dates(self):
        shared, _ = self.ask(['workouts'], [{'from': '2025-01-15', 'to': '2025-03-07'}], 'month')
        result = '\n'.join(shared)
        self.assertIn('2025-01-15 to 2025-03-07', result)
        self.assertIn('2025-03-01 to 2025-03-07', result)

    def test_grouped_strength_and_weight_keep_months_and_private_names(self):
        sessions = []
        for day, load in [('2025-01-03', 50), ('2025-01-09', 50),
                          ('2025-02-03', 60), ('2025-02-09', 60)]:
            sessions.append({'start': day + ' 09:00:00', 'sets': [
                {'exercise': 'PRIVATE_LIFT', 'reps': 5, 'load': load, 'unit': 'kg'}]})
        history = {'strong': {'sessions': sessions}, 'apple': {'mass': [
            {'date': day, 'value': value, 'unit': 'kg'} for day, value in [
                ('2025-01-03', 80), ('2025-01-09', 80),
                ('2025-02-03', 78), ('2025-02-09', 78)]]}}
        shared, local = summarize(history, {}, plan(['strength', 'weight'],
                                  [{'from': '2025-01-01', 'to': '2025-02-28'}], 'month'), '2025-03-07')
        text = '\n'.join(shared)
        self.assertIn('2025-01-01 to 2025-01-31, 2 recorded days: median session load 50', text)
        self.assertIn('2025-02-01 to 2025-02-28, 2 recorded days: median session load 60', text)
        self.assertIn('median 80 kg', text)
        self.assertIn('median 78 kg', text)
        self.assertNotIn('PRIVATE_LIFT', text)
        self.assertIn('PRIVATE_LIFT', '\n'.join(local))

    def test_grouped_strength_limits_groups_and_reports_coarsening(self):
        sessions = []
        for year in range(2019, 2025):
            for month in range(1, 13):
                day = f'{year}-{month:02d}-01'
                sets = [{'exercise': f'Lift {n}', 'reps': 5, 'load': 50, 'unit': 'kg'}
                        for n in range(6)]
                sessions.append({'start': day + ' 09:00:00', 'sets': sets})
        shared, _ = summarize({'strong': {'sessions': sessions}}, {},
                              plan(['strength'], [{'from': '2019-01-01', 'to': '2024-12-31'}], 'month'),
                              '2025-03-07')
        text = '\n'.join(shared)
        self.assertIn('Grouping changed from month to year', text)
        self.assertIn('2019-01-01 to 2019-12-31', text)
        self.assertIn('2024-01-01 to 2024-12-31', text)
        self.assertIn('Additional lift groups were omitted', text)
        self.assertEqual(sum('median session load' in line for line in shared), 30)

    def test_nutrition_complete_coverage_and_quit_limits(self):
        modules = {'nutrition': {'data': {'version': 1, 'days': {
            '2025-01-01': {'complete': True, 'foods': [{'quantity': 1, 'kcal': 500, 'proteinG': 30}]},
            '2025-01-02': {'complete': False, 'foods': [{'quantity': 1, 'kcal': 700, 'proteinG': 40}]},
        }}}}
        shared, local = summarize(self.history, modules, plan(['nutrition'], [{'from': '2025-01-01', 'to': '2025-01-31'}]), '2025-03-07')
        self.assertIn('1 complete', '\n'.join(shared))
        self.assertIn('Journal', '\n'.join(local))

    def test_missing_period_is_explicit(self):
        shared, _ = self.ask(['sleep'], [{'from': '2025-02-01', 'to': '2025-02-28'}])
        self.assertIn('unavailable', '\n'.join(shared).lower())


if __name__ == '__main__':
    unittest.main()
