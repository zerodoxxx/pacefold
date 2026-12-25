"""Check the generic Health Shortcut without reading anyone's Health data."""
import json
from pathlib import Path
import plistlib
import re
import importlib.util
import unittest

ROOT = Path(__file__).resolve().parents[3]
SHORTCUT = ROOT / 'apple/Shortcuts/Sync Pacefold Health.shortcut'
ACTIVITY = ROOT / 'apple/Shortcuts/Sync Pacefold Activity.shortcut'


class HealthShortcutTests(unittest.TestCase):
    def test_one_short_health_query_per_picker(self):
        for shortcut in (SHORTCUT, ACTIVITY):
            with self.subTest(shortcut=shortcut.name):
                actions = plistlib.loads(shortcut.read_bytes())['WFWorkflowActions']
                queries = [a['WFWorkflowActionParameters'] for a in actions
                           if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.filter.health.quantity']
                pickers = []
                for query in queries:
                    predicates = query['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates']
                    pickers.append(next(p['Values']['Enumeration']['Value'] for p in predicates if p['Property'] == 'Type'))
                    when = next(p for p in predicates if p['Property'] == 'Start Date')
                    self.assertEqual((when['Operator'], when['Values']['Number'], when['Values']['Unit']), (1001, '2', 16))
                    self.assertNotIn('WFContentItemSortProperty', query)
                self.assertEqual(len(pickers), len(set(pickers)))
                self.assertEqual(len(pickers), 31 if shortcut == SHORTCUT else 5)
                selected = actions[0]['WFWorkflowActionParameters']['WFTextActionText']['Value']['string'].split(', ')
                self.assertEqual(sum(picker in selected for picker in pickers), 5)

    def test_daily_values_are_taken_only_from_samples_dated_today(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        for shortcut in (SHORTCUT, ACTIVITY):
            with self.subTest(shortcut=shortcut.name):
                actions = plistlib.loads(shortcut.read_bytes())['WFWorkflowActions']
                by_uuid = {a['WFWorkflowActionParameters']['UUID']: (i, a['WFWorkflowActionParameters'])
                           for i, a in enumerate(actions)}
                for field, metric in catalog.items():
                    if not metric.get('picker') or metric['kind'] not in ('total', 'median'):
                        continue
                    if shortcut == ACTIVITY and not metric.get('observed'):
                        continue
                    query_i, query = by_uuid[module.ident(field + ':find')]
                    start_i, start = by_uuid[module.ident(field + ':detail-Start Date')]
                    present_i, present = by_uuid[module.ident(field + ':dated:if')]
                    day_i, day = by_uuid[module.ident(field + ':day')]
                    today_i, today = by_uuid[module.ident(field + ':today:if')]
                    today_end_i, today_end = by_uuid[module.ident(field + ':today:end')]
                    present_end_i, present_end = by_uuid[module.ident(field + ':dated:end')]
                    self.assertLess(query_i, start_i)
                    self.assertLess(start_i, present_i)
                    self.assertLess(present_i, day_i)
                    self.assertLess(day_i, today_i)
                    self.assertLess(today_i, today_end_i)
                    self.assertLess(today_end_i, present_end_i)
                    self.assertEqual(present['GroupingIdentifier'], present_end['GroupingIdentifier'])
                    self.assertEqual(today['GroupingIdentifier'], today_end['GroupingIdentifier'])
                    self.assertEqual(start['WFInput']['Value']['VariableName'], 'Repeat Item')
                    self.assertEqual(present['WFCondition'], 100)
                    self.assertEqual(present['WFInput']['Variable']['Value']['OutputUUID'], start['UUID'])
                    self.assertEqual(today['WFCondition'], 4)
                    self.assertEqual(day['WFDate']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], start['UUID'])
                    self.assertEqual(today['WFInput']['Variable']['Value']['OutputUUID'], day['UUID'])
                    self.assertEqual(today['WFConditionalActionString']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'],
                                     by_uuid[module.ident('header')][1]['WFTextActionText']['Value']['attachmentsByRange']['{18, 1}']['OutputUUID'])
                    if metric['kind'] == 'total':
                        self.assertEqual(query['WFHKSampleFilteringGroupBy'], 'Day')
                        self.assertFalse(query['WFHKSampleFilteringFillMissing'])
                        item_i, item = by_uuid[module.ident(field + ':today-item')]
                        repeat_i, repeat = by_uuid[module.ident(field + ':filter:repeat')]
                        source_present_i, source_present = by_uuid[module.ident(field + ':source-present:if')]
                        self.assertLess(query_i, source_present_i)
                        self.assertLess(source_present_i, repeat_i)
                        self.assertEqual(source_present['WFInput']['Variable']['Value']['OutputUUID'], query['UUID'])
                        self.assertLess(repeat_i, start_i)
                        self.assertEqual(repeat['WFInput']['Value']['OutputUUID'], query['UUID'])
                        self.assertLess(today_i, item_i)
                        self.assertLess(item_i, today_end_i)
                        self.assertEqual(item['WFVariable']['Value']['VariableName'], 'Repeat Item')
                        self.assertEqual(actions[by_uuid[module.ident(field + ':today:nothing')][0]]['WFWorkflowActionIdentifier'],
                                         'is.workflow.actions.nothing')
                        self.assertEqual(actions[by_uuid[module.ident(field + ':dated:nothing')][0]]['WFWorkflowActionIdentifier'],
                                         'is.workflow.actions.nothing')
                        filtered_i, filtered = by_uuid[module.ident(field + ':filter:repeat-end')]
                        count_i, count = by_uuid[module.ident(field + ':count')]
                        filtered_present_i, filtered_present = by_uuid[module.ident(field + ':filtered-present:if')]
                        self.assertLess(present_end_i, filtered_i)
                        self.assertLess(filtered_i, filtered_present_i)
                        self.assertLess(filtered_present_i, count_i)
                        self.assertEqual(filtered_present['WFInput']['Variable']['Value']['OutputUUID'], filtered['UUID'])
                        self.assertEqual(count['WFInput']['Value']['OutputUUID'], filtered['UUID'])
                        self.assertEqual(by_uuid[module.ident(field + ':guard:if')][1]['WFConditionalActionString'], '1')
                        output_i, output = by_uuid[module.ident(field + ':repeat')]
                        self.assertGreater(output_i, count_i)
                        self.assertEqual(output['WFInput']['Value']['OutputUUID'], filtered['UUID'])
                    else:
                        value_i, _ = by_uuid[module.ident(field + ':detail-Value')]
                        self.assertLess(today_i, value_i)
                        self.assertLess(value_i, today_end_i)
                self.assertEqual(by_uuid[module.ident('lines-if')][1]['WFNumberValue'], '1')

    def test_activity_selection_can_skip_an_unavailable_measurement(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        actions = plistlib.loads(ACTIVITY.read_bytes())['WFWorkflowActions']
        self.assertEqual(actions[0]['WFWorkflowActionParameters']['WFTextActionText']['Value']['string'],
                         'Steps, Active Calories, Walking + Running Distance, Exercise Minutes, Sleep')
        by_uuid = {a['WFWorkflowActionParameters']['UUID']: a['WFWorkflowActionParameters'] for a in actions}
        for field, picker in (('exerciseMinutes', 'Exercise Minutes'), ('sleep', 'Sleep')):
            match = by_uuid[module.ident(field + ':selected-match')]
            pattern = re.compile(match['WFMatchTextPattern'], re.IGNORECASE)
            self.assertIsNotNone(pattern.search('steps, ' + picker.lower() + '\nActive Calories'))
            self.assertIsNone(pattern.search('Steps, Active Calories'))
            self.assertEqual(match['text']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'],
                             actions[0]['WFWorkflowActionParameters']['UUID'])

    def test_generic_health_transfer_has_guarded_data_flow(self):
        workflow = plistlib.loads(SHORTCUT.read_bytes())
        actions = workflow['WFWorkflowActions']
        ids = [a['WFWorkflowActionIdentifier'] for a in actions]
        self.assertIn('is.workflow.actions.filter.health.quantity', ids)
        self.assertEqual(ids.count('is.workflow.actions.runsshscript'), 1)
        self.assertNotIn('is.workflow.actions.ask', ids)
        self.assertNotIn('is.workflow.actions.share', ids)
        uuids = [a['WFWorkflowActionParameters']['UUID'] for a in actions]
        self.assertEqual(len(uuids), len(set(uuids)))
        serial = json.dumps(workflow, ensure_ascii=True)
        self.assertTrue(set(re.findall(r'"OutputUUID": "([^"]+)"', serial)) <= set(uuids))
        self.assertNotRegex(serial, r'PRIVATE KEY|ssh-ed25519 |\b(?:\d{1,3}\.){3}\d{1,3}\b')
        self.assertIn('Pacefold Health 1', serial)
        for question in workflow['WFWorkflowImportQuestions']:
            self.assertEqual(actions[question['ActionIndex']]['WFWorkflowActionIdentifier'],
                             'is.workflow.actions.runsshscript')
        self.assertEqual({q['ParameterKey'] for q in workflow['WFWorkflowImportQuestions']},
                         {'WFSSHHost', 'WFSSHUser'})

    def test_each_metric_has_its_own_health_query_and_guarded_emission(self):
        workflow = plistlib.loads(SHORTCUT.read_bytes())
        actions = workflow['WFWorkflowActions']
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        for field, metric in catalog.items():
            if not metric.get('picker') or metric['kind'] not in ('total', 'median'):
                continue
            lines = [a for a in actions if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.gettext'
                     and a['WFWorkflowActionParameters'].get('WFTextActionText', {}).get('Value', {}).get('string', '').startswith(field + '|')]
            self.assertEqual(len(lines), 1, field)
            find = next(a for a in actions if a['WFWorkflowActionParameters']['UUID'] == module.ident(field + ':find')
                        and a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.filter.health.quantity'
                        and any(p.get('Values', {}).get('Enumeration', {}).get('Value') == metric['picker']
                                for p in a['WFWorkflowActionParameters']['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates']))
            if metric['kind'] == 'total':
                self.assertEqual(find['WFWorkflowActionParameters']['WFHKSampleFilteringGroupBy'], 'Day')
        serial = json.dumps(workflow)
        self.assertIn('sleep|core|', serial)
        self.assertIn('sleep|deep|', serial)
        self.assertIn('sleep|rem|', serial)
        self.assertIn('sleep|awake|', serial)
        self.assertNotIn('Source', serial)
        self.assertNotIn('Route', serial)

    def test_only_selected_complete_picker_names_reach_health_queries(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        actions = plistlib.loads(SHORTCUT.read_bytes())['WFWorkflowActions']
        selection = actions[0]['WFWorkflowActionParameters']
        default = selection['WFTextActionText']
        if isinstance(default, dict):
            default = default['Value']['string']
        self.assertEqual(default, 'Steps, Resting Heart Rate, Heart Rate Variability, Active Calories, Walking + Running Distance')
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        fields = {field: metric['picker'] for field, metric in catalog.items()
                  if metric.get('picker') and metric['kind'] in ('total', 'median')}
        fields['sleep'] = 'Sleep'
        for field, picker in fields.items():
            indices = {a['WFWorkflowActionParameters']['UUID']: i for i, a in enumerate(actions)}
            match = actions[indices[module.ident(field + ':selected-match')]]['WFWorkflowActionParameters']
            begin = actions[indices[module.ident(field + ':selected:if')]]['WFWorkflowActionParameters']
            find_index = indices[module.ident(field + ':find')]
            end_index = indices[module.ident(field + ':selected:end')]
            self.assertLess(indices[module.ident(field + ':selected:if')], find_index)
            self.assertLess(find_index, end_index)
            self.assertEqual(begin['GroupingIdentifier'], actions[end_index]['WFWorkflowActionParameters']['GroupingIdentifier'])
            self.assertEqual(begin['WFCondition'], 100)
            self.assertEqual(begin['WFInput']['Variable']['Value']['OutputUUID'], match['UUID'])
            self.assertEqual(match['text']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], selection['UUID'])
            pattern = re.compile(match['WFMatchTextPattern'], re.IGNORECASE)
            self.assertIsNotNone(pattern.search(' other, ' + picker.lower() + ' \nWeight'))
            self.assertIsNone(pattern.search(''))
            self.assertIsNone(pattern.search('unknown'))
            self.assertIsNone(pattern.search('prefix ' + picker + ' suffix'))
        self.assertIsNone(re.search(actions[indices[module.ident('heartRateBpm:selected-match')]]['WFWorkflowActionParameters']['WFMatchTextPattern'], 'Resting Heart Rate', re.IGNORECASE))
        self.assertIsNone(re.search(actions[indices[module.ident('walkingRunningKm:selected-match')]]['WFWorkflowActionParameters']['WFMatchTextPattern'], 'Walking x Running Distance', re.IGNORECASE))

    def test_generation_is_reproducible(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(plistlib.dumps(module.build(), fmt=plistlib.FMT_BINARY, sort_keys=True), SHORTCUT.read_bytes())

    def test_activity_uses_only_observed_health_pickers_and_sleep(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        workflow = plistlib.loads(ACTIVITY.read_bytes())
        self.assertEqual(plistlib.dumps(module.build('activity'), fmt=plistlib.FMT_BINARY, sort_keys=True), ACTIVITY.read_bytes())
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        expected = {metric['picker'] for metric in catalog.values()
                    if metric.get('picker') and metric.get('observed') and metric['kind'] in ('total', 'median')}
        found = set()
        for action in workflow['WFWorkflowActions']:
            if action['WFWorkflowActionIdentifier'] != 'is.workflow.actions.filter.health.quantity':
                continue
            predicates = action['WFWorkflowActionParameters']['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates']
            found.update(row['Values']['Enumeration']['Value'] for row in predicates
                         if row.get('Property') == 'Type')
        self.assertEqual(found, expected | {'Sleep'})

    def test_guards_and_sleep_wire_are_scoped_to_expected_samples(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        actions = plistlib.loads(SHORTCUT.read_bytes())['WFWorkflowActions']
        by_uuid = {a['WFWorkflowActionParameters']['UUID']: a['WFWorkflowActionParameters'] for a in actions}
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        for field, metric in catalog.items():
            if not metric.get('picker') or metric['kind'] not in ('total', 'median'):
                continue
            query = by_uuid[module.ident(field + ':find')]
            self.assertNotIn('WFContentItemInputParameter', query)
            source = by_uuid[module.ident(field + ':repeat')]['WFInput']['Value']
            self.assertEqual(source['OutputUUID'], module.ident(field + (':filter:repeat-end' if metric['kind'] == 'total' else ':find')))
            self.assertEqual(by_uuid[module.ident(field + ':detail-Value')]['WFInput']['Value']['VariableName'], 'Repeat Item')
            self.assertEqual(by_uuid[module.ident(field + ':detail-Unit')]['WFInput']['Value']['VariableName'], 'Repeat Item')
            self.assertEqual(by_uuid[module.ident(field + ':value:if')]['WFCondition'], 100)
            pattern = re.compile(by_uuid[module.ident(field + ':numeric')]['WFMatchTextPattern'])
            self.assertIsNone(pattern.fullmatch(''))
            self.assertIsNone(pattern.fullmatch('-1'))
            self.assertTrue(pattern.fullmatch('1'))
            if metric['positive']:
                self.assertIsNone(pattern.fullmatch('0'))
            else:
                self.assertIsNotNone(pattern.fullmatch('0'))
            if metric['integer']:
                self.assertIsNone(pattern.fullmatch('1.5'))
            if metric['max'] == 100:
                self.assertIsNone(pattern.fullmatch('100.1'))
            if metric['kind'] == 'total':
                self.assertEqual(by_uuid[module.ident(field + ':guard:if')]['WFConditionalActionString'], '1')
        sleep = by_uuid[module.ident('sleep:find')]
        when = sleep['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates'][1]
        self.assertEqual((when['Operator'], when['Values']['Number'], when['Values']['Unit']), (1001, '2', 16))
        for label in ('core', 'deep', 'rem', 'awake', 'unspecified'):
            line = by_uuid[module.ident('sleep:' + label + ':line')]['WFTextActionText']['Value']
            self.assertTrue(line['string'].startswith('sleep|' + label + '|'))
            self.assertEqual({v['OutputUUID'] for v in line['attachmentsByRange'].values()},
                             {module.ident('sleep:start-iso'), module.ident('sleep:end-iso')})
        self.assertEqual(by_uuid[module.ident('lines-if')]['WFCondition'], 2)
        self.assertEqual(by_uuid[module.ident('lines-if')]['WFNumberValue'], '1')


if __name__ == '__main__':
    unittest.main()
