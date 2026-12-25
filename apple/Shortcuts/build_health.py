"""Build the generic Health Shortcut without embedding device data or keys."""
import copy
import json
from pathlib import Path
import plistlib
import re
import uuid

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'product/live/transfer/metrics.json'
BASE = ROOT / 'apple/Shortcuts/Sync Pacefold.shortcut'
OUTPUT = ROOT / 'apple/Shortcuts/Sync Pacefold Health.shortcut'
ACTIVITY_OUTPUT = ROOT / 'apple/Shortcuts/Sync Pacefold Activity.shortcut'
NAMESPACE = uuid.UUID('28056b62-dce8-4f54-993e-6ca37ac195b2')


def ident(name):
    return str(uuid.uuid5(NAMESPACE, name)).upper()


def ref(name, key):
    return {'Value': {'OutputName': name, 'OutputUUID': key, 'Type': 'ActionOutput'},
            'WFSerializationType': 'WFTextTokenAttachment'}


def variable(name):
    return {'Value': {'Type': 'Variable', 'VariableName': name},
            'WFSerializationType': 'WFTextTokenAttachment'}


def token(*parts):
    content, attachments = '', {}
    for part in parts:
        if isinstance(part, tuple):
            position = len(content.encode('utf-16-le')) // 2
            attachments['{%d, 1}' % position] = {'OutputName': part[0], 'OutputUUID': part[1], 'Type': 'ActionOutput'}
            content += '\ufffc'
        else:
            content += part
    return {'Value': {'string': content, 'attachmentsByRange': attachments},
            'WFSerializationType': 'WFTextTokenString'}


def build(preset='health'):
    if preset not in ('health', 'activity'):
        raise ValueError('Unknown Health Shortcut preset')
    metrics = json.loads(CATALOG.read_text())
    baseline = plistlib.loads(BASE.read_bytes())
    actions = []

    def add(action, name, **params):
        uid = ident(name)
        params['UUID'] = uid
        actions.append({'WFWorkflowActionIdentifier': 'is.workflow.actions.' + action,
                        'WFWorkflowActionParameters': params})
        return uid

    def group_begin(name, source, number=None):
        params = {'GroupingIdentifier': ident(name + ':group'), 'WFControlFlowMode': 0,
                  'WFCondition': 100 if number is None else 4,
                  'WFInput': {'Type': 'Variable', 'Variable': source}}
        if number is not None:
            params['WFConditionalActionString'] = str(number)
        add('conditional', name + ':if', **params)

    def group_end(name):
        add('conditional', name + ':end', GroupingIdentifier=ident(name + ':group'), WFControlFlowMode=2)

    def health_find(name, picker, last_two=False, grouped=False, recent=False):
        predicates = [{'Bounded': True, 'Operator': 4, 'Property': 'Type', 'Removable': False,
                       'Values': {'Enumeration': {'Value': picker, 'WFSerializationType': 'WFStringSubstitutableState'}}},
                      {'Bounded': True, 'Operator': 1001 if last_two or recent else 1002, 'Property': 'Start Date',
                       'Removable': False, 'Values': {'Number': '365' if recent else '2' if last_two else '7', 'Unit': 16}}]
        params = {'WFContentItemFilter': {'Value': {'WFActionParameterFilterPrefix': 1,
                  'WFContentPredicateBoundedDate': False, 'WFActionParameterFilterTemplates': predicates},
                  'WFSerializationType': 'WFContentPredicateTableTemplate'}}
        if grouped:
            params.update(WFHKSampleFilteringGroupBy='Day', WFHKSampleFilteringFillMissing=False)
        if recent:
            params.update(WFContentItemSortProperty='Start Date', WFContentItemSortOrder='Latest First',
                          WFContentItemLimitEnabled=True, WFContentItemLimitNumber=1)
        return add('filter.health.quantity', name + ':find', **params)

    def count_guard(name, source, exact):
        if exact:
            attachment = ref('Health Samples', source)
            count = add('count', name + ':count', WFCountType='Items', WFInput=attachment, Input=attachment)
            count_text = add('gettext', name + ':count-text', WFTextActionText=token(('Count', count)))
            group_begin(name + ':guard', ref('Text', count_text), 1)
        else:
            group_begin(name + ':guard', ref('Health Samples', source))

    def repeat_start(name, source):
        add('repeat.each', name + ':repeat', GroupingIdentifier=ident(name + ':loop'),
            WFControlFlowMode=0, WFInput=ref('Health Samples', source))

    def repeat_end(name):
        add('repeat.each', name + ':repeat-end', GroupingIdentifier=ident(name + ':loop'), WFControlFlowMode=2)

    def detail(name, field):
        return add('properties.health.quantity', name + ':detail-' + field,
                   WFContentItemPropertyName=field, WFInput=variable('Repeat Item'))

    def append_line(name, parts):
        line = add('gettext', name + ':line', WFTextActionText=token(*parts))
        add('appendvariable', name + ':append', WFVariableName='Pacefold Lines', WFInput=ref('Text', line))

    def selection_begin(name, picker):
        pattern = r'(?:^|[,\r\n])[ \t]*' + re.escape(picker) + r'(?=[ \t]*(?:[,\r\n]|$))'
        selected = add('text.match', name + ':selected-match', text=token(('Text', selection)),
                       WFMatchTextPattern=pattern, WFMatchTextCaseSensitive=False)
        group_begin(name + ':selected', ref('Matches', selected))

    default_selection = ('Steps, Resting Heart Rate, Heart Rate Variability, Active Calories, Walking + Running Distance'
                         if preset == 'health' else
                         'Steps, Active Calories, Walking + Running Distance, Exercise Minutes, Sleep')
    selection = add('gettext', 'selection', WFTextActionText=token(default_selection))

    # Reuse the verified date-only guard from the existing steps shortcut.
    old_actions = baseline['WFWorkflowActions']
    for index in (7, 8, 9, 10):
        actions.append(copy.deepcopy(old_actions[index]))
    date = old_actions[9]['WFWorkflowActionParameters']['UUID']
    header = add('gettext', 'header', WFTextActionText=token('Pacefold Health 1\n', ('Matches', date)))
    add('setvariable', 'initialize', WFVariableName='Pacefold Lines', WFInput=ref('Text', header))

    def recent_guard(name, picker, sleep=False):
        latest = health_find(name + ':recent', picker, recent=True)
        group_begin(name + ':recent', ref('Health Samples', latest))
        start = add('properties.health.quantity', name + ':recent-start',
                    WFContentItemPropertyName='Start Date', WFInput=ref('Health Samples', latest))
        if sleep:
            add('conditional', name + ':recent-date:if',
                GroupingIdentifier=ident(name + ':recent-date:group'), WFControlFlowMode=0, WFCondition=1001,
                WFInput={'Type': 'Variable', 'Variable': ref('Details of Health Samples', start)},
                WFDuration={'Value': {'Magnitude': 2, 'Unit': 'days'}, 'WFSerializationType': 'WFQuantityFieldValue'})
        else:
            formatted = add('format.date', name + ':recent-date',
                            WFDate=token(('Details of Health Samples', start)), WFDateFormatStyle='ISO 8601',
                            WFISO8601IncludeTime=False, WFTimeFormatStyle='None')
            add('conditional', name + ':recent-date:if',
                GroupingIdentifier=ident(name + ':recent-date:group'), WFControlFlowMode=0, WFCondition=4,
                WFInput={'Type': 'Variable', 'Variable': ref('Formatted Date', formatted)},
                WFConditionalActionString=token(('Matches', date)))

    def recent_end(name):
        group_end(name + ':recent-date')
        group_end(name + ':recent')

    for field, metric in metrics.items():
        if not metric.get('picker') or metric['kind'] not in ('total', 'median'):
            continue
        if preset == 'activity' and not metric.get('observed'):
            continue
        selection_begin(field, metric['picker'])
        recent_guard(field, metric['picker'])
        source = health_find(field, metric['picker'], grouped=metric['kind'] == 'total')
        count_guard(field, source, metric['kind'] == 'total')
        repeat_start(field, source)
        value = detail(field, 'Value')
        unit = detail(field, 'Unit')
        if metric['max'] == 100:
            numeric = r'^(?:100(?:\.0+)?|(?:0|[1-9][0-9]?)(?:\.[0-9]+)?)$'
        elif metric['integer']:
            numeric = r'^(0|[1-9][0-9]{0,14})(\.0+)?$'
        elif metric['positive']:
            numeric = r'^(?:[1-9][0-9]{0,14}(?:\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)$'
        else:
            numeric = r'^(0|[1-9][0-9]{0,14})(\.[0-9]+)?$'
        valid = add('text.match', field + ':numeric', text=token(('Details of Health Samples', value)),
                    WFMatchTextPattern=numeric, WFMatchTextCaseSensitive=True)
        group_begin(field + ':value', ref('Matches', valid))
        append_line(field, [field + '|', ('Matches', valid), '|', ('Details of Health Samples', unit)])
        group_end(field + ':value')
        repeat_end(field)
        group_end(field + ':guard')
        recent_end(field)
        group_end(field + ':selected')

    selection_begin('sleep', 'Sleep')
    recent_guard('sleep', 'Sleep', sleep=True)
    source = health_find('sleep', 'Sleep', last_two=True)
    count_guard('sleep', source, False)
    repeat_start('sleep', source)
    stage = detail('sleep', 'Value')
    start = detail('sleep', 'Start Date')
    end = detail('sleep', 'End Date')
    start_text = add('format.date', 'sleep:start-iso', WFDate=token(('Details of Health Samples', start)),
                     WFDateFormatStyle='ISO 8601', WFISO8601IncludeTime=True)
    end_text = add('format.date', 'sleep:end-iso', WFDate=token(('Details of Health Samples', end)),
                   WFDateFormatStyle='ISO 8601', WFISO8601IncludeTime=True)
    for label, pattern in [('core', '^(?i:core|asleep core|asleep \\(core\\))$'),
                           ('deep', '^(?i:deep|asleep deep|asleep \\(deep\\))$'),
                           ('rem', '^(?i:rem|asleep rem|asleep \\(rem\\))$'),
                           ('awake', '^(?i:awake)$'), ('unspecified', '^(?i:asleep|asleep unspecified)$')]:
        matched = add('text.match', 'sleep:' + label + ':match', text=token(('Details of Health Samples', stage)),
                      WFMatchTextPattern=pattern, WFMatchTextCaseSensitive=False)
        group_begin('sleep:' + label, ref('Matches', matched))
        append_line('sleep:' + label, ['sleep|' + label + '|', ('Formatted Date', start_text), '|', ('Formatted Date', end_text)])
        group_end('sleep:' + label)
    repeat_end('sleep')
    group_end('sleep:guard')
    recent_end('sleep')
    group_end('sleep:selected')
    lines = add('getvariable', 'lines', WFVariable=variable('Pacefold Lines'))
    line_ref = ref('Pacefold Lines', lines)
    line_count = add('count', 'lines-count', WFCountType='Items', WFInput=line_ref, Input=line_ref)
    add('conditional', 'lines-if', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=0,
        WFCondition=2, WFNumberValue='1', WFInput={'Type': 'Variable', 'Variable': ref('Count', line_count)})
    merged = add('text.combine', 'combine', text=ref('Pacefold Lines', lines), WFTextSeparator='New Lines')
    ssh = copy.deepcopy(old_actions[12])
    ssh['WFWorkflowActionParameters']['WFInput'] = ref('Combined Text', merged)
    ssh_index = len(actions)
    actions.append(ssh)
    actions.append(copy.deepcopy(old_actions[13]))
    add('conditional', 'lines-else', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=1)
    add('showresult', 'lines-empty', Text='No usable health measurements were found. Check Health access and try again. No data was sent.')
    add('conditional', 'lines-end', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=2)
    actions.append(copy.deepcopy(old_actions[14]))
    actions.append(copy.deepcopy(old_actions[15]))
    actions.append(copy.deepcopy(old_actions[16]))
    baseline['WFWorkflowActions'] = actions
    baseline['WFWorkflowName'] = 'Sync Pacefold Activity' if preset == 'activity' else 'Sync Pacefold Health'
    for question in baseline['WFWorkflowImportQuestions']:
        question['ActionIndex'] = ssh_index
    return baseline


if __name__ == '__main__':
    OUTPUT.write_bytes(plistlib.dumps(build(), fmt=plistlib.FMT_BINARY, sort_keys=True))
    ACTIVITY_OUTPUT.write_bytes(plistlib.dumps(build('activity'), fmt=plistlib.FMT_BINARY, sort_keys=True))
