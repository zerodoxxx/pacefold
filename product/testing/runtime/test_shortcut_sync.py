import json
from datetime import date, timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from shortcut_sync import ShortcutSync


class FakeListener:
    def __init__(self, directory, address, port, public_key, receive):
        self.receive = receive
        self.address = address
        self.running = False
        self.host_fingerprint = 'SHA256:test'

    def start(self):
        self.running = True

    def close(self):
        self.running = False


class ShortcutSyncTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = Path(self.tmp.name) / 'journal.sqlite3'
        self.patches = [patch('shortcut_sync.SSHListener', FakeListener),
                        patch('shortcut_sync.normalize_key', side_effect=lambda value: value if value in ('key-one', 'key-two') else (_ for _ in ()).throw(ValueError())),
                        patch('shortcut_sync.key_fingerprint', return_value='SHA256:phone')]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        self.addCleanup(self.tmp.cleanup)

    def create(self, export_date=None):
        sync = ShortcutSync(self.state, export_date=export_date, _test_address='127.0.0.1', _test_port=0)
        self.addCleanup(sync.close)
        sync.start()
        return sync

    @staticmethod
    def payload(steps=5000):
        return json.dumps({'version': 1, 'days': [{'date': '2020-01-02', 'steps': steps}], 'events': []}).encode()

    @staticmethod
    def range_request(preset='health', today=None):
        return f'Pacefold Health Range 1\n{preset}\n{today or date.today().isoformat()}\n'.encode()

    @staticmethod
    def health_batch(start, end, preset='health', days=None):
        lines = [f'steps|{day}|{value}|count' for day, value in (days or [(end, 5)])]
        return ('\n'.join(['Pacefold Health 2', preset, start, end, *lines]) + '\n').encode()

    def test_range_requires_export_and_rejects_wrong_phone_date_without_leaking_values(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        self.assertIn('export', sync.listener.receive(self.range_request()).lower())
        self.assertNotIn('healthStart', sync.control({'action': 'status'}))
        old = (date.today() - timedelta(days=1)).isoformat()
        message = sync.listener.receive(self.range_request(today=old))
        self.assertNotIn(old, message)
        self.assertNotIn('pending', sync.control({'action': 'status'}))

    def test_restart_without_export_keeps_pairing_but_disables_range_and_batches(self):
        today = date.today()
        baseline = (today - timedelta(days=2)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        sync.close()
        # A previous release persisted this date in receiver state.
        saved = json.loads(sync.path.read_text())
        saved['healthBaseline'] = baseline
        sync.path.write_text(json.dumps(saved))
        sync = self.create()
        self.assertTrue(sync.control({'action': 'status'})['paired'])
        self.assertNotIn('healthStart', sync.control({'action': 'status'}))
        self.assertIn('export', sync.listener.receive(self.range_request()).lower())
        self.assertIn('invalid', sync.listener.receive(self.health_batch(baseline, today.isoformat())).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))

    def test_restart_with_older_export_uses_its_date_not_remembered_date(self):
        today = date.today()
        older = (today - timedelta(days=5)).isoformat()
        newer = (today - timedelta(days=2)).isoformat()
        sync = self.create(newer)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        sync.close()
        # A previous release persisted this newer date in receiver state.
        saved = json.loads(sync.path.read_text())
        saved['healthBaseline'] = newer
        sync.path.write_text(json.dumps(saved))
        sync = self.create(older)
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], older)
        self.assertEqual(sync.listener.receive(self.range_request()),
                         f'{older}|{(today - timedelta(days=6)).isoformat()}')
        self.assertIn('invalid', sync.listener.receive(self.health_batch(newer, today.isoformat())).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))
        self.assertIn('received', sync.listener.receive(self.health_batch(older, today.isoformat())).lower())

    def test_range_checkpoint_advances_only_on_ack_and_stays_per_preset(self):
        today = date.today()
        baseline = (today - timedelta(days=4)).isoformat()
        yesterday = (today - timedelta(days=1)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        request = self.range_request()
        self.assertEqual(sync.listener.receive(request), f'{baseline}|{(today - timedelta(days=5)).isoformat()}')
        raw = self.health_batch(baseline, today.isoformat(), days=[(baseline, 0), (yesterday, 6)])
        self.assertIn('received', sync.listener.receive(raw).lower())
        pending = sync.control({'action': 'status'})['pending']
        self.assertIn('pending', sync.listener.receive(request).lower())
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)
        sync.close()
        sync = self.create()
        self.assertEqual(sync.control({'action': 'status'})['pending']['id'], pending['id'])
        self.assertNotIn('healthStart', sync.control({'action': 'status'}))
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertIn('export', sync.listener.receive(request).lower())
        sync.close()
        older = (today - timedelta(days=6)).isoformat()
        sync = self.create(older)
        self.assertEqual(sync.listener.receive(request), f'{yesterday}|{(today - timedelta(days=2)).isoformat()}')
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['activity'], older)
        sync.close()
        sync = self.create(baseline)
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], yesterday)

    def test_range_discard_retry_and_newer_export_do_not_lose_pending(self):
        today = date.today()
        baseline = (today - timedelta(days=5)).isoformat()
        newer = (today - timedelta(days=2)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        raw = self.health_batch(baseline, today.isoformat())
        self.assertIn('received', sync.listener.receive(raw).lower())
        item = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'discard', 'id': item['id']})
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)
        sync.close()
        sync = self.create(newer)
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], newer)
        self.assertIn('invalid', sync.listener.receive(raw).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))
        sync.close()
        sync = self.create(baseline)
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)

    def test_failed_or_legacy_transfer_cannot_advance_range(self):
        today = date.today().isoformat()
        baseline = (date.today() - timedelta(days=4)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        with patch.object(sync, '_save', side_effect=OSError('fictional')):
            self.assertIn('save', sync.listener.receive(self.health_batch(baseline, today)).lower())
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)
        self.assertIn('received', sync.listener.receive(self.payload()).lower())
        pending = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)
        sync.control({'action': 'revoke'})
        self.assertNotIn('healthStart', sync.control({'action': 'status'}))

    def test_revoke_retains_pending_without_restoring_revoked_checkpoint(self):
        today = date.today().isoformat()
        baseline = (date.today() - timedelta(days=4)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        self.assertIn('received', sync.listener.receive(self.health_batch(baseline, today)).lower())
        pending = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'revoke'})
        self.assertEqual(sync.control({'action': 'status'})['pending']['id'], pending['id'])
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertNotIn('healthThrough', sync.state)
        self.assertNotIn('healthStart', sync.control({'action': 'status'}))
        self.assertEqual(sync.control({'action': 'authorize', 'key': 'key-two'})['healthStart']['health'], baseline)

    def test_range_validation_and_preset_specific_receipts(self):
        today = date.today()
        baseline = (today - timedelta(days=4)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        request = self.range_request()
        self.assertEqual(sync.listener.receive(request.replace(b'\n', b'\r\n')),
                         f'{baseline}|{(today - timedelta(days=5)).isoformat()}')
        for invalid in (request + b'\n', request.replace(b'\n', b'\r'),
                        request.replace(b'health', b'unknown'),
                        request.replace(today.isoformat().encode(), b'2099-01-01')):
            message = sync.listener.receive(invalid)
            self.assertNotIn(baseline, message)
            self.assertNotIn('pending', sync.control({'action': 'status'}))
        wrong_start = (today - timedelta(days=3)).isoformat()
        self.assertIn('invalid', sync.listener.receive(self.health_batch(wrong_start, today.isoformat())).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))
        health = self.health_batch(baseline, today.isoformat())
        self.assertIn('received', sync.listener.receive(health).lower())
        pending = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertIn('applied', sync.listener.receive(health).lower())
        activity = self.health_batch(baseline, today.isoformat(), preset='activity')
        self.assertIn('received', sync.listener.receive(activity).lower())
        pending = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertEqual(sync.control({'action': 'status'})['healthStart'], {'health': today.isoformat(), 'activity': today.isoformat()})

    def test_failed_ack_and_invalid_batch_leave_pending_and_start_unchanged(self):
        today = date.today().isoformat()
        baseline = (date.today() - timedelta(days=3)).isoformat()
        sync = self.create(baseline)
        sync.control({'action': 'authorize', 'key': 'key-one'})
        empty = f'Pacefold Health 2\nhealth\n{baseline}\n{today}\n'.encode()
        for raw in (empty, self.health_batch(baseline, today) + b'x' * (256 * 1024)):
            self.assertIn('invalid', sync.listener.receive(raw).lower())
            self.assertNotIn('pending', sync.control({'action': 'status'}))
            self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)
        self.assertIn('received', sync.listener.receive(self.health_batch(baseline, today)).lower())
        pending = sync.control({'action': 'status'})['pending']
        with patch.object(sync, '_save', side_effect=OSError('fictional')):
            with self.assertRaises(OSError):
                sync.control({'action': 'ack', 'id': pending['id']})
        self.assertEqual(sync.control({'action': 'status'})['pending']['id'], pending['id'])
        self.assertEqual(sync.control({'action': 'status'})['healthStart']['health'], baseline)

    def test_opt_in_and_revocation_survive_restart(self):
        sync = self.create()
        self.assertFalse(sync.control({'action': 'status'})['paired'])
        self.assertFalse(sync.control({'action': 'status'})['running'])
        self.assertFalse(Path(str(self.state) + '.shortcut-sync').exists())
        self.assertTrue(sync.control({'action': 'authorize', 'key': 'key-one'})['running'])
        with self.assertRaises(ValueError):
            sync.control({'action': 'authorize', 'key': 'key-two'})
        sync.close()
        sync = self.create()
        self.assertTrue(sync.control({'action': 'status'})['running'])
        sync.control({'action': 'revoke'})
        self.assertFalse(sync.control({'action': 'status'})['paired'])
        sync.close()
        sync = self.create()
        self.assertFalse(sync.control({'action': 'status'})['running'])

    def test_pending_receipt_and_duplicate_are_durable(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        sync.listener.receive(self.payload())
        pending = sync.control({'action': 'status'})['pending']
        self.assertEqual(pending['data']['days'][0]['steps'], 5000)
        sync.close()
        sync = self.create()
        self.assertEqual(sync.control({'action': 'status'})['pending']['id'], pending['id'])
        self.assertIn('pending', sync.listener.receive(self.payload()).lower())
        self.assertIn('pending', sync.listener.receive(self.payload(6000)).lower())
        self.assertEqual(sync.control({'action': 'status'})['pending']['id'], pending['id'])
        with self.assertRaises(ValueError):
            sync.control({'action': 'ack', 'id': 'wrong'})
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertIn('applied', sync.listener.receive(self.payload()).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))
        sync.control({'action': 'revoke'})
        sync.control({'action': 'authorize', 'key': 'key-two'})
        self.assertNotIn('lastSync', sync.control({'action': 'status'}))
        self.assertIn('received', sync.listener.receive(self.payload()).lower())

    def test_expanded_health_is_sanitized_and_verified_only_on_ack(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        data = {'version': 3, 'days': [{'date': '2020-01-02', 'steps': 5, 'activeEnergyKcal': 2}], 'events': []}
        with patch('health_summary.parse_health', return_value=(data, 1)), patch('phone_validation.validate_transfer', side_effect=lambda x: x):
            raw = b'Pacefold Health 1\n2020-01-02\nSECRET'
            self.assertIn('received', sync.listener.receive(raw).lower())
            status = sync.control({'action': 'status'})
            self.assertEqual(status['pending']['skipped'], 1)
            self.assertEqual(status['knownFields'], [])
            self.assertNotIn('SECRET', sync.path.read_text())
            sync.control({'action': 'ack', 'id': status['pending']['id']})
            self.assertEqual(sync.control({'action': 'status'})['knownFields'], ['activeEnergyKcal', 'steps'])
            self.assertIn('applied', sync.listener.receive(raw).lower())
            sync.close()
            sync = self.create()
            self.assertEqual(sync.control({'action': 'status'})['knownFields'], ['activeEnergyKcal', 'steps'])

    def test_strong_ack_does_not_approve_health_and_does_not_store_csv(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        data = {'version': 3, 'days': [], 'events': [], 'strongSessions': [
            {'start': '2020-01-02 10:00:00', 'sets': [{'exercise': 'Squat', 'reps': 5, 'load': 20}]}]}
        raw = b'Date,Workout Name,Exercise Name,Weight,Reps,Notes\n2020-01-02 10:00:00,Day,Squat,20,5,SECRET'
        with patch('strong.parse_shared_csv', return_value=data), patch('phone_validation.validate_transfer', side_effect=lambda x: x):
            self.assertIn('received', sync.listener.receive(raw).lower())
            status = sync.control({'action': 'status'})
            self.assertNotIn('SECRET', sync.path.read_text())
            sync.control({'action': 'ack', 'id': status['pending']['id']})
            status = sync.control({'action': 'status'})
            self.assertEqual(status['knownFields'], [])
            self.assertNotIn('lastSync', status)

    def test_actual_expanded_formats_reject_unknown_and_preserve_only_summaries(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        health = b'Pacefold Health 1\n2020-01-02\nsteps|5|count\n'
        self.assertIn('received', sync.listener.receive(health).lower())
        first = sync.control({'action': 'status'})['pending']
        self.assertEqual(first['data']['days'][0]['steps'], 5)
        self.assertIn('pending', sync.listener.receive(health.replace(b'\n', b'\r\n')).lower())
        sync.control({'action': 'discard', 'id': first['id']})
        self.assertEqual(sync.control({'action': 'status'})['knownFields'], [])
        csv_data = b'Date,Workout Name,Exercise Name,Weight,Reps,Notes\n2020-01-02 10:00:00,Day,Squat,20,5,PRIVATE_MARKER'
        self.assertIn('received', sync.listener.receive(csv_data).lower())
        item = sync.control({'action': 'status'})['pending']
        self.assertEqual(item['data']['strongSessions'][0]['sets'][0]['exercise'], 'Squat')
        self.assertNotIn('PRIVATE_MARKER', sync.path.read_text())
        sync.control({'action': 'ack', 'id': item['id']})
        self.assertEqual(sync.control({'action': 'status'})['knownFields'], [])
        self.assertIn('invalid', sync.listener.receive(b'Pacefold Health 1\n2020-01-02\nclinicalRecord|2|count\n').lower())
        self.assertIn('invalid', sync.listener.receive(b'{"version":3,"days":[],"events":[]}').lower())

    def test_expanded_save_errors_are_reported_as_save_errors(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        examples = (
            b'Pacefold Health 1\n2020-01-02\nsteps|5|count\n',
            b'Date,Workout Name,Exercise Name,Weight,Reps\n2020-01-02 10:00:00,Day,Squat,20,5',
        )
        with patch.object(sync, '_save', side_effect=OSError('private path')):
            for raw in examples:
                message = sync.listener.receive(raw)
                self.assertIn('could not save', message.lower())
                self.assertNotIn('private path', message)
                self.assertNotIn('pending', sync.control({'action': 'status'}))

    def test_rejects_invalid_future_and_non_step_payloads(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        for raw in (b'{}', b'x' * 4097, b'{"version":1,"version":1,"days":[],"events":[]}',
                    b'{"version":1,"days":[{"date":"9999-01-01","steps":3}],"events":[]}',
                    b'{"version":1,"days":[{"date":"2020-01-02","steps":3,"sleepMinutes":40}],"events":[]}'):
            self.assertIn('invalid', sync.listener.receive(raw).lower())
        self.assertNotIn('pending', sync.control({'action': 'status'}))

    def test_invalid_transfer_explains_category_without_exposing_values(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        examples = (
            (b'{', 'format'),
            (b'\xef\xbb\xbf\xef\xbb\xbf{}', 'format'),
            (b'{"version":1,"days":[{"date":"2020-01-02","steps":}],"events":[]}', 'steps'),
            (b'{"version":1,"days":[{"date":"","steps":5}],"events":[]}', 'date'),
            (b'{"version":1,"days":[{"date":"secret-date","steps":5}],"events":[]}', 'date'),
            (b'{"version":1,"days":[{"date":"9999-01-01","steps":5}],"events":[]}', 'future'),
            (b'{"version":1,"days":[{"date":"2020-01-02","steps":"secret-value"}],"events":[]}', 'steps'),
            (b'{"version":1,"days":[{"date":"2020-01-02","steps":5,"unexpected":"secret-value"}],"events":[]}', 'structure'),
        )
        for raw, category in examples:
            with self.subTest(category=category):
                result = sync.listener.receive(raw)
                self.assertIn(category, result.lower())
                self.assertNotIn('secret', result)
                self.assertNotIn('2020-01-02', result)
                self.assertNotIn('pending', sync.control({'action': 'status'}))
        with patch.object(sync, '_save', side_effect=OSError('secret-path')):
            result = sync.listener.receive(self.payload())
            self.assertIn('save', result.lower())
            self.assertNotIn('secret-path', result)

    def test_bom_prefixed_valid_transfer_accepted(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        self.assertIn('received', sync.listener.receive(b'\xef\xbb\xbf' + self.payload()).lower())

    def test_old_pending_must_be_resolved_before_repair(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        sync.listener.receive(self.payload())
        pending = sync.control({'action': 'status'})['pending']
        sync.control({'action': 'revoke'})
        with self.assertRaises(ValueError):
            sync.control({'action': 'authorize', 'key': 'key-two'})
        sync.control({'action': 'ack', 'id': pending['id']})
        self.assertIn('lastSync', sync.control({'action': 'status'}))
        self.assertNotIn('lastSync', sync.control({'action': 'authorize', 'key': 'key-two'}))

    def test_network_change_stops_old_listener_and_retry_uses_new_address(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        old = sync.listener
        sync.test_address = '127.0.0.2'
        self.assertFalse(sync.control({'action': 'status'})['running'])
        self.assertFalse(old.running)
        self.assertEqual(sync.control({'action': 'retry'})['address'], '127.0.0.2')
        self.assertTrue(sync.listener.running)

    def test_failed_revocation_marker_blocks_restart_until_removal_succeeds(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        with patch('shortcut_sync.os.open', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                sync.control({'action': 'revoke'})
        sync.start()
        status = sync.control({'action': 'status'})
        self.assertFalse(status['running'])
        self.assertEqual(status['error'], 'revoke')
        for action in ('retry', 'authorize'):
            with self.assertRaisesRegex(ValueError, 'Finish removing'):
                sync.control({'action': action, 'key': 'key-one'})
        self.assertFalse(sync.control({'action': 'revoke'})['paired'])
        self.assertTrue(sync.control({'action': 'authorize', 'key': 'key-two'})['running'])

    def test_revoke_failure_is_recovered_before_restart(self):
        sync = self.create()
        sync.control({'action': 'authorize', 'key': 'key-one'})
        old = sync.listener
        with patch.object(sync, '_save', side_effect=OSError('disk')):
            with self.assertRaises(OSError):
                sync.control({'action': 'revoke'})
        self.assertFalse(old.running)
        with self.assertRaises(ValueError):
            sync.control({'action': 'retry'})
        sync.close()
        sync = self.create()
        self.assertFalse(sync.control({'action': 'status'})['paired'])
        self.assertFalse(sync.control({'action': 'status'})['running'])
