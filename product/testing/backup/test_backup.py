from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / 'product/journal_backup.py'
SERVER = ROOT / 'product/serve.py'
SCHEMA = ('CREATE TABLE modules (id TEXT PRIMARY KEY, version INTEGER NOT NULL, '
          'revision INTEGER NOT NULL, data TEXT NOT NULL)')
IDS = ('today', 'training', 'nutrition', 'quit', 'insights',
       'trends', 'coach', 'transfer')
ENV = {'PATH': os.defpath, 'HOME': '/nonexistent', 'PYTHONDONTWRITEBYTECODE': '1'}


class BackupTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name).resolve()
        self.source = self.directory / 'source.sqlite3'
        self.copy = self.directory / 'copy.sqlite3'
        self.restored = self.directory / 'restored.sqlite3'

    def journal(self, rows=()):
        db = sqlite3.connect(self.source)
        os.chmod(self.source, 0o600)
        db.execute(SCHEMA)
        db.executemany('INSERT INTO modules VALUES (?, ?, ?, ?)', rows)
        db.commit()
        return db

    def cli(self, *args):
        return subprocess.run(['python3', '-B', str(CLI), *map(str, args)],
                              capture_output=True, text=True, env=ENV, timeout=15)

    def success(self, *args):
        result = self.cli(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def rejected(self, source, destination=None):
        for verb in ('verify', 'backup', 'restore'):
            output = destination or self.copy
            args = (verb, source) if verb == 'verify' else (verb, source, output)
            result = self.cli(*args)
            self.assertNotEqual(result.returncode, 0, verb)
            self.assertNotIn('fictional-secret', result.stdout + result.stderr)
            if verb != 'verify' and destination is None:
                self.assertFalse(output.exists(), verb)

    def test_active_wal_roundtrip_preserves_committed_state_and_server_reads_it(self):
        db = self.journal([(name, 1, 1, json.dumps({'area': name})) for name in IDS])
        self.addCleanup(db.close)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute("UPDATE modules SET revision=2, data=? WHERE id='today'", ('{"entry":"saved"}',))
        db.commit()
        db.execute("UPDATE modules SET revision=3, data=? WHERE id='today'", ('{"entry":"unsaved"}',))
        main_before = self.source.read_bytes()
        wal = Path(str(self.source) + '-wal')
        wal_before = wal.read_bytes()
        self.success('backup', self.source, self.copy)
        self.assertEqual(self.source.read_bytes(), main_before)
        self.assertEqual(wal.read_bytes(), wal_before)
        self.assertEqual(self.source.stat().st_mode & 0o777, 0o600)
        self.success('verify', self.copy)
        self.success('restore', self.copy, self.restored)
        for path in (self.copy, self.restored):
            self.assertEqual(path.stat().st_uid, os.getuid())
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        with closing(sqlite3.connect(self.restored)) as restored:
            self.assertEqual(restored.execute("SELECT revision, data FROM modules WHERE id='today'").fetchone(),
                             (2, '{"entry":"saved"}'))
        process = subprocess.Popen(['python3', '-B', str(SERVER), '--empty', '--state',
                                    str(self.restored), '--port', '0'], stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=True, env=ENV)
        self.addCleanup(lambda: process.poll() is None and process.kill())
        url = process.stdout.readline().strip()
        self.assertTrue(url.startswith('http://127.0.0.1:'), 'service did not start')
        conn = http.client.HTTPConnection('127.0.0.1', urlsplit(url).port, timeout=5)
        try:
            conn.request('GET', '/api/bootstrap', headers={'X-Pacefold': '1'})
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            expected = {name: {'revision': 1, 'data': {'area': name}} for name in IDS}
            expected['today'] = {'revision': 2, 'data': {'entry': 'saved'}}
            self.assertEqual(json.loads(response.read())['modules'], expected)
        finally:
            conn.close()
            process.terminate()
            process.communicate(timeout=5)

    def test_empty_and_all_known_records_are_accepted(self):
        db = self.journal()
        self.success('verify', self.source)
        db.executemany('INSERT INTO modules VALUES (?, 1, 1, ?)',
                       [(name, '{}') for name in IDS])
        db.commit()
        db.close()
        self.success('backup', self.source, self.copy)
        self.success('verify', self.copy)

    def test_transfer_v2_survives_backup_and_restore(self):
        transfer = {'version': 2, 'days': [{'date': '2025-01-01', 'weightKg': 70.5,
                                           'restingHeartRateBpm': 60, 'hrvSDNNMs': 0,
                                           'activeEnergyKcal': 120}], 'events': []}
        db = self.journal([('transfer', 1, 3, json.dumps(transfer))])
        db.close()
        self.success('backup', self.source, self.copy)
        self.success('verify', self.copy)
        self.success('restore', self.copy, self.restored)
        with closing(sqlite3.connect(self.restored)) as restored:
            revision, raw = restored.execute("SELECT revision, data FROM modules WHERE id='transfer'").fetchone()
        self.assertEqual(revision, 3)
        self.assertEqual(json.loads(raw), transfer)

    def test_other_module_v2_remains_rejected(self):
        db = self.journal([('today', 1, 1, '{"version":2}')])
        db.close()
        self.rejected(self.source)

    def test_transfer_v3_roundtrip_and_reject_private_fields(self):
        transfer = {'version': 3, 'days': [{'date': '2025-01-01', 'steps': 42}], 'events': [],
                    'strongSessions': [{'start': '2025-01-01 08:00:00',
                                        'sets': [{'exercise': 'Squat', 'reps': 5, 'load': 20}]}]}
        db = self.journal([('transfer', 1, 3, json.dumps(transfer))])
        db.close()
        self.success('backup', self.source, self.copy)
        self.success('restore', self.copy, self.restored)
        with closing(sqlite3.connect(self.restored)) as restored:
            raw = restored.execute("SELECT data FROM modules WHERE id='transfer'").fetchone()[0]
        self.assertEqual(json.loads(raw), transfer)
        with closing(sqlite3.connect(self.source)) as source:
            transfer['strongSessions'][0]['notes'] = 'fictional-secret'
            source.execute("UPDATE modules SET data=? WHERE id='transfer'", (json.dumps(transfer),))
            source.commit()
        self.rejected(self.source, self.directory / 'rejected.sqlite3')

    def test_saved_journey_record_is_rejected_without_changing_source(self):
        db = self.journal([('today', 1, 1, '{}'),
                           ('journey', 1, 1, '{"fictional-secret":"entry"}')])
        db.close()
        before = self.source.read_bytes()
        for verb in ('verify', 'backup', 'restore'):
            with self.subTest(verb=verb):
                output = self.directory / (verb + '.sqlite3')
                args = (verb, self.source) if verb == 'verify' else (verb, self.source, output)
                result = self.cli(*args)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('fictional-secret', result.stdout + result.stderr)
                self.assertFalse(output.exists())
                self.assertEqual(self.source.read_bytes(), before)

    def test_existing_output_and_sidecars_are_never_overwritten(self):
        self.journal().close()
        for suffix in ('', '-wal', '-shm', '-journal'):
            with self.subTest(suffix=suffix):
                existing = Path(str(self.copy) + suffix)
                existing.write_bytes(b'fictional existing file')
                for verb in ('backup', 'restore'):
                    self.assertNotEqual(self.cli(verb, self.source, self.copy).returncode, 0)
                    self.assertEqual(existing.read_bytes(), b'fictional existing file')
                existing.unlink()
        before = self.source.read_bytes()
        self.assertNotEqual(self.cli('backup', self.source, self.source).returncode, 0)
        # On a case-insensitive Mac volume this would become the active write-ahead log.
        reserved = self.directory / (self.source.name + '-WAL')
        self.assertNotEqual(self.cli('backup', self.source, reserved).returncode, 0)
        self.assertFalse(reserved.exists())
        alias = self.directory / 'hardlink.sqlite3'
        os.link(self.source, alias)
        self.assertNotEqual(self.cli('restore', self.source, alias).returncode, 0)
        self.assertEqual(self.source.read_bytes(), before)

    def test_restore_refuses_stale_shortcut_companion_and_preserves_it(self):
        self.journal().close()
        source_before = self.source.read_bytes()
        companion = Path(str(self.restored) + '.shortcut-sync')
        companion.mkdir()
        state = companion / 'state.json'
        state.write_text('fictional old receiver state')
        result = self.cli('restore', self.source, self.restored)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.restored.exists())
        self.assertEqual(state.read_text(), 'fictional old receiver state')
        self.assertEqual(self.source.read_bytes(), source_before)
        fresh = self.directory / 'fresh.sqlite3'
        self.success('restore', self.source, fresh)
        self.success('verify', fresh)
        self.assertEqual(state.read_text(), 'fictional old receiver state')

    def test_restore_refuses_dangling_shortcut_companion_symlink(self):
        self.journal().close()
        companion = Path(str(self.restored) + '.shortcut-sync')
        companion.symlink_to(self.directory / 'missing')
        result = self.cli('restore', self.source, self.restored)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.restored.exists())
        self.assertTrue(companion.is_symlink())

    def test_unsafe_paths_and_permissions_are_rejected(self):
        self.journal().close()
        os.chmod(self.source, 0o644)
        self.rejected(self.source)
        os.chmod(self.source, 0o600)
        link = self.directory / 'linked.sqlite3'
        link.symlink_to(self.source)
        self.rejected(link)
        linked_dir = self.directory / 'linked-dir'
        linked_dir.symlink_to(self.directory, target_is_directory=True)
        self.rejected(linked_dir / self.source.name)
        sidecar = Path(str(self.source) + '-wal')
        sidecar.symlink_to(self.source)
        self.rejected(self.source)
        sidecar.unlink()
        destination = linked_dir / 'new.sqlite3'
        self.assertNotEqual(self.cli('backup', self.source, destination).returncode, 0)
        self.assertFalse(destination.exists())
        nested = self.directory / 'nested'
        nested.mkdir()
        (nested / 'link').symlink_to(nested, target_is_directory=True)
        ambiguous = nested / 'link' / '..' / 'unexpected.sqlite3'
        self.assertNotEqual(self.cli('backup', self.source, ambiguous).returncode, 0)
        self.assertFalse((nested / 'unexpected.sqlite3').exists())
        self.assertFalse((self.directory / 'unexpected.sqlite3').exists())

    def test_missing_corrupt_schema_and_invalid_records_fail_without_disclosure(self):
        self.rejected(self.source)
        self.source.write_bytes(b'fictional-secret is not a database')
        os.chmod(self.source, 0o600)
        self.rejected(self.source)
        self.source.unlink()
        db = sqlite3.connect(self.source)
        os.chmod(self.source, 0o600)
        db.execute('CREATE TABLE other (data TEXT)')
        db.close()
        self.rejected(self.source)
        self.source.unlink()
        db = self.journal()
        for row in (('unknown', 1, 1, '{"fictional-secret":1}'),
                    ('today', 2, 1, '{"fictional-secret":1}'),
                    ('today', 1, 0, '{"fictional-secret":1}'),
                    ('today', 1, 1, b'{"fictional-secret":1}'),
                    ('today', 1, 1, '["fictional-secret"]'),
                    ('today', 1, 1, '{"fictional-secret":NaN}'),
                    ('today', 1, 1, '{"fictional-secret":')):
            with self.subTest(row=row):
                db.execute('DELETE FROM modules')
                db.execute('INSERT INTO modules VALUES (?, ?, ?, ?)', row)
                db.commit()
                self.rejected(self.source)
        db.close()


if __name__ == '__main__':
    unittest.main()
