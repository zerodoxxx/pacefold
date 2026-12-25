"""Read a local Apple Health export without retaining the XML tree."""

from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta
import math
from pathlib import Path
import re
from xml.parsers import expat

SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis'
STEPS = 'HKQuantityTypeIdentifierStepCount'
MASS = 'HKQuantityTypeIdentifierBodyMass'
VITALS = {
    'HKQuantityTypeIdentifierRestingHeartRate': ('restingHR', 'count/min', {'count/min'}),
    'HKQuantityTypeIdentifierHeartRateVariabilitySDNN': ('hrvSDNN', 'ms', {'ms'}),
    'HKQuantityTypeIdentifierRespiratoryRate': ('respiratoryRate', 'count/min', {'count/min'}),
    'HKQuantityTypeIdentifierVO2Max': ('vo2max', 'mL/kg/min', {
        'mL/min·kg', 'ml/min·kg', 'mL/kg/min', 'mL/(kg*min)',
    }),
}
ASLEEP = {
    'HKCategoryValueSleepAnalysisAsleep',
    'HKCategoryValueSleepAnalysisAsleepUnspecified',
    'HKCategoryValueSleepAnalysisAsleepCore',
    'HKCategoryValueSleepAnalysisAsleepDeep',
    'HKCategoryValueSleepAnalysisAsleepREM',
}


def _timestamp(value):
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError('missing time zone')
    return parsed


def _day(value):
    try:
        return date.fromisoformat(value[:10]).isoformat()
    except (ValueError, TypeError):
        return None


def _finite(value):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError('not finite')
    return result


def _coverage(table, key, day):
    item = table.setdefault(key, {'count': 0, 'first': None, 'last': None})
    item['count'] += 1
    if day is not None:
        if item['first'] is None or day < item['first']:
            item['first'] = day
        if item['last'] is None or day > item['last']:
            item['last'] = day


def _sleep_segments(start, end, groups):
    # Endpoints are absolute instants. The 18:00 boundaries use the start offset.
    end = end.astimezone(start.tzinfo)
    while start < end:
        cutoff = datetime.combine(start.date(), time(18), start.tzinfo)
        if start >= cutoff:
            cutoff += timedelta(days=1)
        stop = min(end, cutoff)
        groups[cutoff.date().isoformat()].append((start.timestamp(), stop.timestamp()))
        start = stop


def _union_minutes(intervals):
    intervals.sort()
    start, end = intervals[0]
    seconds = 0.0
    for next_start, next_end in intervals[1:]:
        if next_start <= end:
            end = max(end, next_end)
        else:
            seconds += end - start
            start, end = next_start, next_end
    return (seconds + end - start) / 60


def read_apple(path: Path, *, export_date_out=None):
    inventory, sources = {}, {}
    sleep = defaultdict(list)
    steps = defaultdict(list)
    mass = []
    vitals = defaultdict(set)
    issues = Counter()
    records = 0
    export_markers = []
    depth = 0
    root_seen = False
    parser = expat.ParserCreate()

    def reject(*_args):
        raise ValueError('XML entity declarations and external documents are not supported')

    def doctype(_name, system_id, public_id, _internal):
        if system_id is not None or public_id is not None:
            reject()

    def start_element(name, attributes):
        nonlocal depth, records, root_seen
        depth += 1
        if depth == 1:
            if name != 'HealthData':
                raise ValueError('Expected a HealthData root')
            root_seen = True
        if depth == 2 and name == 'ExportDate' and len(export_markers) < 2:
            export_markers.append(attributes.get('value', ''))
        if depth != 2 or name != 'Record':
            return
        records += 1
        kind = attributes.get('type', '')
        unit = attributes.get('unit', '')
        source = attributes.get('sourceName', '')
        day = _day(attributes.get('startDate', ''))
        _coverage(inventory, (kind, unit), day)
        _coverage(sources, source or '(unknown source)', day)
        if kind in VITALS:
            metric, canonical_unit, units = VITALS[kind]
            try:
                start = _timestamp(attributes.get('startDate', ''))
                end = _timestamp(attributes.get('endDate', ''))
                value = _finite(attributes.get('value', ''))
                if not source.strip() or unit not in units or end < start or value <= 0:
                    return
                vitals[(start.date().isoformat(), metric, source, canonical_unit)].add((start, end, value))
            except (ValueError, TypeError, OverflowError, OSError):
                pass
            return
        if kind not in (SLEEP, STEPS, MASS):
            return
        if kind == SLEEP and attributes.get('value') not in ASLEEP:
            return
        try:
            start = _timestamp(attributes.get('startDate', ''))
            if kind == MASS:
                value = _finite(attributes.get('value', ''))
                if value <= 0 or not unit:
                    raise ValueError('invalid mass')
                mass.append((start.timestamp(), {'date': start.date().isoformat(), 'value': value, 'unit': unit}))
                return
            end = _timestamp(attributes.get('endDate', ''))
            if end <= start:
                raise ValueError('invalid interval')
            if kind == SLEEP:
                _sleep_segments(start, end, sleep)
            else:
                value = _finite(attributes.get('value', ''))
                if value < 0 or unit != 'count' or not source:
                    raise ValueError('invalid steps')
                steps[(source, start.date().isoformat())].append((start.timestamp(), end.timestamp(), value))
        except (ValueError, TypeError, OverflowError, OSError):
            issues['Invalid or unsupported measurement records'] += 1

    def end_element(_name):
        nonlocal depth
        depth -= 1

    parser.StartElementHandler = start_element
    parser.EndElementHandler = end_element
    parser.StartDoctypeDeclHandler = doctype
    parser.EntityDeclHandler = reject
    parser.ExternalEntityRefHandler = reject
    try:
        with path.open('rb') as source_file:
            while chunk := source_file.read(1024 * 1024):
                parser.Parse(chunk, False)
            parser.Parse(b'', True)
    except expat.ExpatError as error:
        raise ValueError('Malformed Apple Health XML') from error
    if not root_seen:
        raise ValueError('Expected a HealthData root')

    # Detect overlaps across start days as well as within each day. The
    # interval with the latest end is sufficient to mark each affected day.
    by_source = defaultdict(list)
    unique_days = {}
    for (source, day), intervals in sorted(steps.items()):
        for interval in intervals:
            key = (source, *interval)
            if key in unique_days:
                issues['Duplicate step records'] += 1
                continue
            unique_days[key] = day
            by_source[source].append((*interval, day))

    conflicts = set()
    for source, intervals in by_source.items():
        latest_end = float('-inf')
        latest_day = None
        for start, end, _value, day in sorted(intervals):
            if start < latest_end:
                conflicts.add((source, day))
                conflicts.add((source, latest_day))
            if end > latest_end:
                latest_end = end
                latest_day = day
    issues['Step source-days omitted for overlapping records'] = len(conflicts)

    totals = defaultdict(float)
    for (source, _start, _end, value), day in unique_days.items():
        if (source, day) not in conflicts:
            totals[(source, day)] += value
    daily_steps = [
        {'source': source, 'date': day, 'count': count}
        for (source, day), count in sorted(totals.items(), key=lambda item: (item[0][1], item[0][0]))
    ]
    daily_vitals = []
    for (day, metric, source, unit), samples in sorted(vitals.items()):
        values = sorted(sample[2] for sample in samples)
        middle = len(values) // 2
        value = values[middle] if len(values) % 2 else values[middle - 1] + (values[middle] - values[middle - 1]) / 2
        daily_vitals.append({'date': day, 'metric': metric, 'source': source, 'value': value, 'unit': unit})
    result = {
        'records': records,
        'inventory': [{'type': kind, 'unit': unit, **details} for (kind, unit), details in sorted(inventory.items())],
        'sources': [{'name': name, **details} for name, details in sorted(sources.items())],
        'sleep': [{'date': day, 'minutes': _union_minutes(intervals)} for day, intervals in sorted(sleep.items())],
        'steps': daily_steps,
        'mass': [item for _timestamp_value, item in sorted(mass, key=lambda item: item[0])],
        'vitals': daily_vitals,
        'issues': dict(sorted(issues.items())),
    }
    if export_date_out is not None and len(export_markers) == 1 and any(
            result[key] for key in ('sleep', 'steps', 'mass', 'vitals')):
        marker = export_markers[0]
        if re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}', marker):
            try:
                exported = _timestamp(marker).date()
                if date.min < exported <= date.today():
                    export_date_out.append(exported.isoformat())
            except (ValueError, TypeError, OverflowError):
                pass
    return result
