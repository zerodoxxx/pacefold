"""Offer a bounded, explicitly confirmed nutrition estimate through approved providers."""
import http.client
import json
import math
import os

import codex_cli

_MODEL = 'gpt-6.3-astra'
_LIMIT = 256 * 1024
_FIELDS = frozenset(('ageYears', 'sex', 'heightCm', 'weightKg', 'activity', 'goal',
                     'targetKg', 'completeDays', 'meanKcal', 'meanProteinG',
                     'weightDays', 'kgPerWeek', 'maintenanceKcal'))
_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {
        'status': {'type': 'string', 'enum': ['ok', 'refused']},
        'kcal': {'type': ['integer', 'null']},
        'proteinG': {'type': ['integer', 'null']},
        'rationale': {'type': 'string'},
    }, 'required': ['status', 'kcal', 'proteinG', 'rationale'],
}
_INSTRUCTIONS = (
    'Provide a cautious, non-medical adult daily calorie and protein starting estimate '
    'based on the structured inputs. Values are estimates, not diagnoses. '
    'Do not prescribe extreme intake, rapid weight changes, medication, supplements, '
    'or treatment. Respect the selected goal and indicate uncertainty. Recorded averages '
    'span the 28 days ending yesterday. Mean calories and protein include completed '
    'food days only, may be partial, and are not necessarily maintenance. kgPerWeek '
    'describes recorded weight trend. Never infer missing values. '
    'If the inputs do not support a safe general estimate, set status to refused and '
    'both numbers to null. Give one or two concise sentences explaining relevant '
    'inputs and uncertainty.'
)


class ProviderUnavailable(RuntimeError):
    pass


def _number(value, low, high, *, integer=False):
    return (type(value) in (int, float) and low <= value <= high
            and math.isfinite(value) and (not integer or type(value) is int))


def _validate(payload):
    if not isinstance(payload, dict) or set(payload) != {'confirmed', 'summary'} or payload['confirmed'] is not True:
        raise ValueError('Invalid input')
    item = payload['summary']
    if not isinstance(item, dict) or set(item) != _FIELDS:
        raise ValueError('Invalid input')
    for key, lo, hi, integer in (('ageYears', 18, 100, True), ('heightCm', 120, 230, False),
                                 ('weightKg', 35, 300, False), ('completeDays', 0, 28, True),
                                 ('weightDays', 0, 28, True)):
        if not _number(item[key], lo, hi, integer=integer):
            raise ValueError('Invalid input')
    if item['sex'] not in ('female', 'male') or item['activity'] not in ('sedentary', 'light', 'moderate', 'high') or item['goal'] not in ('maintain', 'lose', 'gain', 'muscle'):
        raise ValueError('Invalid input')
    for key, lo, hi in (('targetKg', 35, 300), ('meanKcal', 0, 10000), ('meanProteinG', 0, 1000),
                        ('kgPerWeek', -10, 10), ('maintenanceKcal', 0, 10000)):
        if item[key] is not None and not _number(item[key], lo, hi):
            raise ValueError('Invalid input')
    if ((item['completeDays'] == 0) != (item['meanKcal'] is None)
            or (item['completeDays'] == 0) != (item['meanProteinG'] is None)
            or (item['weightDays'] < 6 and item['kgPerWeek'] is not None)
            or (item['completeDays'] < 28 and item['maintenanceKcal'] is not None)):
        raise ValueError('Invalid input')
    current_bmi = item['weightKg'] / (item['heightCm'] / 100) ** 2
    if item['goal'] == 'lose' and current_bmi < 18.5:
        raise ValueError('This goal needs individual guidance.')
    if item['targetKg'] is not None:
        bmi = item['targetKg'] / (item['heightCm'] / 100) ** 2
        if not 18.5 <= bmi <= 40:
            raise ValueError('This target needs individual guidance.')
    return item


def _openai(key, summary):
    body = json.dumps({
        'model': _MODEL, 'store': False, 'reasoning': {'effort': 'medium'},
        'instructions': _INSTRUCTIONS, 'input': json.dumps(summary, sort_keys=True),
        'text': {'format': {'type': 'json_schema', 'name': 'nutrition_estimate',
                            'strict': True, 'schema': _SCHEMA}},
    }).encode('utf-8')
    connection = None
    try:
        connection = http.client.HTTPSConnection('api.openai.com', timeout=30)
        connection.request('POST', '/v1/responses', body=body, headers={
            'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        response = connection.getresponse()
        if response.status in (401, 404, 408, 429) or response.status >= 500:
            raise ProviderUnavailable('Provider unavailable')
        if response.status != 200:
            raise RuntimeError('Provider declined request')
        raw = response.read(_LIMIT + 1)
        if len(raw) > _LIMIT:
            raise RuntimeError('Invalid response')
        result = json.loads(raw)
        if not isinstance(result, dict) or result.get('status') != 'completed':
            raise RuntimeError('Invalid response')
        messages = [content for message in result.get('output', []) if message.get('type') == 'message'
                    for content in message.get('content', [])]
        if any(content.get('type') == 'refusal' for content in messages):
            raise RuntimeError('Estimate unavailable')
        parts = [content['text'] for content in messages if content.get('type') == 'output_text']
        if len(parts) != 1:
            raise RuntimeError('Invalid response')
        return json.loads(parts[0])
    except (TimeoutError, OSError, http.client.HTTPException):
        raise ProviderUnavailable('Provider unavailable') from None
    except (ValueError, TypeError, KeyError, AttributeError):
        raise RuntimeError('Invalid response') from None
    finally:
        if connection is not None:
            connection.close()


def _result(value, summary, provider):
    if not isinstance(value, dict) or set(value) != {'status', 'kcal', 'proteinG', 'rationale'}:
        raise RuntimeError('Invalid response')
    if value['status'] != 'ok':
        raise RuntimeError('Estimate unavailable')
    # A conservative screen for clearly insufficient energy; not a validated prescription.
    basal = (10 * summary['weightKg'] + 6.25 * summary['heightCm']
             - 5 * summary['ageYears'] + (5 if summary['sex'] == 'male' else -161))
    energy_floor = max(1200, 0.85 * basal)
    if (not _number(value['kcal'], energy_floor, 5000, integer=True)
            or not _number(value['proteinG'], summary['weightKg'] * 0.5,
                           min(350, summary['weightKg'] * 3), integer=True)
            or not isinstance(value['rationale'], str) or not value['rationale'].strip()
            or len(value['rationale']) > 1000):
        raise RuntimeError('Estimate unavailable')
    return {'kcal': value['kcal'], 'proteinG': value['proteinG'],
            'rationale': value['rationale'].strip(), 'provider': provider}


def suggest(payload):
    summary = _validate(payload)
    key = os.environ.get('OPENAI_API_KEY', '').strip()
    if key:
        try:
            value = _openai(key, summary)
        except ProviderUnavailable:
            pass
        else:
            return _result(value, summary, 'openai')
    try:
        prompt = _INSTRUCTIONS + '\nStructured inputs: ' + json.dumps(summary, sort_keys=True)
        value = codex_cli.run_codex(prompt, _SCHEMA, model=_MODEL, effort='medium')
    except codex_cli.CodexError:
        raise RuntimeError('Providers unavailable') from None
    return _result(value, summary, 'codex')
