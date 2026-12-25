"""Fictional export checks for source-separated daily measurement medians."""

import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from xml.sax.saxutils import quoteattr

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from apple import read_apple


def record(kind, source='Watch', value='50', unit='count/min',
           start='2024-01-02 00:15:00 +0530', end=None):
    attrs = {'type': 'HKQuantityTypeIdentifier' + kind, 'sourceName': source,
             'value': value, 'unit': unit, 'startDate': start,
             'endDate': start if end is None else end}
    return '<Record ' + ' '.join(f'{key}={quoteattr(val)}' for key, val in attrs.items()) + '/>'


class VitalsTests(unittest.TestCase):
    def test_baseline_date_requires_complete_export_and_usable_history(self):
        # A bad export marker must never advance a later incremental sync.
        good = '<ExportDate value="2024-01-03 12:00:00 +0530"/>'
        future = (date.today() + timedelta(days=1)).isoformat()
        cases = [
            (good + record('RestingHeartRate'), ['2024-01-03']),
            (record('RestingHeartRate'), []),
            ('<ExportDate value="invalid"/>' + record('RestingHeartRate'), []),
            ('<ExportDate value="0001-01-01 00:00:00 +0000"/>' + record('RestingHeartRate'), []),
            (good + good + record('RestingHeartRate'), []),
            (f'<ExportDate value="{future} 12:00:00 +0530"/>' + record('RestingHeartRate'), []),
            (good + record('Unsupported'), []),
            (good + record('RestingHeartRate', value='0'), []),
            ('<Container>' + good + '</Container>' + record('RestingHeartRate'), []),
        ]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fiction.xml'
            for body, expected in cases:
                with self.subTest(body=body):
                    original = ('<HealthData>' + body + '</HealthData>').encode()
                    path.write_bytes(original)
                    baseline = []
                    result = read_apple(path, export_date_out=baseline)
                    self.assertEqual(baseline, expected)
                    self.assertNotIn('exportDate', result)
                    self.assertEqual(path.read_bytes(), original)

            path.write_text('<HealthData>' + good + record('RestingHeartRate'), encoding='utf-8')
            baseline = []
            with self.assertRaises(ValueError):
                read_apple(path, export_date_out=baseline)
            self.assertEqual(baseline, [])

    def parse(self, records):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fiction.xml'
            path.write_text('<HealthData>' + ''.join(records) + '</HealthData>', encoding='utf-8')
            return read_apple(path)

    def test_duplicate_samples_do_not_distort_median_or_mix_sources(self):
        first = record('RestingHeartRate')
        data = self.parse([first, first,
                           record('RestingHeartRate', value='70', start='2024-01-02 01:15:00 +0530'),
                           record('RestingHeartRate', source='Phone', value='90')])
        self.assertEqual(data['vitals'], [
            {'date': '2024-01-02', 'metric': 'restingHR', 'source': 'Phone', 'value': 90, 'unit': 'count/min'},
            {'date': '2024-01-02', 'metric': 'restingHR', 'source': 'Watch', 'value': 60, 'unit': 'count/min'},
        ])
        self.assertEqual(data['records'], 4)
        self.assertEqual(data['sleep'], [])
        self.assertEqual(data['steps'], [])
        self.assertEqual(data['mass'], [])

    def test_supported_metrics_and_units_keep_local_day(self):
        data = self.parse([record('HeartRateVariabilitySDNN', value='25', unit='ms'),
                           record('RespiratoryRate', value='14'),
                           record('VO2Max', value='40', unit='mL/min·kg')])
        self.assertEqual(data['vitals'], [
            {'date': '2024-01-02', 'metric': 'hrvSDNN', 'source': 'Watch', 'value': 25, 'unit': 'ms'},
            {'date': '2024-01-02', 'metric': 'respiratoryRate', 'source': 'Watch', 'value': 14, 'unit': 'count/min'},
            {'date': '2024-01-02', 'metric': 'vo2max', 'source': 'Watch', 'value': 40, 'unit': 'mL/kg/min'},
        ])

    def test_distinct_observations_with_equal_values_are_retained(self):
        first = record('RestingHeartRate', start='2024-01-02 10:00:00 +0000')
        same_instant = record('RestingHeartRate', start='2024-01-02 15:30:00 +0530')
        another = record('RestingHeartRate', start='2024-01-02 11:00:00 +0000')
        highest = record('RestingHeartRate', value='70', start='2024-01-02 12:00:00 +0000')
        self.assertEqual(self.parse([first, same_instant, another, highest])['vitals'][0]['value'], 50)

    def test_vo2_equivalent_units_share_a_daily_median(self):
        units = ['mL/min·kg', 'ml/min·kg', 'mL/kg/min', 'mL/(kg*min)']
        records = [record('VO2Max', unit=unit, value=str(40 + i),
                          start=f'2024-01-02 0{i}:00:00 +0000') for i, unit in enumerate(units)]
        self.assertEqual(self.parse(records)['vitals'], [
            {'date': '2024-01-02', 'metric': 'vo2max', 'source': 'Watch', 'value': 41.5, 'unit': 'mL/kg/min'},
        ])

    def test_invalid_values_units_sources_and_intervals_are_omitted(self):
        data = self.parse([record('RestingHeartRate', value='nan'),
                           record('RestingHeartRate', value='0'),
                           record('RestingHeartRate', value='-2'),
                           record('RestingHeartRate', source='  '),
                           record('RestingHeartRate', unit='unknown'),
                           record('RestingHeartRate', start='invalid'),
                           record('RestingHeartRate', end='2024-01-01 22:00:00 +0530'),
                           record('VO2Max', unit='L/min')])
        self.assertEqual(data['vitals'], [])
        self.assertEqual(data['records'], 8)


if __name__ == '__main__':
    unittest.main()
