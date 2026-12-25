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
    def test_exercise_and_sleep_queries_follow_selected_recent_sample_checks(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        catalog = json.loads((ROOT / 'product/live/transfer/metrics.json').read_text())
        for shortcut in (SHORTCUT, ACTIVITY):
            with self.subTest(shortcut=shortcut.name):
                actions = plistlib.loads(shortcut.read_bytes())['WFWorkflowActions']
                by_uuid = {a['WFWorkflowActionParameters']['UUID']: (i, a['WFWorkflowActionParameters'])
                           for i, a in enumerate(actions)}
                fields = [field for field, metric in catalog.items()
                          if metric.get('picker') and metric['kind'] in ('total', 'median')
                          and (shortcut == SHORTCUT or metric.get('observed'))] + ['sleep']
                for field in fields:
                    recent_index, recent = by_uuid[module.ident(field + ':recent:find')]
                    selection_index, selection = by_uuid[module.ident(field + ':selected:if')]
                    present_index, present = by_uuid[module.ident(field + ':recent:if')]
                    start_index, start = by_uuid[module.ident(field + ':recent-start')]
                    checked_index, checked = by_uuid[module.ident(field + ':recent-date:if')]
                    daily_index, daily = by_uuid[module.ident(field + ':find')]
                    checked_end_index, checked_end = by_uuid[module.ident(field + ':recent-date:end')]
                    present_end_index, present_end = by_uuid[module.ident(field + ':recent:end')]
                    end_index, end = by_uuid[module.ident(field + ':selected:end')]
                    self.assertLess(selection_index, recent_index)
                    self.assertLess(recent_index, present_index)
                    self.assertLess(present_index, start_index)
                    self.assertLess(start_index, checked_index)
                    self.assertLess(checked_index, daily_index)
                    self.assertLess(daily_index, checked_end_index)
                    self.assertLess(checked_end_index, present_end_index)
                    self.assertLess(present_end_index, end_index)
                    self.assertLess(daily_index, end_index)
                    self.assertEqual(selection['GroupingIdentifier'], end['GroupingIdentifier'])
                    self.assertEqual(present['GroupingIdentifier'], present_end['GroupingIdentifier'])
                    self.assertEqual(checked['GroupingIdentifier'], checked_end['GroupingIdentifier'])
                    self.assertEqual(present['WFInput']['Variable']['Value']['OutputUUID'], recent['UUID'])
                    self.assertEqual(start['WFContentItemPropertyName'], 'Start Date')
                    self.assertEqual(start['WFInput']['Value']['OutputUUID'], recent['UUID'])
                    date_filter = recent['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates'][1]
                    self.assertEqual((date_filter['Operator'], date_filter['Values']['Number'], date_filter['Values']['Unit']),
                                     (1001, '365', 16))
                    self.assertEqual(recent['WFContentItemSortProperty'], 'Start Date')
                    self.assertEqual(recent['WFContentItemSortOrder'], 'Latest First')
                    self.assertTrue(recent['WFContentItemLimitEnabled'])
                    self.assertEqual(recent['WFContentItemLimitNumber'], 1)
                    self.assertNotIn('WFHKSampleFilteringGroupBy', recent)
                    if field != 'sleep':
                        self.assertEqual(checked['WFCondition'], 4)
                        formatted = by_uuid[module.ident(field + ':recent-date')][1]
                        self.assertEqual(formatted['WFDate']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], start['UUID'])
                        self.assertEqual(checked['WFInput']['Variable']['Value']['OutputUUID'], formatted['UUID'])
                        self.assertEqual(checked['WFConditionalActionString']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'],
                                         by_uuid[module.ident('header')][1]['WFTextActionText']['Value']['attachmentsByRange']['{18, 1}']['OutputUUID'])
                        if catalog[field]['kind'] == 'total':
                            self.assertEqual(daily['WFHKSampleFilteringGroupBy'], 'Day')
                            self.assertFalse(daily['WFHKSampleFilteringFillMissing'])
                        if field == 'exerciseMinutes':
                            pattern = by_uuid[module.ident(field + ':numeric')][1]['WFMatchTextPattern']
                            self.assertIsNotNone(re.fullmatch(pattern, '0'))
                    else:
                        self.assertEqual(checked['WFCondition'], 1001)
                        self.assertEqual(checked['WFDuration']['Value'], {'Magnitude': 2, 'Unit': 'days'})
                        self.assertEqual(checked['WFInput']['Variable']['Value']['OutputUUID'], start['UUID'])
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
            self.assertEqual(source['OutputUUID'], module.ident(field + ':find'))
            self.assertEqual(by_uuid[module.ident(field + ':detail-Value')]['WFInput']['Value']['VariableName'], 'Repeat Item')
            self.assertEqual(by_uuid[module.ident(field + ':detail-Unit')]['WFInput']['Value']['VariableName'], 'Repeat Item')
            self.assertEqual(by_uuid[module.ident(field + ':value:if')]['WFCondition'], 100)
            pattern = re.compile(by_uuid[module.ident(field + ':numeric')]['WFMatchTextPattern'])
            self.assertIsNone(pattern.fullmatch(''))
            self.assertIsNone(pattern.fullmatch('-1'))
            self.assertTrue(pattern.fullmatch('1'))
            if metric['positive']:
                self.assertIsNone(pattern.fullmatch('0'))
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
