"""Regression cases from the new-user walkthrough."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from urllib.parse import urlencode
from urllib.request import urlopen
from unittest.mock import patch

import demo
import server
from charts import attach_charts
from experiments import Experiments
from store import Store


class Walkthrough(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.results = self.root/'results'
        self.results.mkdir()
        self.studies = self.root/'studies'
        self.study = self.studies/'alpha'
        self.run = self.study/'runs'/'seed_1'
        self.write(self.study/'experiment.json', {'id': 'alpha', 'date': '2026-01-02'})
        self.write(self.run/'run.json', {'id': 'first', 'seed': 1})
        self.ex = Experiments((self.studies,))

    def write(self, path, *rows):
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(''.join(json.dumps(r)+'\n' for r in rows), encoding='utf-8')

    def start(self):
        http = ThreadingHTTPServer(('127.0.0.1', 0), server.make_handler(Store(self.results), self.studies))
        thread = threading.Thread(target=http.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(http.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        self.base = f'http://127.0.0.1:{http.server_port}'

    def get(self, route):
        with urlopen(self.base+route, timeout=5) as response:
            return json.load(response)

    def test_minimal_study_and_recent_use_real_evaluations(self):
        self.write(self.run/'status.json', dict(status='COMPLETED', validation={'acc': 0}, selected_step=0, time=1234))
        self.write(self.run/'test.json', dict(step=3, metrics={'acc': .8}))
        record = self.ex.index()['studies']['alpha']
        self.assertEqual(record['status'], 'COMPLETED')
        self.assertEqual((record['metric'], record['updated_at']), (0, 1234))
        self.assertEqual(record['metric_source']['group'], 'first')
        run = self.ex.detail('alpha')['runs'][0]
        self.assertEqual((run['validation'], run['test'], run['evaluation_step']), ({'acc': 0}, {'acc': .8}, 0))

    def test_manual_comparison_without_budget_list_is_renderable(self):
        self.write(self.study/'experiment.json', dict(status='COMPLETED', date='2026-02-01',
            metric_label='score', comparison=[dict(group='base', budget=10, seed=2, points=[[10, .4]])]))
        record = self.ex.detail('alpha')
        self.assertEqual(record.get('budgets'), [10])
        self.assertTrue(record.get('updated_at'))

    def test_summary_and_detail_agree_on_inferred_selected_step(self):
        self.write(self.run/'status.json', dict(status='COMPLETED', validation={'score': 0}))
        self.write(self.run/'val.jsonl', dict(step=1, metrics={'score':0}), dict(step=4, metrics={'score':.5}))
        self.assertEqual(self.ex.detail('alpha')['runs'][0].get('evaluation_step'), 1)

    def test_log_fallback_keeps_splits_and_manual_fields(self):
        self.write(self.run/'val.jsonl', dict(step=1, metrics={'score': 1}), dict(step=3, metrics={'score': -2}),
                   dict(step=4, split='test', metrics={'score': 7}))
        record = self.ex.detail('alpha')
        self.assertEqual(record.get('metric'), -2)
        self.assertEqual(record['runs'][0]['test'], {'score': 7})
        self.write(self.study/'experiment.json', dict(status='STOPPED', metric='custom', comparison=[{'group': 'X'}]))
        self.write(self.run/'run.json', dict(id='first', evaluation_step=0, validation={'score': 0}))
        record = self.ex.detail('alpha')
        self.assertEqual((record['metric'], record['comparison'], record['status']), ('custom', [{'group': 'X'}], 'STOPPED'))
        self.assertEqual((record['runs'][0]['validation'], record['runs'][0]['evaluation_step']), ({'score': 0}, 0))

    def test_same_step_only_merges_missing_metrics(self):
        rows = [dict(step=i, metrics={'miou': .2, 'class_iou': [i/10]}) for i in (1, 2)]
        rows.append(dict(step=1, split='test', metrics={'class_iou': [.9]}))
        status = dict(selected_step=1, validation={'miou': .25})
        self.assertEqual(Store.evaluations(status, rows)[0]['metrics'], {'miou': .25, 'class_iou': [.1]})
        self.assertNotIn('class_iou', Store.evaluations(dict(status, selected_step=3), rows)[0]['metrics'])
        self.assertEqual(Store.evaluations({'validation': {'miou': .2}}, rows[:1])[0]['metrics']['class_iou'], [.1])

    def test_receipt_metric_stays_primary_when_log_has_other_fields_first(self):
        self.write(self.run/'status.json', dict(selected_step=7, validation={'accuracy': .9}))
        self.write(self.run/'val.jsonl', dict(step=7, metrics={'loss': .2, 'accuracy': .9}))
        self.start()
        self.assertEqual(self.get('/api/runs/first')['primary_metric'], 'accuracy')
        self.assertEqual(self.get('/api/experiments/alpha')['metric'], .9)

    def test_standalone_confusion_csv_has_a_preview(self):
        (self.study/'validation_confusion.csv').write_text('class,0,1\ncat,8,2\n', encoding='utf-8')
        self.start()
        html = self.get('/api/history?study=alpha')['html']
        self.assertIn('<td>8</td>', html)

    def test_identical_adapter_metadata_does_not_replace_the_file(self):
        from recorder import atomic_json
        path = self.study/'experiment.json'
        atomic_json(path, {'name': 'trial'})
        with patch('recorder.os.replace') as replace:
            atomic_json(path, {'name': 'trial'})
            replace.assert_not_called()
        atomic_json(path, {'name': 'updated'})
        self.assertEqual(json.loads(path.read_text(encoding='utf-8')), {'name': 'updated'})

    def test_cross_study_resume_and_step_modes(self):
        self.write(self.run/'train.jsonl', dict(step=10, loss=.4), dict(step=11, loss=.3))
        self.write(self.studies/'beta'/'experiment.json', {'id': 'beta'})
        child = self.studies/'beta'/'runs'/'other'
        self.start()
        for field, first, mode, expected in [('run_id', 11, None, 'absolute'), ('run', 1, None, 'relative'),
                                              ('run_id', 20, 'relative', 'relative'), ('run_id', 10, 'absolute', 'absolute')]:
            source = {field: 'first', 'step': 10, 'checkpoint': 'ckpt.pt'}
            if mode:
                source['step_mode'] = mode
            self.write(child/'run.json', dict(id='second', resume_from=source))
            self.write(child/'train.jsonl', dict(step=first, loss=.25))
            link = self.get('/api/runs/second').get('continuation')
            self.assertIsNotNone(link)
            self.assertEqual((link['run_id'], link['step_mode'], link['train']), ('first', expected, [{'step': 10, 'loss': .4}]))
        self.write(self.results/'local'/'run.json', dict(resume_from={'run_id': 'first', 'step': 10}))
        self.assertEqual(self.get('/api/runs/local')['continuation']['run_id'], 'first')

    def test_hot_list_uses_cached_files_and_tracks_updates(self):
        self.write(self.run/'status.json', dict(status='COMPLETED', config={'seed': 0}))
        (self.run/'sample.png').write_bytes(b'image')
        self.start()
        first = self.get('/api/runs')[0]
        self.assertEqual((first['config'], first['artifacts']), ({'seed': 0}, ['sample.png']))
        with patch.object(Store, 'read', return_value={}) as detail:
            self.assertEqual(self.get('/api/runs')[0], first)
            detail.assert_not_called()
        self.write(self.run/'monitor.json', dict(status='RUNNING', heartbeat=time.time()))
        self.assertEqual(self.get('/api/runs')[0]['state'], 'RUNNING')
        self.write(self.run/'monitor.json', dict(status='RUNNING', heartbeat=10))
        self.assertEqual(self.get('/api/runs')[0]['state'], 'STALE')

    def test_csv_name_encoding_and_preview(self):
        name = '数据.csv'
        (self.study/name).write_text('name,value\n"<a,b>",1\n', encoding='utf-8')
        self.start()
        with urlopen(self.base+'/history/file?'+urlencode(dict(study='alpha', doc=name))) as response:
            self.assertEqual(response.headers['Content-Type'], 'text/csv; charset=utf-8')
            self.assertIn("filename*=UTF-8''%E6%95%B0%E6%8D%AE.csv", response.headers['Content-Disposition'])
        html = self.get('/api/history?study=alpha')['html']
        self.assertIn('<td>&lt;a,b&gt;</td>', html)

    def test_demo_failure_and_archive_matrix(self):
        _, studies = demo.populate(self.study)
        data = Store(studies/'latency'/'runs').detail('latency-batch')
        self.assertTrue(data['status'].get('error'))
        self.assertIn('90.00', (studies/'classification'/'REPORT.md').read_text(encoding='utf-8'))
        from history import archive_content, catalog
        html = archive_content(catalog(studies), 'classification', '')
        self.assertIn('真实类别', html)
        self.assertIn('4594', html)

    def test_unknown_chart_does_not_leave_empty_shell(self):
        path = self.root/'charts.yaml'
        path.write_text('defaults: {a: {type: typo, title: bad}, b: {type: loss, title: ok}}')
        data = {'telemetry': []}
        with patch('charts.REGISTRY', path):
            attach_charts(data, self.run, self.study, {})
        self.assertEqual([card['id'] for card in data['charts']], ['b'])
        self.assertTrue(data['warnings'])

    def test_validator_checks_all_rows_and_ids_without_writing(self):
        self.write(self.study/'runs'/'duplicate'/'run.json', {'id': 'first'})
        self.write(self.study/'runs'/'missing'/'run.json', {})
        self.write(self.run/'run.json', {'id': 'first', 'dataset': 'my-unknown-dataset',
                                        'resume_from': {'run_id': 'absent', 'step': 4}})
        (self.run/'val.jsonl').write_text('{"step":0,"a":0}\ninvalid\n')
        (self.run/'status.json').write_text('{"status":')
        stamps = lambda: {p: p.stat().st_mtime_ns for p in self.root.rglob('*')}
        before = stamps()
        check = self.validate()
        self.assertEqual(check.returncode, 1, check.stdout)
        for reason in ('重复', 'run.json', '缺少', 'val.jsonl:2', 'status.json', 'absent', 'my-unknown-dataset'):
            self.assertIn(reason, check.stdout)
        self.assertEqual(stamps(), before)

    def validate(self, *args):
        return subprocess.run([sys.executable, '-X', 'utf8', str(Path(server.__file__).with_name('validate.py')),
                               '--root', str(self.results), '--studies', str(self.studies), *args],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding='utf-8', timeout=10)

    def test_validator_accepts_minimal_protocol_and_rejects_bad_yaml(self):
        self.write(self.run/'val.jsonl', dict(step=0, metrics={'accuracy': 0}))
        config = self.root/'charts.yaml'
        config.write_text('datasets: [')
        self.assertEqual(self.validate('--charts', str(config)).returncode, 1)
        config.write_text('defaults: {bad: {type: nope, title: bad}}')
        self.assertEqual(self.validate('--charts', str(config)).returncode, 1)
        check = self.validate()
        self.assertEqual(check.returncode, 0, check.stdout)

    def test_cache_survives_switching_between_index_and_runtime(self):
        self.write(self.run/'val.jsonl', dict(step=1, metrics={'a': 1}))
        self.ex.index()
        self.ex.index(aggregate=False)
        with patch.object(Store, 'lines', return_value=[]) as lines:
            self.assertEqual(self.ex.index()['studies']['alpha'].get('metric'), 1)
            lines.assert_not_called()
        self.write(self.run/'val.jsonl', dict(step=22, metrics={'a': 22}))
        self.assertEqual(self.ex.index()['studies']['alpha']['metric'], 22)

    def test_experiment_formats_match_yaml_and_keep_raw_value(self):
        self.write(self.study/'experiment.json', {'dataset': 'cifar-10'})
        self.write(self.run/'status.json', {'status':'COMPLETED', 'validation': {'accuracy': .9}})
        record = self.ex.detail('alpha')
        self.assertEqual(record['metric'], .9)
        self.assertEqual(record.get('metric_format'), {'unit':'fraction', 'precision':2})
        self.assertEqual(record['runs'][0]['metric_formats']['validation']['accuracy'], record['metric_format'])

    def test_bad_metadata_does_not_break_sibling_studies(self):
        self.write(self.run/'status.json', {'status':['bad'], 'validation':{'acc':.5}})
        self.write(self.study/'experiment.json', {'primary_metric':[]})
        self.write(self.studies/'other'/'experiment.json', {'name':'OK'})
        self.write(self.studies/'research-route.json', {'questions':[{'title':'Missing id'}, None]})
        self.start()
        self.assertEqual(self.get('/api/experiments')['studies']['other']['name'], 'OK')

    def test_status_only_note_and_selected_log_do_not_disappear(self):
        self.write(self.run/'status.json', dict(status='INTERRUPTED', note='preempted', selected_step=2))
        self.write(self.run/'val.jsonl', dict(step=2, metrics={'acc': 0}), dict(step=4, metrics={'acc': .4}))
        record = self.ex.detail('alpha')
        self.assertEqual(record['metric'], 0)
        self.assertEqual(record['runs'][0].get('note'), 'preempted')
        self.assertEqual(record['runs'][0]['evaluation_step'], 2)

    def test_local_alias_points_to_real_parent_page(self):
        self.write(self.results/'parent-folder'/'run.json', dict(id='source-alias'))
        self.write(self.results/'parent-folder'/'train.jsonl', dict(step=1, loss=.5))
        self.write(self.run/'run.json', dict(id='first', resume_from={'run_id': 'source-alias','step':1}))
        self.write(self.run/'train.jsonl', dict(step=2, loss=.3))
        self.start()
        link = self.get('/api/runs/first')['continuation']
        self.assertEqual(link['run_id'], 'parent-folder')
        self.assertEqual(link['step_mode'], 'absolute')

    def test_port_conflict_has_actionable_error(self):
        with server.ObservatoryServer(('127.0.0.1', 0), server.BaseHTTPRequestHandler) as first:
            with subprocess.Popen([sys.executable, '-X', 'utf8', server.__file__, '--root', str(self.results),
                                   '--port', str(first.server_port)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  encoding='utf-8') as child:
                try:
                    output = child.communicate(timeout=2)[0]
                except subprocess.TimeoutExpired:
                    child.kill()
                    self.fail('second server bound the same port: '+child.communicate()[0])
            self.assertNotEqual(child.returncode, 0)
            self.assertIn('--port', output)
            self.assertIn('占用', output)

    def test_disconnect_during_navigation_does_not_attempt_a_second_response(self):
        handler_type = server.make_handler(Store(self.results))
        handler = handler_type.__new__(handler_type)
        handler.path = '/app.js'
        with patch.object(handler, 'file', side_effect=ConnectionAbortedError()), patch.object(handler, 'error') as error:
            handler.do_GET()
            error.assert_not_called()

    def test_invalid_receipt_is_visible_in_cached_list(self):
        (self.run/'status.json').write_text('bad-json')
        self.start()
        with self.assertLogs('experiments',level='WARNING'):
            records = self.get('/api/runs')
        self.assertTrue(any('status.json' in warning for warning in records[0]['warnings']))

    def test_selected_step_does_not_mislabel_validation_or_test(self):
        self.write(self.run/'status.json', {'status':'COMPLETED','selected_step':1,'test_step':2})
        self.write(self.run/'val.jsonl', {'step':1,'metrics':{'score':.01}},
                   {'step':2,'split':'test','metrics':{'score':.02}},
                   {'step':3,'metrics':{'score':.03}})
        record = self.ex.detail('alpha')['runs'][0]
        self.assertEqual((record['validation'], record['test']), ({'score':.01},{'score':.02}))

    def test_heartbeat_is_reevaluated_on_local_cache_hits(self):
        monitor = self.results/'local'/'monitor.json'
        self.write(monitor, {'status':'RUNNING','heartbeat':100})
        store = Store(self.results)
        with patch('store.time.time', return_value=105):
            self.assertEqual(store.runs()[0]['state'], 'RUNNING')
        with patch('store.time.time', return_value=230):
            self.assertEqual(store.runs()[0]['state'], 'STALE')
        self.write(monitor, {'status':'CANCELLED','heartbeat':231})
        self.assertEqual(store.runs()[0]['state'], 'CANCELLED')
