import csv
import io
import math
import re
from collections import Counter
from datetime import date, datetime


def read_strong(path):
    issues = Counter()
    sessions = {}
    seen = set()
    rows = 0

    def number(value, integer=False):
        value = (value or '').strip()
        if not value:
            return None
        try:
            result = float(value)
            if not math.isfinite(result) or result < 0 or (integer and (result <= 0 or not result.is_integer())):
                raise ValueError
            return int(result) if integer else result
        except ValueError:
            issues['Invalid numeric values'] += 1
            return None

    try:
        with path.open(encoding='utf-8-sig', newline='') as source:
            reader = csv.DictReader(source, strict=True)
            required = {'Date', 'Workout Name', 'Exercise Name', 'Weight', 'Reps'}
            if not reader.fieldnames or not required.issubset(reader.fieldnames):
                raise ValueError('Missing required Strong CSV columns')
            for row in reader:
                rows += 1
                if None in row:
                    raise ValueError('Malformed Strong CSV row')
                start = (row['Date'] or '').strip()
                name = (row['Workout Name'] or '').strip()
                exercise = (row['Exercise Name'] or '').strip()
                try:
                    parsed = datetime.strptime(start, '%Y-%m-%d %H:%M:%S')
                    if parsed.strftime('%Y-%m-%d %H:%M:%S') != start or not name or not exercise:
                        raise ValueError
                except ValueError:
                    issues['Rows with invalid date or missing identity'] += 1
                    continue
                load = number(row['Weight'])
                reps = number(row['Reps'], integer=True)
                key = (start, name)
                signature = (key, exercise, row.get('Set Order'), row['Weight'], row['Reps'])
                if signature in seen:
                    issues['Repeated set entries'] += 1
                seen.add(signature)
                sessions.setdefault(key, []).append({'exercise': exercise, 'reps': reps, 'load': load})
    except (csv.Error, UnicodeError) as error:
        raise ValueError('Invalid Strong CSV') from error

    return {'rows': rows, 'sessions': [{'start': key[0], 'sets': sets}
                                      for key, sets in sorted(sessions.items(), key=lambda item: item[0][0])],
            'issues': dict(issues)}


def parse_shared_csv(raw):
    """Extract approved set details from a selected Strong export in memory."""
    if not isinstance(raw, bytes) or not raw or len(raw) > 2 * 1024 * 1024:
        raise ValueError('Invalid Strong export')

    def number(value, integer=False):
        value = (value or '').strip()
        if not value:
            return None
        if not re.fullmatch(r'\+?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?', value):
            raise ValueError('Invalid Strong export')
        try:
            result = float(value)
        except ValueError:
            raise ValueError('Invalid Strong export') from None
        if not math.isfinite(result) or result < 0 or result > 2 ** 53 - 1:
            raise ValueError('Invalid Strong export')
        if integer and (result <= 0 or not result.is_integer()):
            raise ValueError('Invalid Strong export')
        return int(result) if integer else result

    try:
        text = raw.decode('utf-8-sig')
        first = text.splitlines()[0]
        comma = next(csv.reader([first], delimiter=','))
        semicolon = next(csv.reader([first], delimiter=';'))
        required = {'Date', 'Workout Name', 'Exercise Name', 'Weight', 'Reps'}
        matches = [delimiter for delimiter, header in ((',', comma), (';', semicolon))
                   if required.issubset(header) and len(header) == len(set(header))]
        if len(matches) != 1:
            raise ValueError('Invalid Strong export')
        reader = csv.DictReader(io.StringIO(text, newline=''), delimiter=matches[0], strict=True)
        sessions = {}
        names = {}
        rows = 0
        for row in reader:
            rows += 1
            if rows > 20000 or None in row or any(value is None for value in row.values()):
                raise ValueError('Invalid Strong export')
            start = row['Date'].strip()
            name = row['Workout Name'].strip()
            exercise = row['Exercise Name'].strip()
            parsed = datetime.strptime(start, '%Y-%m-%d %H:%M:%S')
            if (parsed.strftime('%Y-%m-%d %H:%M:%S') != start or parsed.date() > date.today()
                    or not name or not exercise or len(exercise.encode('utf-8')) > 200
                    or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in exercise)):
                raise ValueError('Invalid Strong export')
            if start in names and names[start] != name:
                raise ValueError('Invalid Strong export')
            names[start] = name
            sets = sessions.setdefault(start, [])
            if len(sets) >= 1000:
                raise ValueError('Invalid Strong export')
            sets.append({'exercise': exercise, 'reps': number(row['Reps'], True), 'load': number(row['Weight'])})
        if not sessions:
            raise ValueError('Invalid Strong export')
        return {'version': 3, 'days': [], 'events': [], 'strongSessions': [
            {'start': start, 'sets': sets} for start, sets in sorted(sessions.items())]}
    except (UnicodeError, csv.Error, IndexError, TypeError, ValueError):
        raise ValueError('Invalid Strong export') from None
