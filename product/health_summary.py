"""Convert explicitly bounded phone measurements to private daily summaries."""
from collections import defaultdict
from datetime import date, datetime, time, timedelta
import json
import math
from pathlib import Path
import re
import statistics
import time as clock

METRICS = json.loads((Path(__file__).parent / 'live/transfer/metrics.json').read_text(encoding='utf-8'))
_LIMIT = 256 * 1024
_NUMBER = re.compile(r'(?:0|[1-9][0-9]*)(?:\.[0-9]+)?\Z')
_DATE = re.compile(r'\d{4}-\d{2}-\d{2}\Z')
_SAFE = 2 ** 53 - 1
_ASLEEP = {'core', 'deep', 'rem', 'unspecified'}
_STAGE_FIELDS = {'core': 'sleepCoreMinutes', 'deep': 'sleepDeepMinutes',
                 'rem': 'sleepREMMinutes', 'awake': 'sleepAwakeMinutes'}

# Convert only unambiguous units. Unrecognized units are unavailable, not zero.
_UNITS = {
    'count': {'count': 1},
    'kcal': {'kcal': 1, 'Cal': 1, 'Calories': 1, 'kJ': 1 / 4.184},
    'bpm': {'bpm': 1, 'count/min': 1, 'beats/min': 1},
    'breaths/min': {'breaths/min': 1, 'count/min': 1},
    'ms': {'ms': 1, 's': 1000},
    'kg': {'kg': 1, 'g': .001, 'lb': .45359237},
    'km': {'km': 1, 'm': .001, 'mi': 1.609344},
    'm': {'m': 1, 'km': 1000},
    'cm': {'cm': 1, 'm': 100},
    'g': {'g': 1, 'mg': .001},
    'mg': {'mg': 1, 'g': 1000},
    'mL': {'mL': 1, 'L': 1000},
    'min': {'min': 1, 's': 1 / 60},
    '%': {'%': 1},
    'ml/kg/min': {'ml/kg/min': 1, 'mL/kg/min': 1},
}


def _instant(value):
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.utcoffset() is None:
            raise ValueError('Offset required')
        return parsed.timestamp()
    except (ValueError, OverflowError, OSError) as exc:
        raise ValueError('Invalid sleep interval') from exc


def _union(intervals):
    if not intervals:
        return 0.0
    intervals = sorted(intervals)
    start, end = intervals[0]
    total = 0.0
    for left, right in intervals[1:]:
        if left <= end:
            end = max(end, right)
        else:
            total += end - start
            start, end = left, right
    return total + end - start


def _overlap(first, second):
    """Check sorted intervals without counting touching endpoints as overlap."""
    i = j = 0
    while i < len(first) and j < len(second):
        left, right = first[i]
        other_left, other_right = second[j]
        if left < other_right and other_left < right:
            return True
        if right <= other_right:
            i += 1
        else:
            j += 1
    return False


def _local_boundary(day):
    # mktime applies the local zone rules at that date, including DST transitions.
    return clock.mktime(datetime.combine(day, time(18)).timetuple())


def parse_health(raw):
    if not isinstance(raw, bytes) or len(raw) > _LIMIT:
        raise ValueError('Invalid health summary')
    try:
        lines = raw.decode('utf-8-sig').splitlines()
        if len(lines) < 3 or lines[0] != 'Pacefold Health 1' or not _DATE.fullmatch(lines[1]):
            raise ValueError('Invalid health header')
        day = date.fromisoformat(lines[1])
        if day.isoformat() != lines[1] or day > date.today():
            raise ValueError('Invalid health date')
        start_window, end_window = _local_boundary(day - timedelta(days=1)), _local_boundary(day)
        readings = defaultdict(list)
        sleep = defaultdict(list)
        unavailable = set()
        skipped = 0
        for line in lines[2:]:
            if not line:
                continue
            parts = line.split('|')
            if parts[0] == 'sleep':
                if len(parts) != 4:
                    raise ValueError('Invalid sleep interval')
                start, end = _instant(parts[2]), _instant(parts[3])
                if end <= start:
                    raise ValueError('Invalid sleep interval')
                if parts[1] not in _ASLEEP | {'awake'}:
                    skipped += 1
                    continue
                left, right = max(start, start_window), min(end, end_window)
                if right > left:
                    sleep[parts[1]].append((left, right))
                continue
            if len(parts) != 3 or parts[0] not in METRICS:
                raise ValueError('Invalid measurement')
            field, value, unit = parts
            metric = METRICS[field]
            if metric['kind'] not in ('total', 'median') or not _NUMBER.fullmatch(value):
                raise ValueError('Invalid measurement')
            number = float(value)
            if not math.isfinite(number) or number > _SAFE:
                raise ValueError('Invalid measurement')
            multiplier = _UNITS.get(metric['unit'], {}).get(unit)
            if field == 'steps' and unit in ('', 'step', 'steps'):
                multiplier = 1
            elif field == 'flightsClimbed' and unit in ('flight', 'flights'):
                multiplier = 1
            if multiplier is None:
                unavailable.add(field)
                skipped += 1
                continue
            number *= multiplier
            if not math.isfinite(number) or number > _SAFE or (metric['positive'] and number <= 0):
                raise ValueError('Invalid measurement')
            if metric['max'] is not None and number > metric['max']:
                raise ValueError('Invalid measurement')
            if metric['integer'] and not number.is_integer():
                raise ValueError('Invalid measurement')
            readings[field].append(number)
        result = {'date': day.isoformat()}
        for field, values in readings.items():
            metric = METRICS[field]
            if field in unavailable:
                continue
            if metric['kind'] == 'total' and len(values) != 1:
                skipped += 1
                continue
            if field == 'weightKg':
                values = sorted(set(values))
                if max(values) - min(values) > 2:
                    skipped += 1
                    continue
            value = values[0] if metric['kind'] == 'total' else statistics.median(values)
            result[field] = int(value) if metric['integer'] else value
        asleep = [interval for kind in _ASLEEP for interval in sleep[kind]]
        if asleep:
            minutes = int(_union(asleep) // 60)
            if minutes <= 1440:
                result['sleepMinutes'] = minutes
            else:
                skipped += 1
        # Overlapping different stages cannot be assigned honestly.
        conflicts = set()
        stages = ('core', 'deep', 'rem', 'unspecified', 'awake')
        ordered = {stage: sorted(sleep[stage]) for stage in stages}
        for index, stage in enumerate(stages):
            for other in stages[index + 1:]:
                if _overlap(ordered[stage], ordered[other]):
                    conflicts.update((stage, other))
        for stage, field in _STAGE_FIELDS.items():
            if sleep[stage] and stage not in conflicts:
                minutes = int(_union(sleep[stage]) // 60)
                if minutes <= 1440:
                    result[field] = minutes
                else:
                    skipped += 1
            elif stage in conflicts:
                skipped += 1
        if len(result) == 1:
            raise ValueError('No supported measurements')
        return {'version': 3, 'days': [result], 'events': []}, skipped
    except (UnicodeError, OverflowError, OSError) as exc:
        raise ValueError('Invalid health summary') from exc
