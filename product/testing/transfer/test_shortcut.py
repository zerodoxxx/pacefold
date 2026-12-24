"""Checks for the installable, credential-free phone sync template."""
import json
from pathlib import Path
import plistlib
import re
import unittest


SHORTCUT = Path(__file__).resolve().parents[3] / 'apple/Shortcuts/Sync Pacefold.shortcut'


class ShortcutTemplateTests(unittest.TestCase):
    def setUp(self):
        self.workflow = plistlib.loads(SHORTCUT.read_bytes())
        self.actions = self.workflow['WFWorkflowActions']

    def test_health_data_is_gated_and_sent_only_to_ssh(self):
        ids = [action['WFWorkflowActionIdentifier'] for action in self.actions]
        self.assertEqual(ids.count('is.workflow.actions.filter.health.quantity'), 1)
        self.assertEqual(ids.count('is.workflow.actions.runsshscript'), 1)
        self.assertNotIn('is.workflow.actions.ask', ids)
        self.assertNotIn('is.workflow.actions.share', ids)
        self.assertNotIn('is.workflow.actions.downloadurl', ids)
        find = self.actions[ids.index('is.workflow.actions.filter.health.quantity')]['WFWorkflowActionParameters']
        self.assertEqual(find['WFHKSampleFilteringGroupBy'], 'Day')
        self.assertFalse(find['WFHKSampleFilteringFillMissing'])
        predicates = find['WFContentItemFilter']['Value']['WFActionParameterFilterTemplates']
        self.assertTrue(any(p['Property'] == 'Type' and p['Values']['Enumeration']['Value'] == 'Steps' for p in predicates))
        self.assertTrue(any(p['Property'] == 'Start Date' and p['Operator'] == 1002 for p in predicates))
        ssh = self.actions[ids.index('is.workflow.actions.runsshscript')]['WFWorkflowActionParameters']
        self.assertEqual(ssh['WFSSHAuthenticationType'], 'SSH Key')
        self.assertEqual(str(ssh['WFSSHPort']), '8744')
        self.assertEqual(ssh['WFSSHScript'], 'echo Pacefold')
        self.assertEqual(ssh['WFInput']['Value']['Type'], 'ActionOutput')
        self.assertNotIn('WFSSHPassword', ssh)
        self.assertNotIn('WFSSHKey', ssh)
        self.assertIn('is.workflow.actions.conditional', ids)
        self.assertIn('is.workflow.actions.text.match', ids)
        self.assertIn('is.workflow.actions.format.date', ids)

    def test_payload_and_wiring(self):
        serial = json.dumps(self.workflow, ensure_ascii=True)
        self.assertNotRegex(serial, r'(?:ssh-ed25519 |PRIVATE KEY|\b(?:\d{1,3}\.){3}\d{1,3}\b)')
        actions = [a['WFWorkflowActionParameters'] for a in self.actions]
        uuids = {a['UUID'] for a in actions if 'UUID' in a}
        self.assertEqual(len(uuids), len(actions))
        self.assertTrue(set(re.findall(r'"OutputUUID": "([^"]+)"', serial)) <= uuids)
        self.assertIn('\\"version\\":1', serial)
        self.assertIn('\\"steps\\":', serial)
        self.assertIn('\\"events\\":[]', serial)

    def test_one_daily_result_guard_uses_real_shortcuts_fields(self):
        """The single-result guard must use the serialized fields Shortcuts expects."""
        by_id = {}
        for action in self.actions:
            by_id.setdefault(action['WFWorkflowActionIdentifier'], []).append(action['WFWorkflowActionParameters'])
        health = by_id['is.workflow.actions.filter.health.quantity'][0]
        count = by_id['is.workflow.actions.count'][0]
        self.assertEqual(count['Input'], count['WFInput'])
        self.assertEqual(count['Input']['Value']['OutputUUID'], health['UUID'])
        text = next(a for a in by_id['is.workflow.actions.gettext']
                    if a['WFTextActionText']['Value']['string'] == '\ufffc')
        attachment = text['WFTextActionText']['Value']['attachmentsByRange']['{0, 1}']
        self.assertEqual(attachment['OutputUUID'], count['UUID'])
        condition = next(a for a in by_id['is.workflow.actions.conditional']
                         if a.get('WFControlFlowMode') == 0 and a.get('WFCondition') == 4)
        self.assertEqual(condition['WFConditionalActionString'], '1')
        self.assertNotIn('WFNumberValue', condition)
        self.assertEqual(condition['WFInput']['Variable']['Value']['OutputUUID'], text['UUID'])
        date = by_id['is.workflow.actions.format.date'][0]
        diagnostic = by_id['is.workflow.actions.showresult'][-1]['Text']['Value']
        self.assertIn('Health', diagnostic['string'])
        self.assertEqual(diagnostic['attachmentsByRange']['{0, 1}']['OutputUUID'], count['UUID'])
        questions = self.workflow['WFWorkflowImportQuestions']
        for question in questions:
            self.assertEqual(self.actions[question['ActionIndex']]['WFWorkflowActionIdentifier'],
                             'is.workflow.actions.runsshscript')

    def test_date_is_connected_and_guarded_before_ssh(self):
        """A blank iPhone date must not reach the receiver or prompt for input."""
        def index(identifier):
            return next(i for i, action in enumerate(self.actions)
                        if action['WFWorkflowActionIdentifier'] == identifier)
        current = self.actions[index('is.workflow.actions.date')]['WFWorkflowActionParameters']
        formatter_index = index('is.workflow.actions.format.date')
        formatter = self.actions[formatter_index]['WFWorkflowActionParameters']
        source = formatter['WFDate']
        self.assertEqual(current['WFDateActionMode'], 'Current Date')
        self.assertEqual(source['WFSerializationType'], 'WFTextTokenString')
        self.assertEqual(source['Value']['string'], '\ufffc')
        self.assertEqual(source['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], current['UUID'])
        self.assertEqual(formatter['WFDateFormatStyle'], 'ISO 8601')
        self.assertIs(formatter['WFISO8601IncludeTime'], False)
        self.assertNotIn('WFDateFormatString', formatter)
        date_match_index = next(i for i, action in enumerate(self.actions)
            if action['WFWorkflowActionIdentifier'] == 'is.workflow.actions.text.match'
            and action['WFWorkflowActionParameters']['WFMatchTextPattern'] == r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        date_match = self.actions[date_match_index]['WFWorkflowActionParameters']
        source = date_match['text']['Value']
        self.assertEqual(source['attachmentsByRange']['{0, 1}']['OutputUUID'], formatter['UUID'])
        guard_index = date_match_index + 1
        guard = self.actions[guard_index]['WFWorkflowActionParameters']
        self.assertEqual((guard['WFCondition'], guard['WFControlFlowMode']), (100, 0))
        self.assertEqual(guard['WFInput']['Variable']['Value']['OutputUUID'], date_match['UUID'])
        ssh_index = index('is.workflow.actions.runsshscript')
        self.assertLess(formatter_index, date_match_index)
        self.assertLess(guard_index, ssh_index)
        alternatives = [i for i, action in enumerate(self.actions)
                        if action['WFWorkflowActionIdentifier'] == 'is.workflow.actions.conditional'
                        and action['WFWorkflowActionParameters'].get('GroupingIdentifier') == guard['GroupingIdentifier']
                        and action['WFWorkflowActionParameters']['WFControlFlowMode'] == 1]
        self.assertEqual(len(alternatives), 1)
        self.assertGreater(alternatives[0], ssh_index)
        warning = self.actions[alternatives[0] + 1]
        self.assertEqual(warning['WFWorkflowActionIdentifier'], 'is.workflow.actions.showresult')
        self.assertIn('date', warning['WFWorkflowActionParameters']['Text'].lower())
        payload = next(action['WFWorkflowActionParameters']['WFTextActionText']['Value'] for action in self.actions
                       if action['WFWorkflowActionIdentifier'] == 'is.workflow.actions.gettext'
                       and '"version"' in action['WFWorkflowActionParameters']['WFTextActionText']['Value']['string'])
        self.assertEqual(payload['attachmentsByRange']['{30, 1}']['OutputUUID'], date_match['UUID'])
        pattern = re.compile(date_match['WFMatchTextPattern'])
        self.assertTrue(pattern.fullmatch('2026-12-24'))
        self.assertFalse(pattern.fullmatch(''))
        self.assertFalse(pattern.fullmatch('2026-12-24T00:00:00Z'))

    def test_text_fields_use_earlier_outputs_without_prompting(self):
        """Missing text-field values can prompt instead of syncing a step count."""
        by_id = {a['WFWorkflowActionIdentifier']: a['WFWorkflowActionParameters']
                 for a in self.actions}
        self.assertNotIn('is.workflow.actions.ask', by_id)
        serialized = json.dumps(self.workflow)
        self.assertNotIn('Ask Each Time', serialized)
        self.assertNotRegex(serialized, r'"Type":\s*"(?:Ask|AskEachTime)"')
        match = next(a['WFWorkflowActionParameters'] for a in self.actions
                     if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.text.match'
                     and a['WFWorkflowActionParameters']['WFMatchTextPattern'] == '^(0|[1-9][0-9]{0,14})$')
        detail = by_id['is.workflow.actions.properties.health.quantity']
        source = match['text']
        self.assertEqual(source['WFSerializationType'], 'WFTextTokenString')
        self.assertEqual(source['Value']['string'], '\ufffc')
        self.assertEqual(source['Value']['attachmentsByRange']['{0, 1}']['OutputUUID'], detail['UUID'])
        ssh = by_id['is.workflow.actions.runsshscript']
        ssh_index = next(i for i, action in enumerate(self.actions)
                         if action['WFWorkflowActionIdentifier'] == 'is.workflow.actions.runsshscript')
        self.assertEqual(self.actions[ssh_index + 1]['WFWorkflowActionIdentifier'], 'is.workflow.actions.showresult')
        response = self.actions[ssh_index + 1]['WFWorkflowActionParameters']['Text']
        self.assertEqual(response['WFSerializationType'], 'WFTextTokenString')
        self.assertEqual(response['Value']['string'], 'Pacefold\n\ufffc')
        self.assertEqual(response['Value']['attachmentsByRange']['{9, 1}']['OutputUUID'], ssh['UUID'])
        self.assertEqual(match['WFMatchTextPattern'], '^(0|[1-9][0-9]{0,14})$')
        self.assertIsNotNone(re.fullmatch(match['WFMatchTextPattern'], '0'))
        self.assertIsNone(re.fullmatch(match['WFMatchTextPattern'], ''))
        detail_index = next(i for i, a in enumerate(self.actions)
                            if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.properties.health.quantity')
        match_index = next(i for i, a in enumerate(self.actions)
                           if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.text.match'
                           and a['WFWorkflowActionParameters']['UUID'] == match['UUID'])
        self.assertLess(detail_index, match_index)
        self.assertLess(match_index, ssh_index)


if __name__ == '__main__':
    unittest.main()
