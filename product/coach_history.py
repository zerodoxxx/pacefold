"""Calculate dated, privacy-limited evidence for Coach."""
from collections import defaultdict
from datetime import date, timedelta
import math
from statistics import mean, median

import coach_diagnostics
from coach_journal import journal_series, strength_summary


def _date(value, today):
    try:
        parsed = date.fromisoformat(value)
        return value if parsed.isoformat() == value and value <= today else None
    except (ValueError, TypeError):
        return None


def _number(value, low=0, high=float('inf')):
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def _rows(value):
    return value if isinstance(value, list) else []


def _group_start(day, group):
    value = date.fromisoformat(day)
    if group == 'week':
        return (value - timedelta(days=value.weekday())).isoformat()
    if group == 'month':
        return value.replace(day=1).isoformat()
    if group == 'year':
        return value.replace(month=1, day=1).isoformat()
    return day


def _fmt(value):
    return f'{value:.2f}'.rstrip('0').rstrip('.') if isinstance(value, float) else str(value)


def _days(count):
    return f'{count} recorded {"day" if count == 1 else "days"}'


def _bucket_end(start, group, limit):
    first = date.fromisoformat(start)
    if group == 'week':
        return min(first + timedelta(days=6), limit).isoformat()
    if group == 'month' and first.month < 12:
        next_start = first.replace(month=first.month + 1)
    elif first.year < 9999:
        next_start = first.replace(year=first.year + 1, month=1)
    else:
        return limit.isoformat()
    return min(next_start - timedelta(days=1), limit).isoformat()


def summarize(history, modules, plan, today):
    """Return (provider-safe summaries, local display evidence)."""
    if not _date(today, today):
        raise ValueError('Invalid today')
    history = history if isinstance(history, dict) else {}
    apple = history.get('apple') if isinstance(history.get('apple'), dict) else {}
    strong = history.get('strong') if isinstance(history.get('strong'), dict) else {}
    journals = journal_series(modules, today)
    metrics = plan['metrics']
    periods = plan['periods']
    exercise = plan.get('exercise', '').strip().casefold()
    sessions = []
    for row in _rows(strong.get('sessions')):
        if not isinstance(row, dict) or not isinstance(row.get('start'), str):
            continue
        day = _date(row['start'][:10], today)
        if not day:
            continue
        if exercise and not any(isinstance(s, dict) and isinstance(s.get('exercise'), str) and s['exercise'].strip().casefold() == exercise for s in _rows(row.get('sets'))):
            continue
        sessions.append((day, row))
    series = defaultdict(lambda: defaultdict(list))
    for day, _ in sessions:
        series['workouts'][day].append(1)
    for row in _rows(apple.get('sleep')):
        if isinstance(row, dict) and (day := _date(row.get('date'), today)) and _number(row.get('minutes'), 0, 1440):
            series['sleep'][day].append(row['minutes'])
    for day, value in journals.get('weight', {}).items():
        if _date(day, today) and _number(value, 0.01):
            series['weight'][day] = [value]
    mass = defaultdict(list)
    for row in _rows(apple.get('mass')):
        if not isinstance(row, dict) or not (day := _date(row.get('date'), today)) or not _number(row.get('value'), 0.01):
            continue
        unit = row.get('unit')
        if unit in ('kg', 'lb', 'lbs'):
            mass[day].append(row['value'] * (1 if unit == 'kg' else 0.45359237))
    for day, values in mass.items():
        if day not in series['weight'] and max(values) - min(values) <= 2:
            series['weight'][day].append(median(set(values)))
    for metric in ('waist', 'energy', 'nutrition', 'quit'):
        for day, value in journals.get(metric, {}).items():
            if _date(day, today):
                series[metric][day].append(value)

    # Select one device for all requested periods, favouring coverage in each.
    source_rows = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    for row in _rows(apple.get('steps')):
        if isinstance(row, dict) and (day := _date(row.get('date'), today)) and isinstance(row.get('source'), str) and row['source'] and _number(row.get('count'), 0, 200000):
            source_rows['steps'][row['source']][day].append(row['count'])
    vital_units = {'restingHR': 'count/min', 'hrvSDNN': 'ms', 'respiratoryRate': 'count/min', 'vo2max': 'mL/kg/min'}
    for row in _rows(apple.get('vitals')):
        if not isinstance(row, dict):
            continue
        metric = row.get('metric')
        if metric in vital_units and row.get('unit') == vital_units[metric] and (day := _date(row.get('date'), today)) and isinstance(row.get('source'), str) and row['source'] and _number(row.get('value'), 0):
            source_rows[metric][row['source']][day].append(row['value'])
    names = {}
    for metric, sources in source_rows.items():
        def score(name):
            days = sources[name]
            counts = [sum((not p['from'] or d >= p['from']) and (not p['to'] or d <= p['to']) for d in days) for p in periods]
            return (-sum(c > 0 for c in counts), -sum(counts), name)
        chosen = min(sources, key=score)
        names[metric] = chosen
        series[metric] = sources[chosen]

    shared, local, recorded_coverage = [], [], []
    invalid_period = False
    units = {'sleep': 'minutes', 'steps': 'steps', 'weight': 'kg', 'waist': 'cm', **vital_units}
    for metric in metrics:
        entries = series[metric]
        if metric == 'strength':
            entries = series['workouts']
        all_days = sorted(entries)
        for period_index, period in enumerate(periods, 1):
            if any(period[key] and not _date(period[key], today) for key in ('from', 'to')):
                invalid_period = True
                line = f'{metric}: invalid or future requested period.'
                shared.append(line)
                local.append(line)
                continue
            coverage_days = all_days
            if metric == 'strength':
                coverage_days = {day for day, row in sessions
                                 if any(isinstance(item, dict)
                                        and isinstance(item.get('exercise'), str)
                                        and item['exercise'].strip()
                                        and type(item.get('reps')) is int and item['reps'] > 0
                                        and _number(item.get('load')) and item['load'] > 0
                                        for item in _rows(row.get('sets')))}
            recorded_coverage.append({
                'metric': metric, 'period': period_index,
                'recorded_days': sum((not period['from'] or day >= period['from'])
                                     and (not period['to'] or day <= period['to'])
                                     for day in coverage_days),
            })
            start = period['from'] or (all_days[0] if all_days else '')
            end = period['to'] or (all_days[-1] if all_days else '')
            if not start or not end or start > end:
                line = f'{metric}: evidence unavailable for the requested period.'
                shared.append(line)
                local.append(line)
                continue
            selected = [d for d in all_days if start <= d <= end]
            group = plan['groupBy']
            if group != 'period' and selected:
                requested_group = group
                groups = sorted({_group_start(d, group) for d in selected})
                while len(groups) > 60 and group != 'year':
                    group = {'week': 'month', 'month': 'year'}[group]
                    groups = sorted({_group_start(d, group) for d in selected})
                buckets = [(key, [d for d in selected if _group_start(d, group) == key]) for key in groups]
                if len(buckets) > 60:
                    buckets = [('entire period', selected)]
                note = f'{metric} requested period {start} to {end}.'
                if group != requested_group or buckets[0][0] == 'entire period':
                    grouping = 'the entire period' if buckets[0][0] == 'entire period' else group
                    note += f' Grouping changed from {requested_group} to {grouping} to keep the series compact.'
                shared.append(note)
                local.append(note)
            else:
                buckets = [('period', selected)]
            for label, days in buckets:
                bucket_start, bucket_end = start, end
                if label not in ('period', 'entire period'):
                    bucket_start = max(start, label)
                    bucket_end = _bucket_end(label, group, date.fromisoformat(end))
                prefix = f'{metric} {bucket_start} to {bucket_end}'
                if metric == 'strength':
                    remote, displayed = strength_summary(
                        [row for _, row in sessions], modules, bucket_start, bucket_end,
                        plan.get('exercise', ''), limit=5 if group != 'period' else 40)
                    shared.extend(remote)
                    local.extend(displayed)
                    continue
                coverage = _days(len(days))
                if metric in names:
                    source = f' Source: {names[metric]}.'
                elif metric == 'sleep':
                    source = ' Source: Apple Health.'
                elif metric == 'weight':
                    origins = set()
                    if any(d in journals.get('weight', {}) for d in days):
                        origins.add('Journal')
                    if any(d not in journals.get('weight', {}) for d in days):
                        origins.add('Apple Health')
                    source = f' Source: {" and ".join(sorted(origins))}.' if origins else ''
                elif metric in ('waist', 'energy', 'nutrition', 'quit'):
                    source = ' Source: Journal.'
                else:
                    source = ''
                if not days:
                    result = f'{prefix}: unavailable, 0 recorded days.'
                    shared.append(result)
                    local.append(result + source)
                    continue
                if metric == 'workouts':
                    sessions_count = sum(len(entries[d]) for d in days)
                    label = 'session' if sessions_count == 1 else 'sessions'
                    result = f'{prefix}: {sessions_count} {label} on {coverage}. Missing records do not establish inactivity.'
                    shared.append(result)
                    local.append(result + ' Source: Strong.')
                    continue
                if metric == 'energy':
                    values = [entries[d][0] for d in days]
                    summary = ', '.join(f'{v} {_days(values.count(v))}' for v in ('Low', 'Steady', 'High'))
                elif metric == 'quit':
                    summary = ', '.join(f'{key} {sum(entries[d][0].get(key, 0) for d in days)}' for key in ('cravings', 'cigarettes', 'resisted'))
                    summary += ' (recorded events only, absence of a record does not establish no events)'
                elif metric == 'nutrition':
                    parts = []
                    for key, unit in (('kcal', 'kcal'), ('protein', 'g protein')):
                        values = [entries[d][0].get(key) for d in days if _number(entries[d][0].get(key))]
                        if values:
                            parts.append(f'median {_fmt(median(values))} {unit} across {_days(len(values))}')
                    complete = sum(entries[d][0].get('complete') is True for d in days)
                    summary = (', '.join(parts) or 'numeric totals unavailable') + f', {complete} complete {"day" if complete == 1 else "days"} of {len(days)} logged'
                else:
                    values = [median(entries[d]) for d in days]
                    unit = units.get(metric, '')
                    summary = f'median {_fmt(median(values))} {unit}, mean {_fmt(mean(values))} {unit}'.strip()
                    if metric in ('steps', 'sleep'):
                        summary += f', total {_fmt(sum(values))} {unit}'
                displayed = f'{prefix}: {summary}, {coverage}.'
                local.append(displayed + source)
                if len(days) < 2 and metric not in ('quit',):
                    shared.append(f'{prefix}: {coverage}; isolated measurement withheld.')
                else:
                    shared.append(displayed)
    coach_diagnostics.note(coverage=recorded_coverage)
    if invalid_period:
        coach_diagnostics.note(outcome='failed', error='invalid_input')
    elif recorded_coverage and all(item['recorded_days'] == 0 for item in recorded_coverage):
        coach_diagnostics.note(outcome='no_data')
    return shared, local
