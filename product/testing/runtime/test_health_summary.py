"""Fictional phone data exercises the summary boundary, never private records."""
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from health_summary import METRICS, parse_health
import health_summary


def payload(*lines):
    return ('Pacefold Health 1\n2020-01-02\n' + '\n'.join(lines) + '\n').encode()


def range_payload(*lines, preset='health', start='2020-01-02', end='2020-01-03'):
    return ('Pacefold Health 2\n' + preset + '\n' + start + '\n' + end + '\n'
            + '\n'.join(lines) + '\n').encode()


class HealthSummaryTest(unittest.TestCase):
    def test_range_preserves_each_day_zero_and_medians(self):
        data, skipped, preset, start, end = health_summary.parse_health_v2(range_payload(
            'steps|2020-01-03|0|count', 'steps|2020-01-02|15|count',
            'hrvSDNNMs|2020-01-02|10|ms', 'hrvSDNNMs|2020-01-02|30|ms',
            'hrvSDNNMs|2020-01-03|40|ms'))
        self.assertEqual((preset, start, end), ('health', '2020-01-02', '2020-01-03'))
        self.assertEqual(skipped, 0)
        self.assertEqual(data, {'version': 3, 'events': [], 'days': [
            {'date': '2020-01-02', 'steps': 15, 'hrvSDNNMs': 20},
            {'date': '2020-01-03', 'steps': 0, 'hrvSDNNMs': 40}]})

    def test_range_omits_ambiguous_daily_totals_without_losing_other_days(self):
        data, skipped, *_ = health_summary.parse_health_v2(range_payload(
            'steps|2020-01-02|5|count', 'steps|2020-01-02|7|count',
            'activeEnergyKcal|2020-01-02|8|kcal', 'steps|2020-01-03|0|count',
            'activeEnergyKcal|2020-01-03|1|unknown'))
        self.assertEqual(data['days'], [{'date': '2020-01-02', 'activeEnergyKcal': 8},
                                        {'date': '2020-01-03', 'steps': 0}])
        self.assertEqual(skipped, 2)

    def test_range_sleep_clips_each_local_day_and_unions_overlaps(self):
        import os, time
        previous = os.environ.get('TZ')
        os.environ['TZ'] = 'UTC'
        time.tzset()
        try:
            data, skipped, *_ = health_summary.parse_health_v2(range_payload(
                'sleep|core|2020-01-02T17:30:00+00:00|2020-01-02T18:30:00+00:00',
                'sleep|core|2020-01-02T18:00:00+00:00|2020-01-02T19:00:00+00:00'))
        finally:
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()
        self.assertEqual(skipped, 0)
        self.assertEqual(data['days'], [
            {'date': '2020-01-02', 'sleepMinutes': 30, 'sleepCoreMinutes': 30},
            {'date': '2020-01-03', 'sleepMinutes': 60, 'sleepCoreMinutes': 60}])

    def test_range_sleep_uses_local_boundaries_across_dst(self):
        import os, time
        previous = os.environ.get('TZ')
        os.environ['TZ'] = 'America/New_York'
        time.tzset()
        try:
            data, skipped, *_ = health_summary.parse_health_v2(range_payload(
                'sleep|core|2020-03-07T17:30:00-05:00|2020-03-07T18:30:00-05:00',
                'sleep|deep|2020-03-07T23:00:00-05:00|2020-03-08T03:00:00-04:00',
                start='2020-03-07', end='2020-03-08'))
        finally:
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()
        self.assertEqual(skipped, 0)
        self.assertEqual(data['days'], [
            {'date': '2020-03-07', 'sleepMinutes': 30, 'sleepCoreMinutes': 30},
            {'date': '2020-03-08', 'sleepMinutes': 210,
             'sleepCoreMinutes': 30, 'sleepDeepMinutes': 180}])

    def test_range_rejects_invalid_dates_values_shapes_and_empty_data(self):
        invalid = [
            b'', b'Pacefold Health 2\nactivity\n2020-01-02\n2020-01-03\n',
            range_payload('steps|2020-01-01|1|count'),
            range_payload('steps|2020-01-04|1|count'),
            range_payload('steps|2020-01-02|NaN|count'),
            range_payload('steps|2020-01-02|1|count|extra'),
            range_payload('sleep|core|invalid|invalid'),
            range_payload('proteinG|2020-01-02|1|unknown'),
            range_payload('steps|2020-01-02|1|count', preset='other'),
            range_payload('steps|2020-01-02|1|count', start='bad'),
            range_payload('steps|2020-01-02|1|count', start='2020-01-04'),
            range_payload('steps|2020-01-02|1|count', end='9999-12-31'),
            range_payload('steps|2020-01-02|1|count') + b'x' * (256 * 1024),
            range_payload('steps|2020-01-02|1|count') + b'\xff',
        ]
        for raw in invalid:
            with self.subTest(raw=raw[:80]), self.assertRaises(ValueError):
                health_summary.parse_health_v2(raw)

    def test_range_one_day_matches_existing_parser(self):
        raw = range_payload('steps|2020-01-02|0|count', 'activeEnergyKcal|2020-01-02|31|kcal',
                            preset='activity', end='2020-01-02')
        data, skipped, preset, *_ = health_summary.parse_health_v2(raw)
        old_data, old_skipped = parse_health(payload('steps|0|count', 'activeEnergyKcal|31|kcal'))
        self.assertEqual((data, skipped, preset), (old_data, old_skipped, 'activity'))

    def test_range_rejects_sleep_interval_with_excessive_day_expansion(self):
        # One malformed interval must not create tens of thousands of day records.
        raw = range_payload('sleep|core|1900-01-01T00:00:00+00:00|2020-01-03T00:00:00+00:00',
                            start='1900-01-01')
        with self.assertRaises(ValueError):
            health_summary.parse_health_v2(raw)

    def test_day_values_and_unknown_are_not_zero(self):
        result, skipped = parse_health(payload('steps|0|count', 'activeEnergyKcal|31|kcal',
                                               'weightKg|154.3234|lb', 'proteinG|20|unknown'))
        self.assertEqual(result['version'], 3)
        self.assertEqual(result['events'], [])
        self.assertEqual(result['days'][0]['steps'], 0)
        self.assertEqual(result['days'][0]['activeEnergyKcal'], 31)
        self.assertAlmostEqual(result['days'][0]['weightKg'], 70, delta=.01)
        self.assertNotIn('proteinG', result['days'][0])
        self.assertEqual(skipped, 1)

    def test_totals_never_sum_duplicates(self):
        result, skipped = parse_health(payload('steps|5|count', 'steps|7|count', 'proteinG|1|g'))
        self.assertNotIn('steps', result['days'][0])
        self.assertGreater(skipped, 0)

    def test_medians_and_conflicting_weights(self):
        result, skipped = parse_health(payload('hrvSDNNMs|10|ms', 'hrvSDNNMs|30|ms',
                                               'weightKg|70|kg', 'weightKg|73|kg'))
        self.assertEqual(result['days'][0]['hrvSDNNMs'], 20)
        self.assertNotIn('weightKg', result['days'][0])
        self.assertGreater(skipped, 0)

    def test_unknown_unit_on_one_duplicate_leaves_the_metric_unknown(self):
        result, skipped = parse_health(payload('steps|5|count', 'steps|7|unknown',
                                               'activeEnergyKcal|0|Cal'))
        self.assertNotIn('steps', result['days'][0])
        self.assertEqual(result['days'][0]['activeEnergyKcal'], 0)
        self.assertGreater(skipped, 0)

    def test_unknown_sleep_stage_is_skipped_without_losing_steps(self):
        result, skipped = parse_health(payload('steps|3|steps',
            'sleep|in bed|2020-01-01T22:00:00+00:00|2020-01-02T00:00:00+00:00'))
        self.assertEqual(result['days'][0]['steps'], 3)
        self.assertNotIn('sleepMinutes', result['days'][0])
        self.assertEqual(skipped, 1)

    def test_no_supported_readings_are_rejected(self):
        with self.assertRaises(ValueError):
            parse_health(payload('proteinG|1|unknown'))

    def test_sleep_unions_overlaps_and_clips_window(self):
        # Explicit offsets make the absolute durations independent of system timezone.
        import os, time
        previous = os.environ.get('TZ')
        os.environ['TZ'] = 'UTC'
        time.tzset()
        try:
            result, _ = parse_health(payload('sleep|core|2020-01-01T17:30:00+00:00|2020-01-01T19:00:00+00:00',
                                              'sleep|core|2020-01-01T18:30:00+00:00|2020-01-01T19:30:00+00:00'))
        finally:
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()
        self.assertEqual(result['days'][0]['sleepMinutes'], 90)
        self.assertEqual(result['days'][0]['sleepCoreMinutes'], 90)

    def test_sleep_dst_window_and_conflicting_stages(self):
        import os, time
        previous = os.environ.get('TZ')
        os.environ['TZ'] = 'America/New_York'
        time.tzset()
        try:
            raw = ('Pacefold Health 1\n2020-03-08\n'
                   'sleep|core|2020-03-07T23:00:00-05:00|2020-03-08T03:00:00-04:00\n'
                   'sleep|deep|2020-03-08T01:00:00-05:00|2020-03-08T03:00:00-04:00\n').encode()
            result, skipped = parse_health(raw)
        finally:
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()
        self.assertEqual(result['days'][0]['sleepMinutes'], 180)
        self.assertNotIn('sleepCoreMinutes', result['days'][0])
        self.assertNotIn('sleepDeepMinutes', result['days'][0])
        self.assertGreater(skipped, 0)

    def test_awake_overlap_omits_conflicting_stages_but_not_touching_stages(self):
        import os, time
        previous = os.environ.get('TZ')
        os.environ['TZ'] = 'UTC'
        time.tzset()
        try:
            for stage, field in [('core', 'sleepCoreMinutes'), ('deep', 'sleepDeepMinutes'),
                                 ('rem', 'sleepREMMinutes'), ('unspecified', None)]:
                with self.subTest(stage=stage):
                    result, skipped = parse_health(payload(
                        f'sleep|{stage}|2020-01-01T22:00:00+00:00|2020-01-02T00:00:00+00:00',
                        'sleep|awake|2020-01-01T23:00:00+00:00|2020-01-02T01:00:00+00:00'))
                    self.assertEqual(result['days'][0]['sleepMinutes'], 120)
                    self.assertNotIn('sleepAwakeMinutes', result['days'][0])
                    if field:
                        self.assertNotIn(field, result['days'][0])
                    self.assertEqual(skipped, 2 if field else 1)
            touching, skipped = parse_health(payload(
                'sleep|core|2020-01-01T22:00:00+00:00|2020-01-01T23:00:00+00:00',
                'sleep|awake|2020-01-01T23:00:00+00:00|2020-01-02T00:00:00+00:00'))
            self.assertEqual(touching['days'][0]['sleepCoreMinutes'], 60)
            self.assertEqual(touching['days'][0]['sleepAwakeMinutes'], 60)
            self.assertEqual(skipped, 0)
        finally:
            if previous is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = previous
            time.tzset()

    def test_count_alias_cannot_change_an_unrelated_unit(self):
        result, skipped = parse_health(payload('bmi|20|steps', 'steps|4|steps'))
        self.assertNotIn('bmi', result['days'][0])
        self.assertEqual(result['days'][0]['steps'], 4)
        self.assertEqual(skipped, 1)

    def test_malformed_or_unapproved_data_rejected(self):
        for raw in (b'', b'Pacefold Health 1\nno date\nsteps|1|count\n',
                    payload('unknownMetric|1|count'), payload('steps|NaN|count'),
                    payload('steps|1|count|extra'), payload('sleep|core|invalid|invalid'),
                    payload('steps|1|count') + b'x' * (256 * 1024)):
            with self.subTest(raw=raw[:40]), self.assertRaises(ValueError):
                parse_health(raw)

    def test_catalog_includes_steps_and_required_metadata(self):
        self.assertEqual(METRICS['steps']['picker'], 'Steps')
        self.assertEqual(METRICS['steps']['unit'], 'count')
        self.assertTrue(all({'label', 'unit', 'group', 'kind', 'picker', 'integer',
                             'positive', 'max', 'observed'} <= set(entry)
                            for entry in METRICS.values()))


if __name__ == '__main__':
    unittest.main()
