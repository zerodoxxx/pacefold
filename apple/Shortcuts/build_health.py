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

    def health_find(name, picker, grouped=False):
        predicates = [{'Bounded': True, 'Operator': 4, 'Property': 'Type', 'Removable': False,
                       'Values': {'Enumeration': {'Value': picker, 'WFSerializationType': 'WFStringSubstitutableState'}}},
                      {'Bounded': True, 'Operator': 1003, 'Property': 'Start Date',
                       'Removable': False, 'Values': {'Date': ref('Date', range_date),
                                                    'AnotherDate': {'Value': {'Type': 'CurrentDate'},
                                                                    'WFSerializationType': 'WFTextTokenAttachment'}}}]
        params = {'WFContentItemFilter': {'Value': {'WFActionParameterFilterPrefix': 1,
                  'WFContentPredicateBoundedDate': False, 'WFActionParameterFilterTemplates': predicates},
                  'WFSerializationType': 'WFContentPredicateTableTemplate'}}
        if grouped:
            params.update(WFHKSampleFilteringGroupBy='Day', WFHKSampleFilteringFillMissing=False)
        return add('filter.health.quantity', name + ':find', **params)

    def sample_guard(name, source):
        group_begin(name + ':guard', ref('Health Samples', source))

    def repeat_start(name, source, output_name='Health Samples'):
        add('repeat.each', name + ':repeat', GroupingIdentifier=ident(name + ':loop'),
            WFControlFlowMode=0, WFInput=ref(output_name, source))

    def repeat_end(name):
        return add('repeat.each', name + ':repeat-end', GroupingIdentifier=ident(name + ':loop'), WFControlFlowMode=2)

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
    request = add('gettext', 'range-request', WFTextActionText=token('Pacefold Health Range 1\n' + preset + '\n', ('Matches', date)))
    add('setvariable', 'request-initialize', WFVariableName='Pacefold Request', WFInput=ref('Text', request))
    add('repeat.count', 'transfer-repeat', GroupingIdentifier=ident('transfer:loop'), WFControlFlowMode=0, WFRepeatCount=2)
    ssh = copy.deepcopy(old_actions[12])
    ssh['WFWorkflowActionParameters']['WFInput'] = variable('Pacefold Request')
    ssh_index = len(actions)
    actions.append(ssh)
    add('conditional', 'first-transfer:if', GroupingIdentifier=ident('first-transfer:group'), WFControlFlowMode=0,
        WFCondition=4, WFNumberValue='1', WFInput={'Type': 'Variable', 'Variable': variable('Repeat Index')})
    response = ssh['WFWorkflowActionParameters']['UUID']
    valid_range = add('text.match', 'range-valid', text=token(('Shell Script Result', response)),
                      WFMatchTextPattern=r'\A[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{4}-[0-9]{2}-[0-9]{2}(?:\r?\n)?\z',
                      WFMatchTextCaseSensitive=True)
    group_begin('range-valid', ref('Matches', valid_range))
    first = add('text.match', 'range-start', text=token(('Matches', valid_range)),
                WFMatchTextPattern=r'\A[0-9]{4}-[0-9]{2}-[0-9]{2}(?=\|)', WFMatchTextCaseSensitive=True)
    previous = add('text.match', 'range-previous', text=token(('Matches', valid_range)),
                   WFMatchTextPattern=r'(?<=\|)[0-9]{4}-[0-9]{2}-[0-9]{2}', WFMatchTextCaseSensitive=True)
    range_date = add('date', 'range-date', WFDateActionMode='Specified Date',
                     WFDateActionDate=token(('Matches', previous), ' 00:00:00'))
    range_checked = add('format.date', 'range-date-check', WFDate=token(('Date', range_date)),
                        WFDateFormatStyle='Custom', WFDateFormat='yyyy-MM-dd HH:mm', WFTimeFormatStyle='None')
    add('conditional', 'range-date-valid:if', GroupingIdentifier=ident('range-date-valid:group'),
        WFControlFlowMode=0, WFCondition=4,
        WFInput={'Type': 'Variable', 'Variable': ref('Formatted Date', range_checked)},
        WFConditionalActionString=token(('Matches', previous), ' 00:00'))
    header = add('gettext', 'header', WFTextActionText=token('Pacefold Health 2\n' + preset + '\n', ('Matches', first), '\n', ('Matches', date)))
    add('setvariable', 'initialize', WFVariableName='Pacefold Lines', WFInput=ref('Text', header))

    def today_begin(name):
        start = detail(name, 'Start Date')
        group_begin(name + ':dated', ref('Details of Health Samples', start))
        formatted = add('format.date', name + ':day',
                        WFDate=token(('Details of Health Samples', start)), WFDateFormatStyle='ISO 8601',
                        WFISO8601IncludeTime=False, WFTimeFormatStyle='None')
        valid_day = add('text.match', name + ':day-valid', text=token(('Formatted Date', formatted)),
                        WFMatchTextPattern=r'\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z', WFMatchTextCaseSensitive=True)
        group_begin(name + ':day-valid', ref('Matches', valid_day))
        add('conditional', name + ':today:if',
            GroupingIdentifier=ident(name + ':today:group'), WFControlFlowMode=0, WFCondition=4,
            WFInput={'Type': 'Variable', 'Variable': ref('Formatted Date', formatted)},
            WFConditionalActionString=token(('Matches', previous)))
        add('conditional', name + ':today:else', GroupingIdentifier=ident(name + ':today:group'), WFControlFlowMode=1)
        return formatted

    def today_end(name):
        group_end(name + ':today')
        group_end(name + ':day-valid')
        group_end(name + ':dated')

    for field, metric in metrics.items():
        if not metric.get('picker') or metric['kind'] not in ('total', 'median'):
            continue
        if preset == 'activity' and not metric.get('observed'):
            continue
        selection_begin(field, metric['picker'])
        source = health_find(field, metric['picker'], grouped=metric['kind'] == 'total')
        sample_guard(field, source)
        repeat_start(field, source)
        sample_day = today_begin(field)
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
        append_line(field, [field + '|', ('Formatted Date', sample_day), '|', ('Matches', valid), '|', ('Details of Health Samples', unit)])
        group_end(field + ':value')
        today_end(field)
        repeat_end(field)
        group_end(field + ':guard')
        group_end(field + ':selected')

    selection_begin('sleep', 'Sleep')
    source = health_find('sleep', 'Sleep')
    sample_guard('sleep', source)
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
    group_end('sleep:selected')
    lines = add('getvariable', 'lines', WFVariable=variable('Pacefold Lines'))
    line_ref = ref('Pacefold Lines', lines)
    line_count = add('count', 'lines-count', WFCountType='Items', WFInput=line_ref, Input=line_ref)
    add('conditional', 'lines-if', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=0,
        WFCondition=2, WFNumberValue='1', WFInput={'Type': 'Variable', 'Variable': ref('Count', line_count)})
    merged = add('text.combine', 'combine', text=ref('Pacefold Lines', lines), WFTextSeparator='New Lines')
    add('setvariable', 'request-payload', WFVariableName='Pacefold Request', WFInput=ref('Combined Text', merged))
    add('conditional', 'lines-else', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=1)
    add('showresult', 'lines-empty', Text='No usable health measurements were found. Check Health access and try again. No data was sent.')
    add('exit', 'lines-stop')
    add('conditional', 'lines-end', GroupingIdentifier=ident('lines:group'), WFControlFlowMode=2)
    add('conditional', 'range-date-invalid', GroupingIdentifier=ident('range-date-valid:group'), WFControlFlowMode=1)
    add('showresult', 'range-date-error', Text='Could not read the sync date. Check the date and time on your iPhone and Mac, then try again. No data was sent.')
    add('exit', 'range-date-stop')
    group_end('range-date-valid')
    add('conditional', 'range-invalid', GroupingIdentifier=ident('range-valid:group'), WFControlFlowMode=1)
    add('showresult', 'range-error', Text='Could not get a sync range. Check that your Health export is loaded on the Mac, review any pending transfer, and check both devices’ dates and times.')
    add('exit', 'range-stop')
    group_end('range-valid')
    add('conditional', 'first-transfer:else', GroupingIdentifier=ident('first-transfer:group'), WFControlFlowMode=1)
    actions.append(copy.deepcopy(old_actions[13]))
    group_end('first-transfer')
    add('repeat.count', 'transfer-end', GroupingIdentifier=ident('transfer:loop'), WFControlFlowMode=2)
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
