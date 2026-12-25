import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import codex_cli
import nutrition_suggest as nutrition

ORIGINAL_RUN_CODEX = codex_cli.run_codex

SUMMARY = {'ageYears': 35, 'sex': 'female', 'heightCm': 170, 'weightKg': 70,
           'activity': 'moderate', 'goal': 'maintain', 'targetKg': None,
           'completeDays': 0, 'meanKcal': None, 'meanProteinG': None,
           'weightDays': 0, 'kgPerWeek': None, 'maintenanceKcal': None}
VALID = {'status': 'ok', 'kcal': 2100, 'proteinG': 100, 'rationale': 'A starting estimate based on your inputs.'}


class Suggestions(unittest.TestCase):
    def setUp(self):
        for patcher in (patch.object(codex_cli, 'run_codex', side_effect=AssertionError('Unexpected Codex request')),
                        patch('http.client.HTTPSConnection', side_effect=AssertionError('Unexpected network request'))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_rejects_unconfirmed_unknown_sensitive_and_inconsistent_fields(self):
        for value in ({'summary': SUMMARY}, {'confirmed': True, 'summary': {**SUMMARY, 'notes': 'private-marker'}},
                      {'confirmed': True, 'summary': {**SUMMARY, 'ageYears': True}},
                      {'confirmed': True, 'summary': {**SUMMARY, 'meanKcal': 1500}},
                      {'confirmed': True, 'summary': {**SUMMARY, 'weightKg': float('nan')}},
                      {'confirmed': True, 'summary': {**SUMMARY, 'weightKg': 10 ** 400}},
                      {'confirmed': True, 'summary': {**SUMMARY, 'kgPerWeek': 1}}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                nutrition.suggest(value)

    def test_api_first_and_exact_preview_summary(self):
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'fictional'}), \
             patch.object(nutrition, '_openai', return_value=VALID) as api, \
             patch.object(codex_cli, 'run_codex') as codex:
            result = nutrition.suggest({'confirmed': True, 'summary': SUMMARY})
        self.assertEqual(result['provider'], 'openai')
        self.assertEqual(api.call_args.args[1], SUMMARY)
        codex.assert_not_called()

    def test_unavailable_falls_back_with_exact_model(self):
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'fictional'}), \
             patch.object(nutrition, '_openai', side_effect=nutrition.ProviderUnavailable), \
             patch.object(codex_cli, 'run_codex', return_value=VALID) as codex:
            result = nutrition.suggest({'confirmed': True, 'summary': SUMMARY})
        self.assertEqual(result['provider'], 'codex')
        self.assertEqual(codex.call_args.kwargs, {'model': 'gpt-6.3-astra', 'effort': 'medium'})
        self.assertIn(json.dumps(SUMMARY, sort_keys=True), codex.call_args.args[0])

    def test_refusal_and_unsafe_or_malformed_outputs_do_not_fallback(self):
        for value in ({'status':'refused', 'kcal':None, 'proteinG':None, 'rationale':'Cannot estimate.'},
                      {**VALID, 'kcal': 400}, {**VALID, 'proteinG': 500}, {**VALID, 'rationale': 'x' * 1001}, {}):
            with self.subTest(value=value), patch.dict(os.environ, {'OPENAI_API_KEY': 'fictional'}), \
                 patch.object(nutrition, '_openai', return_value=value), \
                 patch.object(codex_cli, 'run_codex') as codex, self.assertRaises(RuntimeError):
                nutrition.suggest({'confirmed': True, 'summary': SUMMARY})
            codex.assert_not_called()

    def test_underweight_loss_and_target_refused(self):
        for change in ({'heightCm': 190, 'weightKg': 50, 'goal': 'lose'},
                       {'targetKg': 35}):
            with self.subTest(change=change), patch.object(codex_cli, 'run_codex') as codex, self.assertRaises(ValueError):
                nutrition.suggest({'confirmed': True, 'summary': {**SUMMARY, **change}})

    def test_underfueling_for_larger_body_is_rejected(self):
        data = {**SUMMARY, 'sex': 'male', 'heightCm': 190, 'weightKg': 150}
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'fictional'}), \
             patch.object(nutrition, '_openai', return_value={**VALID, 'kcal': 1300}), \
             self.assertRaises(RuntimeError):
            nutrition.suggest({'confirmed': True, 'summary': data})

    def test_request_contract_and_pin(self):
        response = {'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':json.dumps(VALID)}]}]}
        class Response:
            status = 200
            def read(self, limit): return json.dumps(response).encode()
        class Connection:
            body = None
            def __init__(self, *args, **kwargs): pass
            def request(self, method, path, body, headers): Connection.body = json.loads(body)
            def getresponse(self): return Response()
            def close(self): pass
        with patch('http.client.HTTPSConnection', Connection):
            self.assertEqual(nutrition._openai('fictional', SUMMARY), VALID)
        self.assertEqual(Connection.body['model'], 'gpt-6.3-astra')
        self.assertEqual(Connection.body['reasoning']['effort'], 'medium')
        self.assertFalse(Connection.body['store'])
        self.assertEqual(json.loads(Connection.body['input']), SUMMARY)
        self.assertTrue(Connection.body['text']['format']['strict'])

    def test_provider_rejection_does_not_fallback(self):
        class Response:
            status = 400
        class Connection:
            def __init__(self, *args, **kwargs): pass
            def request(self, *args, **kwargs): pass
            def getresponse(self): return Response()
            def close(self): pass
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'fictional'}), \
             patch('http.client.HTTPSConnection', Connection), \
             patch.object(codex_cli, 'run_codex') as codex, self.assertRaises(RuntimeError):
            nutrition.suggest({'confirmed': True, 'summary': SUMMARY})
        codex.assert_not_called()

    def test_codex_pin_reaches_executable_args(self):
        with patch.object(codex_cli, 'find_codex', return_value='/usr/bin/codex'), \
             patch.object(codex_cli, '_run_process', return_value=(0, b'{}', b'')) as run:
            ORIGINAL_RUN_CODEX('fictional', {}, model='gpt-6.3-astra', effort='medium')
        args = run.call_args.args[0]
        self.assertEqual(args[args.index('--model') + 1], 'gpt-6.3-astra')
        self.assertIn('model_reasoning_effort="medium"', args)

if __name__ == '__main__': unittest.main()
