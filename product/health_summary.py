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
# Bound expansion of long intervals using the shortest valid sleep input line.
_SLEEP_SEGMENT_LIMIT = _LIMIT // len(b'sleep|rem|20200101T00+00|20200101T01+00\n')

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


def _measurement(parts, readings, unavailable):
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
        return 1
    number *= multiplier
    if not math.isfinite(number) or number > _SAFE or (metric['positive'] and number <= 0):
        raise ValueError('Invalid measurement')
    if metric['max'] is not None and number > metric['max']:
        raise ValueError('Invalid measurement')
    if metric['integer'] and not number.is_integer():
        raise ValueError('Invalid measurement')
    readings[field].append(number)
    return 0


def _summarize(day, readings, unavailable, sleep):
    result = {'date': day.isoformat()}
    skipped = 0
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
    return result, skipped


def _date(value):
    if not _DATE.fullmatch(value):
        raise ValueError('Invalid health date')
    day = date.fromisoformat(value)
    if day.isoformat() != value or day > date.today():
        raise ValueError('Invalid health date')
    return day


def _lines(raw):
    if not isinstance(raw, bytes) or len(raw) > _LIMIT:
        raise ValueError('Invalid health summary')
    return raw.decode('utf-8-sig').splitlines()


def _sleep_interval(parts):
    if len(parts) != 4:
        raise ValueError('Invalid sleep interval')
    start, end = _instant(parts[2]), _instant(parts[3])
    if end <= start:
        raise ValueError('Invalid sleep interval')
    return start, end


def parse_health(raw):
    try:
        lines = _lines(raw)
        if len(lines) < 3 or lines[0] != 'Pacefold Health 1':
            raise ValueError('Invalid health header')
        day = _date(lines[1])
        start_window, end_window = _local_boundary(day - timedelta(days=1)), _local_boundary(day)
        readings, sleep = defaultdict(list), defaultdict(list)
        unavailable = set()
        skipped = 0
        for line in lines[2:]:
            if not line:
                continue
            parts = line.split('|')
            if parts[0] == 'sleep':
                start, end = _sleep_interval(parts)
                if parts[1] not in _ASLEEP | {'awake'}:
                    skipped += 1
                    continue
                left, right = max(start, start_window), min(end, end_window)
                if right > left:
                    sleep[parts[1]].append((left, right))
            else:
                skipped += _measurement(parts, readings, unavailable)
        result, count = _summarize(day, readings, unavailable, sleep)
        if len(result) == 1:
            raise ValueError('No supported measurements')
        return {'version': 3, 'days': [result], 'events': []}, skipped + count
    except (UnicodeError, OverflowError, OSError) as exc:
        raise ValueError('Invalid health summary') from exc


def parse_health_v2(raw):
    try:
        lines = _lines(raw)
        if len(lines) < 5 or lines[0] != 'Pacefold Health 2' or lines[1] not in ('health', 'activity'):
            raise ValueError('Invalid health header')
        preset = lines[1]
        first, last = _date(lines[2]), _date(lines[3])
        if last < first:
            raise ValueError('Invalid health date')
        readings = defaultdict(lambda: defaultdict(list))
        unavailable = defaultdict(set)
        sleep = defaultdict(lambda: defaultdict(list))
        skipped = segments = 0
        for line in lines[4:]:
            if not line:
                continue
            parts = line.split('|')
            if parts[0] != 'sleep':
                if len(parts) != 4:
                    raise ValueError('Invalid measurement')
                day = _date(parts[1])
                if not first <= day <= last:
                    raise ValueError('Invalid measurement date')
                skipped += _measurement((parts[0], parts[2], parts[3]), readings[day], unavailable[day])
                continue
            start, end = _sleep_interval(parts)
            if parts[1] not in _ASLEEP | {'awake'}:
                skipped += 1
                continue
            start = max(start, _local_boundary(first - timedelta(days=1)))
            end = min(end, _local_boundary(last))
            if end <= start:
                continue
            start_local = datetime.fromtimestamp(start)
            end_local = datetime.fromtimestamp(end)
            start_day = start_local.date() + timedelta(days=start_local.time() >= time(18))
            end_day = end_local.date() + timedelta(days=end_local.time() > time(18))
            start_day, end_day = max(first, start_day), min(last, end_day)
            segments += (end_day - start_day).days + 1
            if segments > _SLEEP_SEGMENT_LIMIT:
                raise ValueError('Health summary too complex')
            day = start_day
            while day <= end_day:
                left = max(start, _local_boundary(day - timedelta(days=1)))
                right = min(end, _local_boundary(day))
                if right > left:
                    sleep[day][parts[1]].append((left, right))
                if day == end_day:
                    break
                day += timedelta(days=1)
        results = []
        for day in sorted(readings.keys() | sleep.keys()):
            result, count = _summarize(day, readings[day], unavailable[day], sleep[day])
            skipped += count
            if len(result) > 1:
                results.append(result)
        if not results:
            raise ValueError('No supported measurements')
        return {'version': 3, 'days': results, 'events': []}, skipped, preset, first.isoformat(), last.isoformat()
    except (UnicodeError, OverflowError, OSError) as exc:
        raise ValueError('Invalid health summary') from exc
