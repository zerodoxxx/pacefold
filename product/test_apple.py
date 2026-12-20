import tempfile
import unittest
from pathlib import Path

from apple import read_apple


class AppleReaderTests(unittest.TestCase):
    def read(self, xml):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'export.xml'
            path.write_text(xml, encoding='utf-8')
            return read_apple(path)

    def test_sleep_union_steps_sources_and_mass(self):
        def record(kind, source, start, end, value, unit=''):
            return (f'<Record type="HK{kind}" sourceName="{source}" startDate="2024-01-01 {start}:00 +0000" '
                    f'endDate="2024-01-01 {end}:00 +0000" value="{value}" unit="{unit}"/>')
        sleep = 'CategoryTypeIdentifierSleepAnalysis'
        step = 'QuantityTypeIdentifierStepCount'
        mass = 'QuantityTypeIdentifierBodyMass'
        data = self.read('<HealthData>' +
            record(sleep, 'watch', '17:30', '19:00', 'HKCategoryValueSleepAnalysisAsleepCore') +
            record(sleep, 'watch', '18:30', '20:00', 'HKCategoryValueSleepAnalysisAsleepREM') +
            record(step, 'watch', '08:00', '09:00', '10', 'count') * 2 +
            record(step, 'phone', '08:00', '09:00', '12', 'count') +
            record(step, 'phone', '08:30', '09:30', '8', 'count') +
            record(mass, 'scale', '10:00', '10:01', '70', 'kg') +
            '<Workout>' + record(step, 'nested', '08:00', '09:00', '500', 'count') + '</Workout>' +
            '</HealthData>')
        self.assertEqual(data['records'], 7)
        self.assertEqual(data['sleep'], [{'date':'2024-01-01','minutes':30}, {'date':'2024-01-02','minutes':120}])
        self.assertEqual(data['steps'], [{'source':'watch','date':'2024-01-01','count':10}])
        self.assertEqual(data['mass'], [{'date':'2024-01-01','value':70,'unit':'kg'}])
        self.assertGreaterEqual(sum(data['issues'].values()), 2)
        self.assertNotIn('nested', [source['name'] for source in data['sources']])

    def test_step_overlap_across_midnight_omits_both_start_days(self):
        data = self.read("""<HealthData>
          <Record type="HKQuantityTypeIdentifierStepCount" sourceName="watch" startDate="2024-01-01 23:58:00 +0000" endDate="2024-01-02 00:04:00 +0000" value="10" unit="count"/>
          <Record type="HKQuantityTypeIdentifierStepCount" sourceName="watch" startDate="2024-01-02 00:01:00 +0000" endDate="2024-01-02 00:08:00 +0000" value="12" unit="count"/>
          <Record type="HKQuantityTypeIdentifierStepCount" sourceName="phone" startDate="2024-01-02 00:01:00 +0000" endDate="2024-01-02 00:08:00 +0000" value="15" unit="count"/>
          <Record type="HKQuantityTypeIdentifierStepCount" sourceName="watch" startDate="2024-01-03 00:01:00 +0000" endDate="2024-01-03 00:08:00 +0000" value="20" unit="count"/>
        </HealthData>""")
        self.assertEqual(data['steps'], [
            {'source': 'phone', 'date': '2024-01-02', 'count': 15},
            {'source': 'watch', 'date': '2024-01-03', 'count': 20},
        ])
        self.assertEqual(data['issues']['Step source-days omitted for overlapping records'], 2)

    def test_mass_history_orders_same_day_by_observation_time(self):
        data = self.read("""<HealthData>
          <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="scale" startDate="2024-01-01 20:00:00 +0000" value="69" unit="kg"/>
          <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="scale" startDate="2024-01-01 08:00:00 +0000" value="70" unit="kg"/>
        </HealthData>""")
        self.assertEqual([entry['value'] for entry in data['mass']], [70, 69])

    def test_empty_invalid_and_entity_rejection(self):
        empty = self.read('<!DOCTYPE HealthData [<!ELEMENT HealthData ANY>]><HealthData/>')
        self.assertEqual(empty['records'], 0)
        self.assertEqual(empty['sleep'], [])
        for xml in ('<Other/>', '<HealthData>', '<!DOCTYPE HealthData [<!ENTITY x "test">]><HealthData>&x;</HealthData>',
                    '<!DOCTYPE HealthData [<!ENTITY x SYSTEM "file:///etc/passwd">]><HealthData>&x;</HealthData>'):
            with self.subTest(xml=xml), self.assertRaises(ValueError):
                self.read(xml)
        data = self.read('<HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="watch" startDate="invalid" endDate="invalid" value="NaN" unit="count"/></HealthData>')
        self.assertEqual(data['steps'], [])
        self.assertGreaterEqual(sum(data['issues'].values()), 1)


if __name__ == '__main__':
    unittest.main()
