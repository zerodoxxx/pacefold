"""Make and check explicit, local copies of the Pacefold SQLite journal."""

import argparse
from contextlib import closing
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import tempfile
import time


# Match serve.IDS. Journey is a read-only route with no journal record.
IDS = {'today', 'training', 'nutrition', 'quit', 'insights',
       'trends', 'coach', 'transfer'}
SIDECARS = ('-wal', '-shm', '-journal')
LIVE = Path(__file__).resolve().parent / 'live'
SCHEMA = ('create table modules (id text primary key, version integer not null, '
          'revision integer not null, data text not null)')


def checked_path(value):
    path = Path(value)
    if not path.is_absolute():
        path = Path.cwd() / path
    aliases = {Path('/var'): Path('/private/var'), Path('/tmp'): Path('/private/tmp')}
    current = Path(path.anchor)
    for part in path.parts[1:]:
        if part == '..' and not current.is_dir():
            raise ValueError('Invalid path')
        current = current / part
        canonical = Path(os.path.abspath(current))
        if current.is_symlink() and (canonical not in aliases or current.resolve() != aliases[canonical]):
            raise ValueError('Symlinks are not allowed')
    return Path(os.path.abspath(path))


def check_source(value):
    path = checked_path(value)
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('Source permissions are unsafe')
    for suffix in SIDECARS:
        sidecar = Path(str(path) + suffix)
        checked_path(sidecar)
        if sidecar.exists():
            info = sidecar.stat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError('Source companion permissions are unsafe')
    return path


def check_destination(value):
    path = checked_path(value)
    resolved = path.resolve()
    # A case-insensitive Mac volume treats -WAL and -wal as the same file.
    if (path.name.casefold().endswith(SIDECARS)
            or any(str(parent).casefold() == str(LIVE).casefold()
                   for parent in (resolved, *resolved.parents))):
        raise ValueError('Destination is not allowed')
    if not path.parent.is_dir():
        raise ValueError('Destination directory is missing')
    for suffix in ('', *SIDECARS, '.shortcut-sync'):
        candidate = Path(str(path) + suffix)
        checked_path(candidate)
        if os.path.lexists(candidate):
            raise ValueError('Destination or companion already exists')
    return path


def reject_constant(_value):
    raise ValueError('Invalid number')


def finite_float(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError('Invalid number')
    return number


def normalize_schema(sql):
    return re.sub(r'\s*([(),])\s*', r'\1', ' '.join(sql.lower().split()))


def validate(db):
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise ValueError('Integrity check failed')
    objects = db.execute("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").fetchall()
    expected = [('index', 'sqlite_autoindex_modules_1', 'modules', None),
                ('table', 'modules', 'modules', normalize_schema(SCHEMA))]
    normalized = [(kind, name, table, normalize_schema(sql) if sql else None)
                  for kind, name, table, sql in objects]
    if normalized != expected:
        raise ValueError('Unsupported journal schema')
    for name, version, revision, raw in db.execute('SELECT id, version, revision, data FROM modules'):
        if not isinstance(raw, str):
            raise ValueError('Unsupported journal record')
        data = json.loads(raw, parse_constant=reject_constant, parse_float=finite_float)
        if (name not in IDS or type(version) is not int or version != 1
                or type(revision) is not int or revision < 1 or not isinstance(data, dict)
                or ('version' in data and (type(data['version']) is not int
                    or data['version'] not in ((1, 2, 3) if name == 'transfer' else (1,))))):
            raise ValueError('Unsupported journal record')
        if name == 'transfer' and data.get('version') == 3:
            # Version 3 can include private workout details. Reject extra fields
            # and duplicate JSON keys before copying them to another journal.
            from phone_validation import _object, validate_transfer
            validate_transfer(json.loads(raw, object_pairs_hook=_object, parse_constant=reject_constant, parse_float=finite_float))


def source_db(path):
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=5)
    db.execute('PRAGMA trusted_schema=OFF')
    return db


def copy_journal(source, destination):
    # The private staging directory prevents disclosure and the link refuses replacement.
    with tempfile.TemporaryDirectory(prefix='.pacefold-backup-', dir=destination.parent) as directory:
        os.chmod(directory, 0o700)
        staging = Path(directory) / 'journal.sqlite3'
        fd = os.open(staging, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        with closing(source_db(source)) as original, closing(sqlite3.connect(staging)) as copied:
            original.execute('BEGIN')
            validate(original)
            deadline = time.monotonic() + 5
            previous_remaining = None

            def progress(_status, remaining, _total):
                nonlocal deadline, previous_remaining
                if remaining != previous_remaining:
                    deadline = time.monotonic() + 5
                    previous_remaining = remaining
                elif time.monotonic() > deadline:
                    raise TimeoutError('Journal is busy')

            original.backup(copied, pages=256, progress=progress, sleep=0.05)
            copied.execute('PRAGMA journal_mode=DELETE')
            validate(copied)
        check_destination(destination)
        os.link(staging, destination)


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise ValueError('Invalid command')


def main():
    os.umask(0o077)
    parser = SafeParser(description='Local journal copies contain plaintext. Protect each copy.')
    parser.add_argument('action', choices=('backup', 'verify', 'restore'))
    parser.add_argument('source')
    parser.add_argument('destination', nargs='?')
    try:
        args = parser.parse_args()
        if (args.action == 'verify') != (args.destination is None):
            raise ValueError('Invalid command')
        source = check_source(args.source)
        if args.action == 'verify':
            with closing(source_db(source)) as db:
                db.execute('BEGIN')
                validate(db)
        else:
            destination = check_destination(args.destination)
            copy_journal(source, destination)
        print('Completed. Journal copies contain plaintext. Protect each copy.')
        return 0
    except (OSError, ValueError, TypeError, sqlite3.Error, UnicodeError, RecursionError, OverflowError, TimeoutError):
        print('Could not complete the operation. Check the paths, permissions and journal.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
