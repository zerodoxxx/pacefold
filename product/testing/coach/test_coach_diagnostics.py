import contextlib
import fcntl
import io
import json
import multiprocessing
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from datetime import datetime, timezone

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import coach_diagnostics as diag


def concurrent_request(state):
    log = diag.CoachLog(state)
    for _ in range(8):
        with log.request('codex') as trace:
            with diag.stage('history'):
                diag.note(outcome='ok', error=['untrusted'])
            trace.finish(200)


class CoachDiagnosticsTest(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop('PACEFOLD_COACH_LOG_RETENTION_DAYS', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.log = diag.CoachLog(self.root / 'journal.sqlite3')
        self.path = self.root / 'logs' / 'coach.jsonl'

    def records(self):
        return [json.loads(line) for line in self.path.read_text().splitlines()]

    def test_retention_mixed_cutoff_and_idle(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2025, 1, 5, tzinfo=timezone.utc)
        with self.log.request('codex') as trace:
            trace.finish(200)
        rows = self.records()
        rows[0]['timestamp'] = '2025-01-02T00:00:00+00:00'
        rows[1]['timestamp'] = '2025-01-02T00:00:01+00:00'
        self.path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        archive = self.path.with_name('coach.jsonl.1')
        archive.write_text(json.dumps(rows[0]) + '\n')
        os.chmod(archive, 0o600)
        with patch.object(diag, 'datetime', Clock), patch.object(diag.time, 'monotonic', return_value=100):
            self.log.cleanup_if_due()
        self.assertEqual(self.records(), [rows[1]])
        self.assertFalse(archive.exists())
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        with patch.object(diag, 'datetime', Clock), patch.object(diag.time, 'monotonic', return_value=200):
            self.log.cleanup_if_due()
        self.assertEqual(self.records(), [rows[1]])
        class LaterClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2025, 1, 5, 1, tzinfo=timezone.utc)
        with patch.object(diag, 'datetime', LaterClock), patch.object(diag.time, 'monotonic', return_value=3700):
            self.log.cleanup_if_due()
        self.assertFalse(self.path.exists())

    def test_retention_config_and_missing_or_corrupt_files(self):
        with patch.dict(os.environ, {'PACEFOLD_COACH_LOG_RETENTION_DAYS': '7'}):
            log = diag.CoachLog(self.root / 'journal')
        self.assertEqual(log.retention_days, 7)
        log.cleanup_if_due()
        self.assertFalse(self.path.parent.exists())
        for value in ('0', '-1', '1.5', 'invalid'):
            output = io.StringIO()
            with patch.dict(os.environ, {'PACEFOLD_COACH_LOG_RETENTION_DAYS': value}), contextlib.redirect_stderr(output):
                log = diag.CoachLog(self.root / 'journal')
            self.assertEqual(log.retention_days, 3)
            self.assertEqual(len(output.getvalue().splitlines()), 1)
        self.path.parent.mkdir(mode=0o700)
        self.path.write_text('unrelated data')
        os.chmod(self.path, 0o600)
        with contextlib.redirect_stderr(io.StringIO()):
            log.cleanup_if_due()
        self.assertEqual(self.path.read_text(), 'unrelated data')

    def test_retention_respects_custom_days_and_corrupt_archive(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2025, 1, 5, tzinfo=timezone.utc)
        with self.log.request('codex') as trace:
            trace.finish(200)
        rows = self.records()
        rows[0]['timestamp'] = '2025-01-03T00:00:00+00:00'
        rows[1]['timestamp'] = '2025-01-04T12:00:00+00:00'
        self.path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        before = self.path.read_text()
        bad = self.path.with_name('coach.jsonl.2')
        bad.write_text('not a log')
        os.chmod(bad, 0o600)
        with patch.dict(os.environ, {'PACEFOLD_COACH_LOG_RETENTION_DAYS': '1'}):
            log = diag.CoachLog(self.root / 'journal')
        with patch.object(diag, 'datetime', Clock), contextlib.redirect_stderr(io.StringIO()):
            log.cleanup_if_due()
        self.assertEqual(self.path.read_text(), before)
        self.assertEqual(bad.read_text(), 'not a log')
        bad.unlink()
        with patch.object(diag, 'datetime', Clock), patch.object(diag.time, 'monotonic', return_value=10**10):
            log.cleanup_if_due()
        self.assertEqual(self.records(), [rows[1]])

    def test_retention_does_not_delete_existing_temporary_collision(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2025, 1, 5, tzinfo=timezone.utc)
        with self.log.request('codex') as trace:
            trace.finish(200)
        rows = self.records()
        rows[0]['timestamp'] = '2025-01-01T00:00:00+00:00'
        rows[1]['timestamp'] = '2025-01-04T00:00:00+00:00'
        self.path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        collision = self.path.parent / ('.coach-cleanup-' + 'f' * 32)
        collision.write_text('unrelated')
        with patch.object(diag, 'datetime', Clock), patch.object(diag.secrets, 'token_hex', return_value='f' * 32), contextlib.redirect_stderr(io.StringIO()):
            self.log.cleanup_if_due()
        self.assertEqual(collision.read_text(), 'unrelated')
        self.assertEqual(self.records(), rows)

    def test_request_stage_and_sensitive_failure(self):
        with self.log.request('codex') as trace:
            with self.assertRaises(RuntimeError):
                with diag.stage('plan'):
                    diag.note(exit_code=7, error='unavailable', untrusted='PRIVATE_SENTINEL')
                    raise RuntimeError('PRIVATE_SENTINEL')
            trace.finish(503, 'unavailable')
            trace.finish(200)
        records = self.records()
        self.assertEqual([r['stage'] for r in records], ['start', 'plan', 'finish'])
        self.assertTrue(all(r['request_id'] == trace.request_id for r in records))
        self.assertRegex(trace.request_id, r'^[0-9a-f]{16}$')
        self.assertEqual(records[1]['exit_code'], 7)
        self.assertEqual(records[1]['outcome'], 'failed')
        self.assertNotIn('PRIVATE_SENTINEL', self.path.read_text())
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.path.parent.stat().st_mode & 0o777, 0o700)

    def test_rotation_and_concurrent_contexts(self):
        old_limit = diag.MAX_BYTES
        diag.MAX_BYTES = 300
        self.addCleanup(setattr, diag, 'MAX_BYTES', old_limit)
        def ask(provider):
            with self.log.request(provider) as trace:
                with diag.stage('openai'):
                    diag.note(http_status=200)
                trace.finish(200)
        threads = [threading.Thread(target=ask, args=('openai',)) for _ in range(5)]
        for thread in threads: thread.start()
        for thread in threads: thread.join()
        paths = list(self.path.parent.glob('coach.jsonl*'))
        self.assertLessEqual(len(paths), 3)
        self.assertTrue((self.path.parent / 'coach.jsonl.1').exists())
        for path in paths:
            for line in path.read_text().splitlines():
                self.assertEqual(json.loads(line)['provider'], 'openai')

    def test_rotation_preserves_archive_with_unrelated_tail(self):
        old_limit = diag.MAX_BYTES
        diag.MAX_BYTES = 500
        self.addCleanup(setattr, diag, 'MAX_BYTES', old_limit)
        with self.log.request('codex') as trace:
            trace.finish(200)
        first = self.path.read_text().splitlines()[0] + '\n'
        previous = self.path.with_name('coach.jsonl.1')
        previous.write_text(first)
        os.chmod(previous, 0o600)
        archive = self.path.with_name('coach.jsonl.2')
        content = first + 'PRIVATE_UNRELATED\n'
        archive.write_text(content)
        os.chmod(archive, 0o600)
        with contextlib.redirect_stderr(io.StringIO()):
            with self.log.request('codex') as trace:
                trace.finish(200)
        self.assertEqual(archive.read_text(), content)

    def test_rotation_preserves_archive_with_extra_fields(self):
        old_limit = diag.MAX_BYTES
        diag.MAX_BYTES = 500
        self.addCleanup(setattr, diag, 'MAX_BYTES', old_limit)
        with self.log.request('codex') as trace:
            trace.finish(200)
        first = self.path.read_text().splitlines()[0] + '\n'
        previous = self.path.with_name('coach.jsonl.1')
        previous.write_text(first)
        os.chmod(previous, 0o600)
        archive = self.path.with_name('coach.jsonl.2')
        unrelated = json.loads(first)
        unrelated['notes'] = 'PRIVATE_UNRELATED'
        content = first + json.dumps(unrelated) + '\n'
        archive.write_text(content)
        os.chmod(archive, 0o600)
        with contextlib.redirect_stderr(io.StringIO()):
            with self.log.request('codex') as trace:
                trace.finish(200)
        self.assertEqual(archive.read_text(), content)

    def test_only_valid_lookup_metadata_is_recorded(self):
        expected_periods = [{'from': '2025-01-01', 'to': '2025-01-31'}]
        expected_coverage = [{'metric': 'steps', 'period': 1, 'recorded_days': 6}]
        with self.log.request('codex') as trace:
            with diag.stage('history'):
                diag.note(metrics=['steps'], periods=expected_periods,
                          group_by='month', coverage=expected_coverage)
            with diag.stage('history'):
                diag.note(metrics=['steps', 'PRIVATE_SENTINEL'],
                          periods=[{'from': 'PRIVATE_SENTINEL', 'to': ''}],
                          group_by='PRIVATE_SENTINEL',
                          coverage=[{'metric': 'steps', 'period': 1,
                                     'recorded_days': 6, 'value': 'PRIVATE_SENTINEL'}])
            trace.finish(200)
        rows = self.records()
        self.assertEqual(rows[1]['metrics'], ['steps'])
        self.assertEqual(rows[1]['periods'], expected_periods)
        self.assertEqual(rows[1]['coverage'], expected_coverage)
        self.assertEqual(rows[1]['group_by'], 'month')
        self.assertFalse({'metrics', 'periods', 'coverage', 'group_by'} & rows[2].keys())
        self.assertNotIn('PRIVATE_SENTINEL', self.path.read_text())

    def test_maximum_lookup_record_is_accepted_and_can_rotate(self):
        coverage = [{'metric': 'respiratoryRate', 'period': period, 'recorded_days': 50}
                    for period in range(1, 5) for _ in range(13)]
        with self.log.request('codex') as trace:
            with diag.stage('history'):
                diag.note(metrics=list(diag._METRICS), coverage=coverage,
                          periods=[{'from': '2024-01-01', 'to': '2024-12-31'}] * 4)
            trace.finish(200)
        rows = self.records()
        self.assertEqual(rows[1]['coverage'], coverage)
        self.assertTrue(diag._valid_event(rows[1]))
        old_limit = diag.MAX_BYTES
        diag.MAX_BYTES = self.path.stat().st_size + 100
        self.addCleanup(setattr, diag, 'MAX_BYTES', old_limit)
        with self.log.request('codex') as trace:
            trace.finish(200)
        archive = self.path.with_name('coach.jsonl.1')
        self.assertEqual(json.loads(archive.read_text().splitlines()[1])['coverage'], coverage)

    def test_multiple_processes_keep_complete_correlated_events(self):
        self.assertFalse(self.path.exists())
        processes = [multiprocessing.Process(target=concurrent_request, args=(self.root / 'journal',)) for _ in range(3)]
        for process in processes: process.start()
        for process in processes:
            process.join(10)
            self.assertEqual(process.exitcode, 0)
        rows = self.records()
        self.assertEqual(len(rows), 72)
        groups = {}
        for row in rows:
            groups.setdefault(row['request_id'], []).append(row['stage'])
        self.assertEqual(len(groups), 24)
        self.assertTrue(all(stages == ['start', 'history', 'finish'] for stages in groups.values()))

    def test_unsafe_rotated_file_prevents_writes_and_warns_once(self):
        self.path.parent.mkdir(mode=0o700)
        unsafe = self.path.with_name('coach.jsonl.2')
        unsafe.write_text('do not overwrite')
        os.chmod(unsafe, 0o644)
        output = io.StringIO()
        with contextlib.redirect_stderr(output):
            with self.log.request('openai') as trace:
                trace.finish(200)
        self.assertFalse(self.path.exists())
        self.assertEqual(unsafe.read_text(), 'do not overwrite')
        self.assertEqual(len(output.getvalue().splitlines()), 1)

    def test_missing_input_cannot_be_created_as_a_log(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with diag.CoachLog(self.root / 'journal', (self.path,)).request('codex') as trace:
                trace.finish(200)
        self.assertFalse(self.path.exists())

    def test_locked_directory_does_not_block_request(self):
        self.path.parent.mkdir(mode=0o700)
        fd = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with contextlib.redirect_stderr(io.StringIO()):
                with self.log.request('codex') as trace:
                    trace.finish(200)
            self.assertFalse(self.path.exists())
        finally:
            os.close(fd)

    def test_refuses_symlink_and_does_not_change_request(self):
        target = self.root / 'target'
        target.write_text('PRIVATE_SENTINEL')
        (self.root / 'logs').symlink_to(target)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            with self.log.request('openai') as trace:
                trace.finish(200)
        self.assertEqual(target.read_text(), 'PRIVATE_SENTINEL')
        self.assertNotIn('PRIVATE_SENTINEL', stderr.getvalue())

    def test_rejects_hardlinks_and_unrelated_existing_logs(self):
        self.path.parent.mkdir(mode=0o700)
        target = self.root / 'export'
        target.write_text('PRIVATE_SENTINEL')
        os.chmod(target, 0o600)
        os.link(target, self.path)
        with contextlib.redirect_stderr(io.StringIO()):
            with diag.CoachLog(self.root / 'journal', (target,)).request('codex') as trace:
                trace.finish(200)
        self.assertEqual(target.read_text(), 'PRIVATE_SENTINEL')
        self.path.unlink()
        self.path.write_text('not a diagnostic log')
        os.chmod(self.path, 0o600)
        with contextlib.redirect_stderr(io.StringIO()):
            with self.log.request('codex') as trace:
                trace.finish(200)
        self.assertEqual(self.path.read_text(), 'not a diagnostic log')


if __name__ == '__main__': unittest.main()
