"""Sharing must preserve sets while keeping private CSV fields out of the journal."""
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import strong


HEADER = 'Date,Workout Name,Exercise Name,Weight,Reps,Notes\n'
ROW = '2020-01-02 08:15:00,Private workout,Squat,60,5,private marker\n'
SHORTCUT = Path(__file__).resolve().parents[3] / 'apple/Shortcuts/Share Strong to Pacefold.shortcut'


class StrongShareTests(unittest.TestCase):
    def test_share_strips_private_fields_and_preserves_repeated_sets(self):
        result = strong.parse_shared_csv((HEADER + ROW + ROW).encode())
        self.assertEqual(result, {'version': 3, 'days': [], 'events': [], 'strongSessions': [
            {'start': '2020-01-02 08:15:00', 'sets': [
                {'exercise': 'Squat', 'load': 60, 'reps': 5},
                {'exercise': 'Squat', 'load': 60, 'reps': 5}]}]})
        self.assertNotIn('private', json.dumps(result).lower())

    def test_blank_values_bom_and_semicolon(self):
        text = HEADER.replace(',', ';') + '2020-01-02 08:15:00;Fictional;Row;;;discard\n'
        result = strong.parse_shared_csv(b'\xef\xbb\xbf' + text.encode())
        self.assertEqual(result['strongSessions'][0]['sets'], [{'exercise': 'Row', 'reps': None, 'load': None}])

    def test_rejects_invalid_or_ambiguous_input_without_partial_result(self):
        for raw in (b'', b'x' * (2 * 1024 * 1024 + 1), b'not strong',
                    (HEADER + ROW.replace(',60,5,', ',nan,5,')).encode(),
                    (HEADER + ROW.replace(',60,5,', ',1_0,5,')).encode(),
                    (HEADER + ROW.replace(',60,5,', ',60,0,')).encode(),
                    (HEADER + ROW.replace('2020-', '9999-')).encode(),
                    (HEADER + ROW + ROW.replace('Private workout', 'Other workout')).encode(),
                    (HEADER + ROW.replace('Squat', 'x' * 201)).encode(),
                    (HEADER + ROW.replace('Squat', 'bad\x01name')).encode()):
            with self.subTest(case=raw[:32]), self.assertRaises(ValueError):
                strong.parse_shared_csv(raw)

    def test_existing_csv_reader_keeps_existing_behavior(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'fictional.csv'
            path.write_text(HEADER + ROW + ROW)
            existing = strong.read_strong(path)
        self.assertEqual(existing['rows'], 2)
        self.assertEqual(existing['issues']['Repeated set entries'], 1)
        self.assertEqual(len(existing['sessions'][0]['sets']), 2)

    def test_shortcut_accepts_share_input_and_has_no_credentials(self):
        workflow = plistlib.loads(SHORTCUT.read_bytes())
        actions = workflow['WFWorkflowActions']
        ssh = next(a['WFWorkflowActionParameters'] for a in actions if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.runsshscript')
        self.assertEqual(ssh['WFSSHAuthenticationType'], 'SSH Key')
        self.assertEqual(str(ssh['WFSSHPort']), '8744')
        self.assertNotIn('WFSSHPassword', ssh)
        self.assertNotIn('WFSSHKey', ssh)
        self.assertEqual({q['ParameterKey'] for q in workflow['WFWorkflowImportQuestions']}, {'WFSSHHost', 'WFSSHUser'})
        self.assertTrue(workflow.get('WFWorkflowInputContentItemClasses'))
        self.assertIn('ActionExtension', workflow['WFWorkflowTypes'])
        self.assertEqual(workflow['WFWorkflowNoInputBehavior']['Name'], 'WFWorkflowNoInputBehaviorShowError')
        self.assertEqual(ssh['WFInput']['Value']['Type'], 'ExtensionInput')
        self.assertEqual(ssh['WFInput']['WFSerializationType'], 'WFTextTokenAttachment')
        self.assertTrue(any(a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.count'
                            for a in actions))
        self.assertTrue(any(a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.conditional'
                            for a in actions))
        index = actions.index(next(a for a in actions if a['WFWorkflowActionIdentifier'] == 'is.workflow.actions.runsshscript'))
        self.assertTrue(all(q['ActionIndex'] == index for q in workflow['WFWorkflowImportQuestions']))
        self.assertEqual((ssh['WFSSHHost'], ssh['WFSSHUser']), ('pacefold-mac.local', 'pacefold-user'))
        self.assertNotIn('PRIVATE KEY', json.dumps(workflow))


if __name__ == '__main__':
    unittest.main()
