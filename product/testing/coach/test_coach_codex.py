"""Checks that the Codex coach uses a validated scope and protects private text."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import coach_codex
import coach_diagnostics

PLAN = {'metrics': ['workouts'], 'periods': [{'from': '2025-01-01', 'to': '2025-01-31'},
        {'from': '2025-03-01', 'to': '2025-03-31'}], 'groupBy': 'period', 'exercise': ''}
PLANNER = {**PLAN, 'clarification': ''}


class CodexCoachTest(unittest.TestCase):
    def test_ppl_shorthand_and_group_names_keep_group_evidence(self):
        periods = [{'from': '2025-01-01', 'to': '2025-01-28'},
                   {'from': '2025-01-29', 'to': '2025-02-25'}]
        sessions = [{'start': day + ' 10:00:00', 'sets': [
            {'exercise': 'Squat', 'reps': 5, 'load': 30}]}
            for day in ('2025-01-03', '2025-01-05', '2025-02-03', '2025-02-05')]
        for question, exercise in [('How is my PPL progress?', 'PPL'),
                                   ('How is my push day going?', 'push day'),
                                   ('How are my pull days?', 'pull days'),
                                   ('How are my leg days?', 'leg days'),
                                   ('How are push, pull and legs progressing?', 'push, pull and legs'),
                                   ('Compare push/pull/legs', 'push/pull/legs')]:
            with self.subTest(question=question):
                plan = {'metrics': ['workouts', 'strength'], 'periods': periods,
                        'groupBy': 'period', 'exercise': exercise, 'clarification': ''}
                calls = []
                def fake(prompt, schema):
                    calls.append(prompt)
                    return plan if len(calls) == 1 else {'answer': 'Fictional answer'}
                with patch.object(coach_codex, 'run_codex', side_effect=fake):
                    coach_codex.ask({'question': question, 'confirmed': True},
                                    {'strong': {'sessions': sessions}}, {}, '2025-02-25')
                self.assertEqual(len(calls), 2)
                self.assertIn('Legs 2025-01-01', calls[1])
                self.assertIn('recorded sets per group day', calls[1])
                self.assertIn('unavailable', calls[1])
                self.assertIn('Review missing load units in Training', calls[1])
                self.assertNotIn('Squat', calls[1])

    def test_named_lifts_do_not_become_group_questions(self):
        for question, exercise in [('How are weighted pull-ups progressing?', 'pull-ups'),
                                   ('How is my leg press progressing?', 'leg press'),
                                   ('How are my push-ups progressing?', 'push-ups')]:
            with self.subTest(question=question):
                plan = {**PLANNER, 'metrics': ['workouts', 'strength'], 'exercise': exercise}
                with patch.object(coach_codex, 'run_codex', side_effect=[plan, {'answer': 'OK'}]) as cli:
                    result = coach_codex.ask({'question': question, 'confirmed': True},
                        {'strong': {'sessions': [{'start':'2025-01-03 10:00:00',
                            'sets':[{'exercise':exercise, 'reps':5, 'load':30}]}]}}, {}, '2025-03-31')
                self.assertEqual(len(result['context']['exerciseIds']), 1)
                self.assertIn('already filtered', cli.call_args_list[1].args[0])

    def test_latest_first_group_comparison_is_chronological(self):
        plan = {'metrics': ['strength', 'workouts'], 'periods': [
            {'from': '2025-01-29', 'to': '2025-02-25'},
            {'from': '2025-01-01', 'to': '2025-01-28'}],
            'groupBy': 'period', 'exercise': '', 'clarification': ''}
        sessions = []
        for day, push, pull, leg in [('2025-01-03', 100, 100, 100),
                                     ('2025-01-05', 100, 100, 100),
                                     ('2025-02-03', 110, 95, 105),
                                     ('2025-02-05', 110, 95, 105)]:
            sessions.append({'start': day + ' 10:00:00', 'sets': [
                {'exercise': name, 'reps': 5, 'load': value, 'unit': 'kg'}
                for name, value in [('Bench Press', push), ('Row', pull), ('Squat', leg)]]})
        prompts = []
        def fake(prompt, schema):
            prompts.append(prompt)
            return plan if len(prompts) == 1 else {'answer': 'Fictional answer'}
        with patch.object(coach_codex, 'run_codex', side_effect=fake):
            result = coach_codex.ask({'question': 'How is my push pull legs progress?', 'confirmed': True},
                                     {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        for group, change in [('Push', '10%'), ('Pull', '-5%'), ('Legs', '5%')]:
            self.assertIn(f'{group} average comparable lift change: {change}', prompts[1])
        self.assertLess(prompts[1].index('Push 2025-01-01'), prompts[1].index('Push 2025-01-29'))
        self.assertTrue(result['evidence'])

    def test_group_single_period_and_overlapping_comparison(self):
        period = {'from': '2025-01-01', 'to': '2025-01-28'}
        sessions = [{'start': f'2025-01-0{day} 10:00:00', 'sets': [
            {'exercise': 'Squat', 'reps': 5, 'load': 30}]} for day in (3, 4)]
        base = {'metrics': ['strength', 'workouts'], 'periods': [period],
                'groupBy': 'period', 'exercise': '', 'clarification': ''}
        captured = []
        def fake(prompt, schema):
            captured.append(prompt)
            return base if len(captured) == 1 else {'answer': 'Fictional answer'}
        with patch.object(coach_codex, 'run_codex', side_effect=fake):
            coach_codex.ask({'question': 'How often are my leg workouts?', 'confirmed': True},
                            {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        self.assertIn('Legs 2025-01-01 to 2025-01-28: 2 recorded group days', captured[1])
        self.assertNotIn('average comparable lift change:', captured[1])
        overlapping = {**base, 'periods': [period, {'from': '2025-01-15', 'to': '2025-02-10'}]}
        with patch.object(coach_codex, 'run_codex', return_value=overlapping) as runner:
            result = coach_codex.ask({'question': 'Compare my leg days', 'confirmed': True},
                                     {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        self.assertIn('non-overlapping', result['answer'])
        self.assertEqual(runner.call_count, 1)
        with patch.object(coach_codex, 'run_codex', return_value=base):
            result = coach_codex.ask({'question': 'How is my leg progress?', 'confirmed': True},
                                     {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        self.assertIn('two periods', result['answer'])

    def test_push_pull_progress_uses_private_aggregates_and_comparable_lifts(self):
        plan = {'metrics': ['strength', 'workouts'], 'periods': [
            {'from': '2025-01-01', 'to': '2025-01-28'},
            {'from': '2025-01-29', 'to': '2025-02-25'}],
            'groupBy': 'period', 'exercise': '', 'clarification': ''}
        sessions = []
        for day, factor in [('2025-01-03', 1), ('2025-01-05', 1),
                            ('2025-02-03', 1.1), ('2025-02-05', 1.1)]:
            sessions.append({'start': day + ' 10:00:00', 'sets': [
                {'exercise': 'Bench Press', 'reps': 5, 'load': 100 * factor, 'unit': 'kg'},
                {'exercise': 'Mystery private exercise', 'reps': 5, 'load': 83, 'unit': 'kg'}]})
        captured = []
        def run(prompt, schema):
            captured.append(prompt)
            return plan if len(captured) == 1 else {'answer': 'Fictional answer'}
        with patch.object(coach_codex, 'run_codex', side_effect=run):
            result = coach_codex.ask({'question': 'How is my push pull legs progress?', 'confirmed': True},
                                    {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        self.assertIn('Push', captured[1])
        self.assertIn('10%', captured[1])
        self.assertNotIn('Bench Press', captured[1])
        self.assertNotIn('Mystery private exercise', captured[1])
        self.assertTrue(result['evidence'])

    def test_movement_groups_handle_coverage_units_and_mixed_days(self):
        from coach_journal import movement_summary
        periods = [{'from': '2025-01-01', 'to': '2025-01-28'},
                   {'from': '2025-01-29', 'to': '2025-02-25'}]
        sessions = []
        for day, a, b in [('2025-01-03', 100, 50), ('2025-01-05', 100, 50),
                          ('2025-02-03', 110, 60), ('2025-02-05', 110, 60)]:
            sessions.append({'start': day + ' 10:00:00', 'sets': [
                {'exercise': 'Bench Press', 'reps': 5, 'load': a, 'unit': 'kg'},
                {'exercise': 'Shoulder Press', 'reps': 5, 'load': b, 'unit': 'kg'},
                {'exercise': 'Row', 'reps': 5, 'load': 80},
                {'exercise': 'Squat', 'reps': 5, 'load': 80, 'unit': 'kg' if day < '2025-02' else 'lb'},
            ]})
        text = '\n'.join(movement_summary(sessions, {}, periods, '2025-02-25'))
        self.assertIn('Push average comparable lift change: 15% across 2 exercises', text)
        self.assertIn('Pull average comparable lift change unavailable', text)
        self.assertIn('Legs average comparable lift change unavailable', text)
        self.assertIn('Push 2025-01-01 to 2025-01-28: 2 recorded group days, 0.50 group days per week, 2.00 recorded sets per group day', text)
        self.assertIn('Pull 2025-01-01 to 2025-01-28: 2 recorded group days', text)
        self.assertNotIn('Bench Press', text)
        single = '\n'.join(movement_summary(sessions[:1], {}, periods, '2025-02-25'))
        self.assertIn('fewer than two recorded group days; numeric details withheld', single)
        self.assertNotIn('recorded sets per group day', single)
        self.assertEqual(movement_summary(sessions, {}, [periods[1]], '2025-01-28'), [])

    def test_movement_question_and_followup_do_not_filter_as_named_lift(self):
        periods = [{'from': '2025-01-01', 'to': '2025-01-28'},
                   {'from': '2025-01-29', 'to': '2025-02-25'}]
        base = {'metrics': ['strength', 'workouts'], 'periods': periods, 'groupBy': 'period'}
        calls = []
        def fake(prompt, schema):
            calls.append(prompt)
            if len(calls) == 1:
                return {**base, 'exercise': 'leg days', 'clarification': ''}
            if len(calls) == 3:
                return {**base, 'exercise': '', 'clarification': ''}
            return {'answer': 'Fictional answer'}
        sessions = [{'start': f'2025-01-0{n} 10:00:00', 'sets': [
            {'exercise': 'Squat', 'reps': 5, 'load': 30, 'unit': 'kg'}]} for n in (3, 4)]
        with patch.object(coach_codex, 'run_codex', side_effect=fake):
            result = coach_codex.ask({'question': 'How are my leg days?', 'confirmed': True},
                                    {'strong': {'sessions': sessions}}, {}, '2025-02-25')
            coach_codex.ask({'question': 'What about last month?', 'confirmed': True,
                             'context': result['context']}, {'strong': {'sessions': sessions}}, {}, '2025-02-25')
        self.assertIn('Legs 2025-01-01', calls[1])
        self.assertIn('Legs 2025-01-01', calls[3])
        self.assertNotIn('Squat', calls[3])

    def test_diagnostics_report_distinct_days_and_selected_source_without_records(self):
        plan = {'metrics': ['workouts', 'steps'], 'periods': [
            {'from': '2025-01-01', 'to': '2025-01-31'},
            {'from': '2025-02-01', 'to': '2025-02-28'}],
            'groupBy': 'period', 'exercise': '', 'clarification': ''}
        history = {'strong': {'sessions': [
            {'start': '2025-01-03 10:00:00', 'sets': [], 'note': 'PRIVATE_MARKER'},
            {'start': '2025-01-03 11:00:00', 'sets': []},
        ]}, 'apple': {'steps': [
            {'source': 'PRIVATE_MARKER', 'date': '2025-01-03', 'count': 97531},
            {'source': 'PRIVATE_MARKER', 'date': '2025-02-03', 'count': 97631},
            {'source': 'OTHER_SOURCE', 'date': '2025-01-04', 'count': 97731},
        ]}}
        with tempfile.TemporaryDirectory() as root:
            logger = coach_diagnostics.CoachLog(Path(root) / 'journal.sqlite3')
            with logger.request('codex') as trace, patch.object(
                    coach_codex, 'run_codex', side_effect=[plan, {'answer': 'fictional answer'}]):
                coach_codex.ask({'question': 'fictional question', 'confirmed': True},
                                history, {}, '2025-03-01')
                trace.finish(200)
            text = (Path(root) / 'logs' / 'coach.jsonl').read_text()
            rows = {row['stage']: row for row in map(json.loads, text.splitlines())}
        self.assertEqual(rows['plan']['metrics'], ['workouts', 'steps'])
        self.assertEqual(rows['plan']['periods'], plan['periods'])
        self.assertEqual(rows['plan']['group_by'], 'period')
        self.assertEqual(rows['history']['coverage'], [
            {'metric': 'workouts', 'period': 1, 'recorded_days': 1},
            {'metric': 'workouts', 'period': 2, 'recorded_days': 0},
            {'metric': 'steps', 'period': 1, 'recorded_days': 1},
            {'metric': 'steps', 'period': 2, 'recorded_days': 1},
        ])
        for marker in ('PRIVATE_MARKER', 'OTHER_SOURCE', 'fictional question', 'fictional answer',
                       '97531', '97631', '97731', '2025-01-03'):
            self.assertNotIn(marker, text)

    def test_diagnostics_do_not_claim_zero_for_a_future_period(self):
        plan = {'metrics': ['sleep'], 'periods': [
            {'from': '2026-01-01', 'to': '2026-01-31'}],
            'groupBy': 'period', 'exercise': '', 'clarification': ''}
        with tempfile.TemporaryDirectory() as root:
            logger = coach_diagnostics.CoachLog(Path(root) / 'journal.sqlite3')
            with logger.request('codex') as trace, patch.object(
                    coach_codex, 'run_codex', side_effect=[plan, {'answer': 'unavailable'}]):
                coach_codex.ask({'question': 'fictional question', 'confirmed': True},
                                {}, {}, '2025-03-01')
                trace.finish(200)
            rows = {row['stage']: row for row in map(
                json.loads, (Path(root) / 'logs' / 'coach.jsonl').read_text().splitlines())}
        self.assertEqual(rows['history']['coverage'], [])
        self.assertEqual((rows['history']['outcome'], rows['history']['error']),
                         ('failed', 'invalid_input'))

    def test_diagnostics_distinguish_missing_records_from_clarification(self):
        plan = {'metrics': ['sleep'], 'periods': [{'from': '', 'to': ''}],
                'groupBy': 'month', 'exercise': '', 'clarification': ''}
        with tempfile.TemporaryDirectory() as root:
            logger = coach_diagnostics.CoachLog(Path(root) / 'journal.sqlite3')
            with logger.request('codex') as trace, patch.object(
                    coach_codex, 'run_codex', side_effect=[plan, {'answer': 'unavailable'}]):
                coach_codex.ask({'question': 'fictional question', 'confirmed': True},
                                {}, {}, '2025-03-01')
                trace.finish(200)
            with logger.request('codex') as trace, patch.object(
                    coach_codex, 'run_codex', return_value={**plan, 'clarification': 'Which?'}):
                coach_codex.ask({'question': 'fictional question', 'confirmed': True},
                                {}, {}, '2025-03-01')
                trace.finish(200)
            rows = list(map(json.loads, (Path(root) / 'logs' / 'coach.jsonl').read_text().splitlines()))
        first = next(row for row in rows if row['stage'] == 'history')
        self.assertEqual(first['coverage'], [{'metric': 'sleep', 'period': 1, 'recorded_days': 0}])
        self.assertEqual(first['outcome'], 'no_data')
        last_plan = [row for row in rows if row['stage'] == 'plan'][-1]
        self.assertEqual(last_plan['outcome'], 'clarification')
        self.assertNotIn('metrics', last_plan)
        self.assertNotIn('periods', last_plan)

    def test_followup_retains_exercise_without_sending_local_labels(self):
        history = {'strong': {'sessions': [
            {'start': '2025-01-03 10:00:00', 'sets': [{'exercise': 'Squat (Barbell) PRIVATE_MARKER'}]},
            {'start': '2025-02-03 10:00:00', 'sets': [{'exercise': 'Squat (Barbell) PRIVATE_MARKER'}]},
            {'start': '2025-02-04 10:00:00', 'sets': [{'exercise': 'Deadlift'}]},
            {'start': '2025-02-05 10:00:00', 'sets': [{'exercise': 'Deadlift'}]},
        ]}}
        first = {'metrics': ['workouts'], 'periods': [{'from': '2025-01-01', 'to': '2025-01-31'}],
                 'groupBy': 'period', 'exercise': 'squats', 'clarification': ''}
        follow = {**first, 'periods': [{'from': '2025-02-01', 'to': '2025-02-28'}], 'exercise': '@previous'}
        calls = []
        def run(prompt, schema):
            calls.append(prompt)
            return [first, {'answer': 'January.'}, follow, {'answer': 'February.'}][len(calls)-1]
        with patch.object(coach_codex, 'run_codex', side_effect=run):
            one = coach_codex.ask({'question': 'How many squats in January?', 'confirmed': True}, history, {}, '2025-03-01')
            two = coach_codex.ask({'question': 'And in February?', 'confirmed': True, 'context': one['context']}, history, {}, '2025-03-01')
        self.assertIn('1 session', calls[3])
        for prompt in (calls[1], calls[3]):
            self.assertIn('only sessions containing the requested exercise', prompt)
        self.assertIn('Squat (Barbell)', ' '.join(two['evidence']))
        self.assertNotIn('3 sessions', calls[3])
        self.assertIn('2025-02-01', calls[3])
        self.assertNotIn('PRIVATE_MARKER', ''.join(calls))
        self.assertNotIn('exerciseIds', ''.join(calls))
        self.assertTrue(two['evidence'])

    def test_exercise_selection_refuses_missing_ambiguous_or_forged_context(self):
        history = {'strong': {'sessions': [
            {'start': '2025-01-03 10:00:00', 'sets': [{'exercise': 'Front Squat'}, {'exercise': 'Back Squat'}]},
        ]}}
        planner = {**PLANNER, 'exercise': 'squats'}
        with patch.object(coach_codex, 'run_codex', return_value=planner) as run:
            result = coach_codex.ask({'question': 'How many squats?', 'confirmed': True}, history, {}, '2025-04-01')
        self.assertIn('More than one', result['answer'])
        self.assertEqual(run.call_count, 1)
        for ids in ([99], [True], [-1], ['0']):
            with self.subTest(ids=ids), patch.object(coach_codex, 'run_codex') as run:
                with self.assertRaises(ValueError):
                    coach_codex.ask({'question': 'And in February?', 'confirmed': True,
                                     'context': {**PLAN, 'exerciseIds': ids}}, history, {}, '2025-04-01')
                run.assert_not_called()

    def test_fictional_history_flows_to_answer_without_raw_data(self):
        history = {'strong': {'sessions': [
            {'start': '2025-01-03 10:00:00', 'sets': [], 'note': 'PRIVATE_MARKER'},
            {'start': '2025-01-05 10:00:00', 'sets': []},
            {'start': '2025-03-01 10:00:00', 'sets': []},
        ]}}
        prompts = []
        def run(prompt, schema):
            prompts.append(prompt)
            return copy.deepcopy(PLANNER) if len(prompts) == 1 else {'answer': 'January had more recorded sessions.'}
        with patch.object(coach_codex, 'run_codex', side_effect=run):
            result = coach_codex.ask({'question': 'Compare January and March workouts', 'confirmed': True},
                                     history, {'today': {'data': {'notes': 'PRIVATE_MARKER'}}}, '2025-04-01')
        self.assertIn('2 sessions', prompts[1])
        self.assertIn('1 session on 1 recorded day', prompts[1])
        self.assertNotIn('PRIVATE_MARKER', ''.join(prompts))
        self.assertTrue(result['evidence'])

    def test_comparison_and_followup_use_scoped_evidence(self):
        history = {'strong': {'sessions': [
            {'start': '2025-01-03 10:00:00', 'sets': [], 'note': 'PRIVATE_MARKER'},
            {'start': '2025-01-05 10:00:00', 'sets': []},
            {'start': '2025-03-01 10:00:00', 'sets': []},
        ]}, 'apple': {'sleep': [
            {'date': '2025-01-03', 'minutes': 420}, {'date': '2025-01-05', 'minutes': 480},
            {'date': '2025-03-01', 'minutes': 360}, {'date': '2025-03-02', 'minutes': 420},
        ]}}
        sleep_plan = {**PLAN, 'metrics': ['sleep']}
        prompts = []
        def run(prompt, schema):
            prompts.append(prompt)
            return copy.deepcopy([PLANNER, {'answer': 'January had two workouts.'},
                                  {**sleep_plan, 'clarification': ''}, {'answer': 'Sleep compared.'}][len(prompts)-1])
        with patch.object(coach_codex, 'run_codex', side_effect=run):
            result = coach_codex.ask({'question': 'Compare January and March workouts', 'confirmed': True},
                                     history, {'today': {'data': {'notes': 'PRIVATE_MARKER'}}}, '2025-04-01')
            self.assertEqual(result['context'], PLAN)
            follow = coach_codex.ask({'question': 'What about sleep?', 'confirmed': True, 'context': result['context']},
                                     history, {}, '2025-04-01')
        self.assertIn('2 sessions on 2 recorded days', ' '.join(result['evidence']))
        self.assertIn('median 450 minutes', ' '.join(follow['evidence']))
        self.assertIn('median 390 minutes', prompts[3])
        self.assertIn('2025-03-31', prompts[3])
        self.assertEqual(follow['context'], sleep_plan)
        self.assertIn('2025-01-01', prompts[2])
        self.assertIn('2 sessions on 2 recorded days', prompts[1])
        self.assertNotIn('PRIVATE_MARKER', ''.join(prompts))

    def test_rejects_bad_input_before_call(self):
        for question in ('', 'a' * 1001, 'email me at name@example.com', 'password secret-value123', 'bad\nline', 'call 2024-2025-1234', 'call 2024-2025 1234', 'token 2024-2025'):
            with self.subTest(question=question), patch.object(coach_codex, 'run_codex') as run:
                with self.assertRaises(ValueError):
                    coach_codex.ask({'question': question, 'confirmed': True}, {}, {}, '2025-04-01')
                run.assert_not_called()

        for context in ({**PLAN, 'exercise': 'secret'}, {**PLAN, 'other': 'secret'}, {'metrics': ['unknown']}):
            with self.subTest(context=context), patch.object(coach_codex, 'run_codex') as run:
                with self.assertRaises(ValueError):
                    coach_codex.ask({'question': 'How about now?', 'confirmed': True, 'context': context}, {}, {}, '2025-04-01')
                run.assert_not_called()

    def test_year_range_reaches_planner_unchanged(self):
        question = 'Compare my average steps in 2024-2025'
        with patch.object(coach_codex, 'run_codex', return_value={**PLANNER, 'clarification': 'Please clarify.'}) as run:
            coach_codex.ask({'question': question, 'confirmed': True}, {}, {}, '2026-12-23')
        self.assertIn(question, run.call_args.args[0])

    def test_invalid_plans_and_answers_fail_closed(self):
        bad_plans = [{**PLANNER, 'metrics': ['unknown']}, {**PLANNER, 'periods': [{'from': '2025-02-30', 'to': ''}]},
                     {**PLANNER, 'exercise': 'PRIVATE_MARKER'}, {**PLANNER, 'extra': 'bad'}]
        for bad in bad_plans:
            with self.subTest(bad=bad), patch.object(coach_codex, 'run_codex', return_value=bad):
                with self.assertRaises(coach_codex.CodexError):
                    coach_codex.ask({'question': 'How were workouts?', 'confirmed': True}, {}, {}, '2025-04-01')
        with patch.object(coach_codex, 'run_codex', side_effect=[PLANNER, {'answer': ''}]):
            with self.assertRaises(coach_codex.CodexError):
                coach_codex.ask({'question': 'How were workouts?', 'confirmed': True}, {}, {}, '2025-04-01')

    def test_clarification_does_not_claim_evidence(self):
        response = {**PLANNER, 'clarification': 'Which comparison do you mean?'}
        with patch.object(coach_codex, 'run_codex', return_value=response) as run:
            result = coach_codex.ask({'question': 'Compare those', 'confirmed': True}, {}, {}, '2025-04-01')
        self.assertEqual(result['answer'], response['clarification'])
        self.assertEqual(result['evidence'], [])
        self.assertEqual(run.call_count, 1)


if __name__ == '__main__':
    unittest.main()
