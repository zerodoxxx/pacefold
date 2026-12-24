"""Validate a phone transfer before accepting it into the sync inbox."""
from datetime import date, datetime
import json
import math
import re
from pathlib import Path

LIMIT = 2 * 1024 * 1024
MAX_INTEGER = 2 ** 53 - 1
EXTRA_FIELDS = {'restingHeartRateBpm', 'hrvSDNNMs', 'activeEnergyKcal', 'weightKg'}
DAY_FIELDS = {'date', 'sleepMinutes', 'steps', 'workouts'}
EVENT_FIELDS = {'id', 'at', 'kind', 'trigger', 'intensity', 'count'}
UUID = re.compile(r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$')
TIMESTAMP = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$')
DATE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate field')
        result[key] = value
    return result


def _reject_constant(_value):
    raise ValueError('Invalid number')


def _integer(value, minimum, maximum=MAX_INTEGER):
    return type(value) is int and minimum <= value <= maximum


def _number(value, positive=False):
    return (type(value) in (int, float) and
            (type(value) is float or abs(value) <= MAX_INTEGER) and math.isfinite(value) and
            (value > 0 if positive else value >= 0))


def _date(value):
    if not isinstance(value, str) or not DATE.fullmatch(value):
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _timestamp(value):
    if not isinstance(value, str) or not TIMESTAMP.fullmatch(value):
        return False
    try:
        datetime.fromisoformat(value.replace('Z', '+00:00'))
        return True
    except ValueError:
        return False


def _load_catalog():
    # Existing v1 and v2 journals remain readable without the optional catalog.
    try:
        path = Path(__file__).resolve().parent / 'live/transfer/metrics.json'
        with path.open(encoding='utf-8') as source:
            catalog = json.load(source, object_pairs_hook=_object)
        if not isinstance(catalog, dict) or not catalog:
            raise ValueError('Invalid metric catalog')
        return catalog
    except (OSError, UnicodeError, ValueError, TypeError):
        return None


_METRICS = _load_catalog()


def _session_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', value):
        return False
    try:
        return datetime.strptime(value, '%Y-%m-%d %H:%M:%S').strftime('%Y-%m-%d %H:%M:%S') == value
    except ValueError:
        return False


def validate_transfer(data):
    """Validate saved transfer data, including an empty saved journal."""
    try:
        if (type(data) is not dict or type(data.get('version')) is not int
                or data['version'] not in (1, 2, 3)
                or not {'version', 'days', 'events'} <= set(data)
                or set(data) - ({'version', 'days', 'events', 'strongSessions'} if data['version'] == 3 else {'version', 'days', 'events'})
                or type(data['days']) is not list or type(data['events']) is not list):
            raise ValueError('Invalid transfer')
        catalog = _METRICS if data['version'] == 3 else None
        if data['version'] == 3 and catalog is None:
            raise ValueError('Metric catalog unavailable')
        days = {}
        for day in data['days']:
            fields = ({'date'} | set(catalog)) if catalog is not None else DAY_FIELDS | (EXTRA_FIELDS if data['version'] == 2 else set())
            if type(day) is not dict or not set(day) <= fields or not _date(day.get('date')):
                raise ValueError('Invalid day')
            if catalog is not None:
                for field in set(day) - {'date'}:
                    spec, value = catalog[field], day[field]
                    if not isinstance(spec, dict) or type(spec.get('integer')) is not bool or type(spec.get('positive')) is not bool:
                        raise ValueError('Invalid metric catalog')
                    maximum = spec.get('max')
                    if maximum is None:
                        maximum = MAX_INTEGER
                    if (type(maximum) not in (int, float) or not math.isfinite(maximum) or maximum < 0
                            or not (_integer(value, 1 if spec['positive'] else 0, maximum) if spec['integer'] else
                                    _number(value, spec['positive']) and value <= maximum)):
                        raise ValueError('Invalid measurement')
            else:
                for field in ('sleepMinutes', 'steps', 'workouts'):
                    if field in day and not _integer(day[field], 0, 1440 if field == 'sleepMinutes' else MAX_INTEGER):
                        raise ValueError('Invalid measurement')
                for field in EXTRA_FIELDS:
                    if field in day and not _number(day[field], field in ('restingHeartRateBpm', 'weightKg')):
                        raise ValueError('Invalid measurement')
            previous = days.setdefault(day['date'], {})
            for field, value in day.items():
                if field in previous and previous[field] != value:
                    raise ValueError('Conflicting day')
                previous[field] = value
        events = {}
        for event in data['events']:
            if (type(event) is not dict or not set(event) <= EVENT_FIELDS
                    or not isinstance(event.get('id'), str) or not UUID.fullmatch(event['id'])
                    or not _timestamp(event.get('at')) or event.get('kind') not in ('craving', 'resisted', 'smoked')
                    or ('trigger' in event and not isinstance(event['trigger'], str))
                    or ('intensity' in event and not _integer(event['intensity'], 1, 10))
                    or ('count' in event and not _integer(event['count'], 1))):
                raise ValueError('Invalid event')
            key = event['id'].lower()
            normalized = {**event, 'id': key}
            if key in events and events[key] != normalized:
                raise ValueError('Conflicting event')
            events[key] = normalized
        if data['version'] == 3:
            sessions = data.get('strongSessions', [])
            if type(sessions) is not list:
                raise ValueError('Invalid sessions')
            starts = set()
            for session in sessions:
                if (type(session) is not dict or set(session) != {'start', 'sets'}
                        or not _session_date(session['start']) or session['start'] in starts
                        or type(session['sets']) is not list or not session['sets']):
                    raise ValueError('Invalid session')
                starts.add(session['start'])
                for item in session['sets']:
                    if type(item) is not dict or set(item) != {'exercise', 'reps', 'load'}:
                        raise ValueError('Invalid set')
                    exercise, reps, load = item['exercise'], item['reps'], item['load']
                    if (not isinstance(exercise, str) or not exercise or exercise != exercise.strip()
                            or len(exercise.encode('utf-8')) > 200
                            or any(ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in exercise)
                            or (reps is not None and not _integer(reps, 1))
                            or (load is not None and (not _number(load) or load > MAX_INTEGER))):
                        raise ValueError('Invalid set')
        return data
    except (UnicodeError, RecursionError, OverflowError, TypeError, KeyError) as error:
        raise ValueError('Invalid transfer') from error


def validate_upload(raw):
    if not isinstance(raw, bytes) or len(raw) > LIMIT:
        raise ValueError('Invalid upload')
    try:
        data = validate_transfer(json.loads(raw.decode('utf-8'), object_pairs_hook=_object, parse_constant=_reject_constant))
        if not (data['days'] or data['events'] or data.get('strongSessions')):
            raise ValueError('Invalid transfer')
        return data
    except (UnicodeError, json.JSONDecodeError, RecursionError, OverflowError, TypeError) as error:
        raise ValueError('Invalid upload') from error
