"""Read dated journal fields and calculate bounded strength evidence."""
from collections import defaultdict
from datetime import date, datetime
import math
import re
from statistics import median

_MOVEMENTS = {
    'Legs': r'\b(squat|squats|lunge|lunges|leg press|leg curl|leg extension|calf raise|calf raises|romanian deadlift|deadlift|hip thrust|step up|step-up)\b',
    'Push': r'\b(bench press|chest press|overhead press|shoulder press|incline press|push up|push-up|pushup|dip|dips|chest fly|chest flye|lateral raise|triceps extension|tricep extension|triceps pushdown|tricep pushdown)\b',
    'Pull': r'\b(row|rows|pulldown|pull down|pull-down|pull up|pull-up|pullup|chin up|chin-up|chinup|biceps curl|bicep curl|face pull)\b',
}


def movement_group(name):
    if not isinstance(name, str):
        return None
    matches = [group for group, pattern in _MOVEMENTS.items() if re.search(pattern, name, re.I)]
    return matches[0] if len(matches) == 1 else None


def movement_summary(sessions, modules, periods, today):
    """Build grouped aggregates without sending exercise labels or isolated days."""
    if not 1 <= len(periods) <= 2:
        return []
    ranges = []
    valid_days = sorted(s['start'][:10] for s in sessions if isinstance(s, dict)
                        and isinstance(s.get('start'), str) and _day(s['start'][:10], today))
    for period in periods:
        start = period['from'] or (valid_days[0] if valid_days else '')
        end = period['to'] or (valid_days[-1] if valid_days else '')
        if not _day(start, today) or not _day(end, today) or start > end:
            return []
        ranges.append((start, end))
    ranges.sort()
    if len(ranges) == 2 and ranges[0][1] >= ranges[1][0]:
        return []
    prefs = _dict(_data(modules, 'training').get('preferences'))
    confirmations = prefs.get('units', []) if isinstance(prefs.get('units', []), list) else []
    grouped = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: defaultdict(list))))
    totals = {name: [defaultdict(int) for _ in ranges] for name in _MOVEMENTS}
    for session in sessions:
        if not isinstance(session, dict) or not isinstance(session.get('start'), str):
            continue
        stamp = session['start']
        day = stamp[:10]
        if not _day(day, today):
            continue
        for item in session.get('sets', []) if isinstance(session.get('sets'), list) else []:
            if not isinstance(item, dict) or not (group := movement_group(item.get('exercise'))):
                continue
            for index, (start, end) in enumerate(ranges):
                if not start <= day <= end:
                    continue
                totals[group][index][day] += 1
                reps, load, unit = item.get('reps'), item.get('load'), item.get('unit')
                if type(reps) is not int or reps <= 0 or not _number(load, True):
                    continue
                if unit in (None, ''):
                    matches = [c for c in confirmations if isinstance(c, dict) and c.get('exercise') == item['exercise']
                               and c.get('unit') in ('kg', 'lb') and isinstance(c.get('ranges'), list)
                               and any(isinstance(r, dict) and isinstance(r.get('from'), str)
                                       and isinstance(r.get('to'), str) and r['from'] <= day <= r['to']
                                       for r in c['ranges'])]
                    unit = matches[0]['unit'] if len(matches) == 1 else None
                if unit == 'lbs':
                    unit = 'lb'
                grouped[group][(item['exercise'], reps)][index][stamp].append((load, unit))
    lines = []
    for group in _MOVEMENTS:
        for (start, end), days in zip(ranges, totals[group]):
            span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
            prefix = f'{group} {start} to {end}'
            if len(days) < 2:
                lines.append(f'{prefix}: fewer than two recorded group days; numeric details withheld.')
            else:
                lines.append(f'{prefix}: {len(days)} recorded group days, {len(days)*7/span:.2f} group days per week, {sum(days.values())/len(days):.2f} recorded sets per group day. Mixed sessions can count in multiple groups.')
        if len(ranges) != 2:
            continue
        options = defaultdict(list)
        for (name, reps), periods_data in grouped[group].items():
            coverage = [len({stamp[:10] for stamp in periods_data[i]}) for i in range(2)]
            options[name].append((reps, coverage, periods_data))
        changes = []
        for name, choices in options.items():
            reps, coverage, data = sorted(choices, key=lambda x: (-min(x[1]), -sum(x[1]), x[0]))[0]
            units = {unit for per in data.values() for sets in per.values() for _, unit in sets}
            if min(coverage) < 2 or len(units) != 1 or not units <= {'kg', 'lb'}:
                continue
            values = [median(median(load for load, _ in sets) for sets in data[i].values()) for i in range(2)]
            changes.append((values[1] / values[0] - 1) * 100)
        if changes:
            amount = round(sum(changes) / len(changes), 2)
            lines.append(f'{group} average comparable lift change: {amount:g}% across {len(changes)} exercises, equally weighted, from {ranges[0][0]} to {ranges[0][1]} compared with {ranges[1][0]} to {ranges[1][1]}. Each compares matching repetitions and known units across at least two recorded days per period.')
        else:
            lines.append(f'{group} average comparable lift change unavailable; matching records or confirmed units are insufficient.')
    return lines


def _day(value, today):
    if not isinstance(value, str) or len(value) != 10:
        return False
    try:
        return date.fromisoformat(value).isoformat() == value and value <= today
    except ValueError:
        return False


def _number(value, positive=False):
    try:
        return type(value) in (int, float) and math.isfinite(value) and (value > 0 if positive else value >= 0)
    except OverflowError:
        return False


def _data(modules, name):
    if not isinstance(modules, dict):
        return {}
    wrapper = modules.get(name)
    value = wrapper.get('data') if isinstance(wrapper, dict) else None
    if not isinstance(value, dict):
        return {}
    version = value.get('version', 1)
    return value if type(version) is int and version in ((1, 2, 3) if name == 'transfer' else (1,)) else {}


def _dict(value):
    return value if isinstance(value, dict) else {}


def journal_series(modules, today):
    result = {key: {} for key in ('weight', 'waist', 'energy', 'nutrition', 'quit')}
    for day, entry in _dict(_data(modules, 'today').get('days')).items():
        if _day(day, today) and isinstance(entry, dict) and entry.get('energy') in ('Low', 'Steady', 'High'):
            result['energy'][day] = entry['energy']
    for day, value in _dict(_data(modules, 'training').get('waist')).items():
        if _day(day, today) and _number(value, True):
            result['waist'][day] = value
    for day, entry in _dict(_data(modules, 'nutrition').get('days')).items():
        if not _day(day, today) or not isinstance(entry, dict):
            continue
        if _number(entry.get('kg'), True):
            result['weight'][day] = entry['kg']
        foods = entry.get('foods')
        if not isinstance(foods, list) or not foods or type(entry.get('complete')) is not bool:
            continue
        values = []
        for food in foods:
            if not isinstance(food, dict) or not _number(food.get('quantity'), True) or not _number(food.get('kcal')) or not _number(food.get('proteinG')):
                break
            values.append((food['quantity'] * food['kcal'], food['quantity'] * food['proteinG']))
        else:
            kcal, protein = sum(x[0] for x in values), sum(x[1] for x in values)
            if _number(kcal) and _number(protein):
                result['nutrition'][day] = {'kcal': kcal, 'protein': protein, 'complete': entry['complete']}
    seen = set()
    for module in ('quit', 'transfer'):
        events = _data(modules, module).get('events', [])
        if not isinstance(events, list):
            continue
        for entry in events:
            if not isinstance(entry, dict) or not isinstance(entry.get('id'), str) or not entry['id'] or entry['id'] in seen:
                continue
            kind, stamp = entry.get('kind'), entry.get('at')
            count = entry.get('count', 1)
            if kind not in ('craving', 'smoked', 'resisted') or type(count) is not int or not 0 < count <= 9007199254740991 or not isinstance(stamp, str):
                continue
            try:
                dt = datetime.fromisoformat(stamp.replace('Z', '+00:00'))
                if dt.utcoffset() is None:
                    continue
                day = dt.astimezone().date().isoformat()
            except (ValueError, OverflowError, OSError):
                continue
            if not _day(day, today):
                continue
            seen.add(entry['id'])
            totals = result['quit'].setdefault(day, {'cravings': 0, 'cigarettes': 0, 'resisted': 0})
            totals[{'craving': 'cravings', 'smoked': 'cigarettes', 'resisted': 'resisted'}[kind]] += count
    check_ins = _data(modules, 'quit').get('smokeFreeDates', [])
    for day in check_ins if isinstance(check_ins, list) else []:
        if _day(day, today):
            result['quit'].setdefault(day, {'cravings': 0, 'cigarettes': 0, 'resisted': 0})
    return result


def strength_summary(sessions, modules, start, end, exercise, limit=40):
    if not isinstance(sessions, list) or not _day(start, end) or not _day(end, end):
        return [], []
    units = _data(modules, 'training').get('preferences', {})
    units = _dict(units).get('units', [])
    units = units if isinstance(units, list) else []
    grouped = defaultdict(lambda: defaultdict(list))
    names = set()
    for session in sessions:
        if not isinstance(session, dict) or not isinstance(session.get('start'), str):
            continue
        day = session['start'][:10]
        sets = session.get('sets')
        if not _day(day, '9999-12-31') or not isinstance(sets, list):
            continue
        for item in sets:
            if not isinstance(item, dict):
                continue
            name, reps, load = item.get('exercise'), item.get('reps'), item.get('load')
            if not isinstance(name, str) or not name.strip() or type(reps) is not int or reps <= 0 or not _number(load, True):
                continue
            names.add(name)
            if day < start or day > end or (exercise and name.casefold() != exercise.casefold()):
                continue
            unit = item.get('unit')
            if not unit:
                matches = [u for u in units if isinstance(u, dict) and u.get('exercise') == name and u.get('unit') in ('kg', 'lb') and isinstance(u.get('ranges'), list) and any(isinstance(r, dict) and isinstance(r.get('from'), str) and isinstance(r.get('to'), str) and r['from'] <= day <= r['to'] for r in u['ranges'])]
                unit = matches[0]['unit'] if len(matches) == 1 else None
            if unit == 'lbs':
                unit = 'lb'
            grouped[(name, reps)][session['start']].append((load, unit))
    all_names = sorted(names, key=lambda name: (name.casefold(), name))
    shared, local = [], []
    def rank(item):
        (name, reps), days = item
        day_count = len({stamp[:10] for stamp in days})
        all_units = {unit for sets in days.values() for _, unit in sets}
        comparable = day_count >= 2 and len(all_units) == 1 and all_units <= {'kg', 'lb'}
        return (-int(comparable), -day_count, name.casefold(), name, reps)

    ranked = sorted(grouped.items(), key=rank) if limit < 40 else sorted(grouped.items())
    for (name, reps), days in ranked[:limit]:
        number = all_names.index(name) + 1
        day_count = len({stamp[:10] for stamp in days})
        all_units = {unit for sets in days.values() for _, unit in sets}
        label = f'Lift {number}, {reps} repetitions, {start} to {end}, {day_count} recorded {"day" if day_count == 1 else "days"}'
        if day_count >= 2 and len(all_units) == 1 and all_units <= {'kg', 'lb'}:
            unit = next(iter(all_units))
            value = median(median(load for load, _ in sets) for sets in days.values())
            suffix = f'median session load {round(value, 2)} {unit}'
        else:
            suffix = 'comparable load unavailable due to insufficient days or unconfirmed or mixed units'
        shared.append(f'{label}: {suffix}.')
        local.append(f'{name} — {label}: {suffix}.')
    if len(grouped) > limit:
        shared.append('Additional lift groups were omitted. Ask about a specific exercise.')
        local.append(shared[-1])
    if not shared:
        shared.append(f'Strength evidence unavailable from {start} to {end}.')
        local.append(shared[0])
    return shared, local
