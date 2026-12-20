import csv
import math
from collections import Counter
from datetime import datetime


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
