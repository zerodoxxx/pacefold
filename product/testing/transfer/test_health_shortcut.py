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
    def test_range_request_precedes_health_queries_in_both_shortcuts(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for shortcut, preset in ((SHORTCUT, 'health'), (ACTIVITY, 'activity')):
            with self.subTest(shortcut=shortcut.name):
                workflow = plistlib.loads(shortcut.read_bytes())
                actions = workflow['WFWorkflowActions']
                identifiers = [action['WFWorkflowActionIdentifier'] for action in actions]
                ssh = identifiers.index('is.workflow.actions.runsshscript')
                first_query = identifiers.index('is.workflow.actions.filter.health.quantity')
                self.assertLess(ssh, first_query)
                self.assertEqual(identifiers.count('is.workflow.actions.runsshscript'), 1)
                self.assertIn('is.workflow.actions.repeat.count', identifiers[:ssh])
                text = json.dumps(workflow)
                self.assertIn('Pacefold Health Range 1', text)
                self.assertIn('Pacefold Health 2', text)
                self.assertIn(preset, text)
                by_uuid = {a['WFWorkflowActionParameters']['UUID']: (i, a['WFWorkflowActionParameters'])
                           for i, a in enumerate(actions)}
                repeat_i, repeat = by_uuid[module.ident('transfer-repeat')]
                repeat_end_i, repeat_end = by_uuid[module.ident('transfer-end')]
                valid_i, valid = by_uuid[module.ident('range-valid:if')]
                invalid_i, invalid = by_uuid[module.ident('range-invalid')]
                stop_i, _ = by_uuid[module.ident('range-stop')]
                first_i, first = by_uuid[module.ident('first-transfer:if')]
                second_i, second = by_uuid[module.ident('first-transfer:else')]
                self.assertEqual(repeat['WFRepeatCount'], 2)
                self.assertEqual(repeat['GroupingIdentifier'], repeat_end['GroupingIdentifier'])
                self.assertEqual(first['GroupingIdentifier'], second['GroupingIdentifier'])
                self.assertLess(repeat_i, ssh)
                self.assertLess(ssh, first_i)
                self.assertLess(first_i, valid_i)
                self.assertLess(valid_i, first_query)
                self.assertLess(first_query, invalid_i)
                self.assertLess(invalid_i, stop_i)
                self.assertLess(stop_i, second_i)
                self.assertLess(second_i, repeat_end_i)
                self.assertEqual(invalid['GroupingIdentifier'], valid['GroupingIdentifier'])
                self.assertEqual(identifiers[stop_i], 'is.workflow.actions.exit')
                self.assertEqual(actions[ssh]['WFWorkflowActionParameters']['WFInput']['Value']['VariableName'], 'Pacefold Request')
                validate = by_uuid[module.ident('range-valid')][1]
                self.assertEqual(validate['text']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'],
                                 actions[ssh]['WFWorkflowActionParameters']['UUID'])
                pattern = re.compile(validate['WFMatchTextPattern'].replace(r'\z', r'\Z'))
                self.assertIsNotNone(pattern.fullmatch('2026-12-25|2026-12-24\n'))
                for bad in ('', '2026-12-25', 'error 2026-12-25|2026-12-24',
                            '2026-12-25|2026-12-24\nextra'):
                    self.assertIsNone(pattern.fullmatch(bad))
                date_action = by_uuid[module.ident('range-date')][1]
                date_input = date_action['WFDateActionDate']['Value']
                self.assertEqual(date_input['string'], '\ufffc 00:00:00')
                self.assertEqual(date_input['attachmentsByRange']['{0, 1}']['OutputUUID'], module.ident('range-previous'))
                date_check_i, date_check = by_uuid[module.ident('range-date-check')]
                guard_i, guard = by_uuid[module.ident('range-date-valid:if')]
                bad_i, bad = by_uuid[module.ident('range-date-invalid')]
                bad_stop_i, _ = by_uuid[module.ident('range-date-stop')]
                self.assertEqual(date_check['WFDateFormat'], 'yyyy-MM-dd HH:mm')
                self.assertEqual(date_check['WFDate']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], date_action['UUID'])
                self.assertEqual(guard['WFInput']['Variable']['Value']['OutputUUID'], date_check['UUID'])
                self.assertEqual(guard['WFConditionalActionString']['Value']['string'], '\ufffc 00:00')
                self.assertEqual(guard['WFConditionalActionString']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], module.ident('range-previous'))
                self.assertEqual(guard['GroupingIdentifier'], bad['GroupingIdentifier'])
                self.assertLess(date_check_i, guard_i)
                self.assertLess(guard_i, first_query)
                self.assertLess(first_query, bad_i)
                self.assertLess(bad_i, bad_stop_i)
                self.assertEqual(identifiers[bad_stop_i], 'is.workflow.actions.exit')
                request_payload = by_uuid[module.ident('request-payload')][1]
                self.assertEqual(request_payload['WFVariableName'], 'Pacefold Request')
                self.assertEqual(request_payload['WFInput']['Value']['OutputUUID'], module.ident('combine'))
                self.assertLess(by_uuid[module.ident('lines-if')][0], by_uuid[module.ident('request-payload')][0])
                self.assertEqual(identifiers[by_uuid[module.ident('lines-stop')][0]], 'is.workflow.actions.exit')

    def test_each_picker_uses_the_approved_dynamic_range(self):
        spec = importlib.util.spec_from_file_location('build_health', ROOT / 'apple/Shortcuts/build_health.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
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
                    self.assertEqual(when['Operator'], 1003)
                    self.assertEqual(when['Values']['Date']['Value']['OutputUUID'], module.ident('range-date'))
                    self.assertEqual(when['Values']['AnotherDate']['Value']['Type'], 'CurrentDate')
                    self.assertNotIn('WFContentItemSortProperty', query)
                self.assertEqual(len(pickers), len(set(pickers)))
                self.assertEqual(len(pickers), 31 if shortcut == SHORTCUT else 5)
                selected = actions[0]['WFWorkflowActionParameters']['WFTextActionText']['Value']['string'].split(', ')
                self.assertEqual(sum(picker in selected for picker in pickers), 5)

    def test_dated_values_exclude_the_previous_day(self):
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
                    repeat_i, repeat = by_uuid[module.ident(field + ':repeat')]
                    start_i, start = by_uuid[module.ident(field + ':detail-Start Date')]
                    dated_i, dated = by_uuid[module.ident(field + ':dated:if')]
                    day_i, day = by_uuid[module.ident(field + ':day')]
                    valid_i, valid = by_uuid[module.ident(field + ':day-valid:if')]
                    valid_match_i, valid_match = by_uuid[module.ident(field + ':day-valid')]
                    valid_end_i, valid_end = by_uuid[module.ident(field + ':day-valid:end')]
                    prev_i, prev = by_uuid[module.ident(field + ':today:if')]
                    other_i, other = by_uuid[module.ident(field + ':today:else')]
                    line_i, line = by_uuid[module.ident(field + ':line')]
                    end_i, end = by_uuid[module.ident(field + ':today:end')]
                    self.assertLess(query_i, repeat_i)
                    self.assertLess(repeat_i, start_i)
                    self.assertLess(start_i, dated_i)
                    self.assertLess(dated_i, day_i)
                    self.assertLess(day_i, valid_match_i)
                    self.assertLess(valid_match_i, valid_i)
                    self.assertLess(valid_i, prev_i)
                    self.assertLess(prev_i, other_i)
                    self.assertLess(other_i, line_i)
                    self.assertLess(line_i, end_i)
                    self.assertLess(end_i, valid_end_i)
                    self.assertEqual(valid['GroupingIdentifier'], valid_end['GroupingIdentifier'])
                    self.assertEqual(valid['WFInput']['Variable']['Value']['OutputUUID'], valid_match['UUID'])
                    self.assertEqual(valid_match['text']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], day['UUID'])
                    self.assertEqual(prev['GroupingIdentifier'], other['GroupingIdentifier'])
                    self.assertEqual(prev['GroupingIdentifier'], end['GroupingIdentifier'])
                    self.assertEqual(start['WFInput']['Value']['VariableName'], 'Repeat Item')
                    self.assertEqual(dated['WFInput']['Variable']['Value']['OutputUUID'], start['UUID'])
                    self.assertEqual(day['WFDate']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], start['UUID'])
                    self.assertEqual(prev['WFCondition'], 4)
                    self.assertEqual(prev['WFInput']['Variable']['Value']['OutputUUID'], day['UUID'])
                    self.assertEqual(prev['WFConditionalActionString']['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'],
                                     module.ident('range-previous'))
                    values = line['WFTextActionText']['Value']
                    self.assertEqual(values['string'].count('|'), 3)
                    self.assertIn(day['UUID'], {v['OutputUUID'] for v in values['attachmentsByRange'].values()})
                    if metric['kind'] == 'total':
                        self.assertEqual(query['WFHKSampleFilteringGroupBy'], 'Day')
                        self.assertFalse(query['WFHKSampleFilteringFillMissing'])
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
        self.assertIn('Pacefold Health 2', serial)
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
            else:
                self.assertIsNotNone(pattern.fullmatch('0'))
            if metric['integer']:
                self.assertIsNone(pattern.fullmatch('1.5'))
            if metric['max'] == 100:
                self.assertIsNone(pattern.fullmatch('100.1'))
            self.assertEqual(by_uuid[module.ident(field + ':guard:if')]['WFCondition'], 100)
        sleep = by_uuid[module.ident('sleep:find')]
        when = sleep['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates'][1]
        self.assertEqual(when['Operator'], 1003)
        self.assertEqual(when['Values']['Date']['Value']['OutputUUID'], module.ident('range-date'))
        for label in ('core', 'deep', 'rem', 'awake', 'unspecified'):
            line = by_uuid[module.ident('sleep:' + label + ':line')]['WFTextActionText']['Value']
            self.assertTrue(line['string'].startswith('sleep|' + label + '|'))
            self.assertEqual({v['OutputUUID'] for v in line['attachmentsByRange'].values()},
                             {module.ident('sleep:start-iso'), module.ident('sleep:end-iso')})
        self.assertEqual(by_uuid[module.ident('lines-if')]['WFCondition'], 2)
        self.assertEqual(by_uuid[module.ident('lines-if')]['WFNumberValue'], '1')


if __name__ == '__main__':
    unittest.main()
