import os
import json
import tempfile
import time
import unittest
import threading
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from pathlib import Path

from store import Store
from recorder import Recorder
from server import make_handler


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.run = self.root / 'pilot'
        self.run.mkdir()
        self.put('status.json', {'status': 'RUNNING', 'config': {'steps': 20}})
        self.store = Store(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def put(self, name, value):
        (self.run / name).write_text(json.dumps(value), encoding='utf-8')

    def test_legacy_running_is_unknown(self):
        self.assertEqual(self.store.detail('pilot')['state'], 'UNCONFIRMED')

    def test_fresh_stale_and_terminal(self):
        self.put('monitor.json', {'status': 'RUNNING', 'heartbeat': time.time()})
        self.assertEqual(self.store.detail('pilot')['state'], 'RUNNING')
        self.put('monitor.json', {'status': 'RUNNING', 'heartbeat': time.time()-200})
        self.assertEqual(self.store.detail('pilot')['state'], 'STALE')
        self.put('monitor.json', {'status': 'FAILED', 'heartbeat': time.time()-200})
        self.assertEqual(self.store.detail('pilot')['state'], 'FAILED')

    def test_partial_jsonl_and_corruption_are_visible(self):
        (self.run / 'train.jsonl').write_text('{"step":1,"loss":2}\nbroken\n{"step":', encoding='utf-8')
        result = self.store.detail('pilot')
        self.assertEqual(result['train'], [{'step': 1, 'loss': 2}])
        self.assertTrue(result['warnings'])

    def test_paths_cannot_escape_or_download_weights(self):
        for name in ('..', '../secret', '/tmp', 'a/b'):
            with self.assertRaises(ValueError):
                self.store.detail(name)
        (self.run / 'model.pt').write_bytes(b'weights')
        with self.assertRaises(ValueError):
            self.store.artifact('pilot', 'model.pt')
        with self.assertRaises(ValueError):
            self.store.artifact('pilot', '../status.json')

    def test_training_history_exceeds_old_limits(self):
        path = self.run / 'train.jsonl'
        with path.open('w', encoding='utf-8') as f:
            for step in range(1, 15002):
                f.write(json.dumps({'step': step, 'loss': 1/step, 'padding': 'x'*600})+'\n')
        self.assertGreater(path.stat().st_size, 8_000_000)
        result = self.store.detail('pilot')
        self.assertEqual(result['train'][0]['step'], 1)
        self.assertEqual(result['train'][1]['step'], 3)
        self.assertEqual(result['train'][-1]['step'], 15001)
        self.assertEqual(len(result['train']), 7501)
        self.assertFalse(any('最近 5000' in w or '末尾 8 MB' in w for w in result['warnings']))

    def test_training_sampling_retains_latest_and_skips_partial(self):
        (self.run/'train.jsonl').write_text(
            ''.join(json.dumps({'step': s, 'loss': 1/s})+'\n' for s in range(1, 7))+'{"step":', encoding='utf-8')
        result = self.store.detail('pilot')
        self.assertEqual([r['step'] for r in result['train']], list(range(1, 7)))
        self.assertTrue(any('跳过 1 条' in w for w in result['warnings']))

    def test_training_sampling_boundary_and_peak(self):
        for count in (3, 10000, 10001):
            with self.subTest(count=count):
                (self.run/'train.jsonl').write_text(''.join(
                    json.dumps({'step': step, 'loss': 99 if step == 1 else 0})+'\n'
                    for step in range(count)), encoding='utf-8')
                detail = self.store.detail('pilot')
                points = detail['train']
                self.assertEqual((points[0]['step'], points[-1]['step']), (0, count-1))
                self.assertLessEqual(len(points), 10000)
                self.assertEqual(any('步' in w or '取一点' in w for w in detail['warnings']), count > 10000)
                if count <= 10000:
                    self.assertEqual(len(points), count)
                    self.assertEqual(points[1]['loss'], 99)

    def test_summary_keeps_validation_and_test_separate(self):
        records = [{'step': 10, 'split': 'dev', 'metrics': {'acc': .8}},
                   {'step': 11, 'split': 'test', 'metrics': {'acc': .2}}]
        result = Store.evaluations({}, records)
        self.assertEqual([(r['split'], r['step'], r['metrics']['acc']) for r in result],
                         [('validation', 10, .8), ('test', 11, .2)])
        self.assertEqual([r['split'] for r in Store.evaluations({}, records[1:])], ['test'])
        receipt = {'selected_step': 10, 'validation': {'acc': .8}, 'test': {'acc': .2}}
        self.assertEqual([r['step'] for r in Store.evaluations(receipt, records)], [10, 11])

    def test_selected_zero_and_nested_metrics_match(self):
        records = [{'step': 0, 'metrics': {'acc': .7}}, {'step': 1, 'metrics': {'acc': .8}}]
        for status in ({'selected_step': 0, 'best_step': 1}, {}):
            with self.subTest(status=status):
                result = Store.evaluations(dict(status, validation={'acc': .7}), records)
                self.assertEqual(result[0]['step'], 0)

    def test_continuation_uses_selected_source_step_instead_of_source_end(self):
        source = self.root/'source'
        source.mkdir()
        (source/'status.json').write_text(
            '{"status":"COMPLETED","steps":8,"validation":{"score":0.5}}', encoding='utf-8')
        (source/'val.jsonl').write_text(
            '{"step":2,"score":0.5}\n{"step":8,"score":0.25}\n', encoding='utf-8')
        (source/'train.jsonl').write_text(
            '{"step":1,"loss":0.8}\n{"step":2,"loss":0.5}\n{"step":8,"loss":0.25}\n', encoding='utf-8')
        self.put('status.json', {'status':'COMPLETED','config':{'init_task_checkpoint':'results/source/best.pt'}})
        link = self.store.detail('pilot')['continuation']
        self.assertEqual((link['run_id'], link['step']), ('source', 2))
        self.assertEqual([row['step'] for row in link['val']], [2])
        self.assertTrue(all(row['step'] <= 2 for row in link['train']))

    def test_symlink_outside_results_is_rejected(self):
        with tempfile.TemporaryDirectory() as other:
            outside=Path(other)/'outside.png'
            outside.write_bytes(b'not served')
            try:
                (self.run/'escape.png').symlink_to(outside)
            except OSError:
                self.skipTest('OS does not permit test symlinks')
            with self.assertRaises(ValueError):
                self.store.artifact('pilot','escape.png')

    def test_recorder_heartbeat_and_terminal(self):
        r = Recorder(self.run, {'steps': 20}, interval=.03)
        r.update(phase='training', step=2, allocated_gib=1.5)
        first = json.loads((self.run/'monitor.json').read_text())['heartbeat']
        time.sleep(.09)
        self.assertGreater(json.loads((self.run/'monitor.json').read_text())['heartbeat'], first)
        r.close('COMPLETED')
        result = self.store.detail('pilot')
        self.assertEqual(result['state'], 'COMPLETED')
        self.assertEqual(result['monitor']['step'], 2)
        self.assertEqual(result['telemetry'][-1]['allocated_gib'], 1.5)

    def test_nonfinite_json_is_rejected(self):
        (self.run/'train.jsonl').write_text('{"step": 1, "loss": NaN}\n')
        self.assertEqual(self.store.detail('pilot')['train'], [])


    def test_numeric_overflow_is_isolated_to_its_record(self):
        (self.run/'status.json').write_text('{"status":"RUNNING","overflow":1e999}', encoding='utf-8')
        result = self.store.runs()
        self.assertEqual(result[0]['state'], 'UNCONFIRMED')
        self.assertTrue(result[0]['warnings'])

    def test_training_and_benchmark_share_the_same_http_service(self):
        (self.run/'train.jsonl').write_text('{"step":1,"loss":0.21}\n')
        studies = self.root/'studies'
        study = studies/'latency'
        run = study/'runs'/'cpu'
        run.mkdir(parents=True)
        (study/'experiment.json').write_text('{"id":"latency"}')
        (study/'REPORT.md').write_text('# CPU timings')
        (run/'run.json').write_text('{"id":"cpu-bench","status":"COMPLETED"}')
        (run/'val.jsonl').write_text('{"step":3,"metrics":{"p95_ms":12.4}}\n')
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.store, studies))
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            def get(path):
                with urlopen(f'http://127.0.0.1:{server.server_port}{path}') as response:
                    return json.load(response)
            self.assertEqual({r['id'] for r in get('/api/runs')}, {'pilot', 'cpu-bench'})
            self.assertEqual(get('/api/runs/pilot')['train'][0]['loss'], .21)
            bench = get('/api/runs/cpu-bench')
            self.assertEqual(bench['val'][0]['metrics'], {'p95_ms': 12.4})
            self.assertEqual(bench['train'], [])
            self.assertEqual(bench['state'], 'COMPLETED')
            self.assertEqual(get('/api/experiments/latency')['runs'][0]['id'], 'cpu-bench')
            self.assertIn('CPU timings', get('/api/history?study=latency')['html'])
        finally:
            server.shutdown()
            worker.join()
            server.server_close()


    def test_registered_runs_and_revision_checked_edit(self):
        root = self.root/'experiments'
        results = root/'baseline-20261022'/'results'
        results.mkdir(parents=True)
        study = root/'example-20261125'
        (study/'try-1').mkdir(parents=True)
        (study/'experiment.json').write_text(
            '{"id":"example-20261125","name":"Example study","purpose":"original"}', encoding='utf-8')
        (study/'try-1'/'run.json').write_text(
            '{"id":"stable-run","host":"server-1","seed":7,"status":"COMPLETED"}', encoding='utf-8')

        def check(base):
            with urlopen(base + '/api/experiments') as response:
                self.assertIn(study.name, json.load(response)['studies'])
            endpoint = base + '/api/experiments/' + study.name
            with urlopen(endpoint) as response:
                record = json.load(response)
            self.assertEqual(record['runs'][0]['id'], 'stable-run')
            self.assertEqual(record['runs'][0]['host'], 'server-1')
            with urlopen(base + '/api/runtime') as response:
                entry = json.load(response)['records'][0]
                self.assertEqual(entry['study_id'], study.name)
                self.assertEqual(entry['study_name'], 'Example study')
            edit = dict(revision=record['revision'], purpose='shared', parents=[])
            request = Request(endpoint, method='PUT', data=json.dumps(edit).encode(),
                              headers={'Origin': base, 'Content-Type': 'application/json'})
            with urlopen(request) as response:
                self.assertEqual(json.load(response)['purpose'], 'shared')
            with urlopen(endpoint) as response:
                self.assertEqual(json.load(response)['purpose'], 'shared')
            with self.assertRaises(HTTPError) as error:
                urlopen(request)
            self.assertEqual(error.exception.code, 409)

        self.check_http(Store(results), check)

    def check_http(self, store, check):
        with ThreadingHTTPServer(('127.0.0.1', 0), make_handler(store, store.root.parent.parent if store.root.name=="results" else None)) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                check(f'http://127.0.0.1:{server.server_port}')
            finally:
                server.shutdown()
                thread.join()

    def test_incremental_inventory_tracks_changes_and_heartbeat(self):
        from experiments import Experiments
        from runtime import RuntimeRecords
        from history import catalog
        study = self.root/'trial-20261215'
        run = study/'runs'/'first'
        run.mkdir(parents=True)
        (study/'experiment.json').write_text('{"name":"Trial"}')
        (run/'run.json').write_text('{"id":"first"}')
        monitor = run/'monitor.json'
        monitor.write_text('{"status":"RUNNING","heartbeat":100}')
        ex = Experiments((self.root,), None)
        rt = RuntimeRecords(self.store, None, ex)
        def first():
            return next(row for row in rt.list()['records'] if row['id']=='first')
        with patch('store.time.time', return_value=110):
            self.assertEqual(first()['state'], 'RUNNING')
        scan = ex.scan()
        self.assertEqual(scan.archive, catalog(self.root))
        from experiments import read_object
        cached = scan.read(monitor, read_object)
        self.assertIs(ex.scan().read(monitor, read_object), cached)
        with patch('store.time.time', return_value=221):
            self.assertEqual(first()['state'], 'STALE')
        monitor.write_text('{"status":"COMPLETED"}')
        self.assertEqual(first()['state'], 'COMPLETED')
        (run/'val.jsonl').write_text('{}\n')
        self.assertTrue(any(v.startswith('val.jsonl:') for v in first()['revision']))
        second = study/'model'/'results'/'second'
        second.mkdir(parents=True)
        (second/'run.json').write_text('{"id":"second"}')
        self.assertIn('second', ex.run_entries())
        (second/'run.json').unlink()
        self.assertNotIn('second', ex.run_entries())
        monitor.unlink()
        self.assertEqual(first()['state'], 'UNCONFIRMED')

    def test_corrupt_runtime_index_degrades_without_hiding_records(self):
        (self.root/'observatory-deleted-runs.json').write_text('{truncated', encoding='utf-8')

        def check(base):
            with urlopen(base + '/api/runtime') as response:
                data = json.load(response)
            self.assertEqual(data['records'][0]['id'], 'pilot')
            self.assertTrue(data['warnings'])
            with self.assertRaises(HTTPError) as error:
                urlopen(base + '/api/runs/missing')
            self.assertEqual(error.exception.code, 404)
            self.assertEqual(error.exception.headers.get_content_type(), 'application/json')

        self.check_http(self.store, check)

    def test_registered_native_run_exposes_curves_under_stable_id(self):
        root = self.root/'experiments'
        results = root/'baseline-20261022'/'results'
        results.mkdir(parents=True)
        run = root/'example-20261125'/'runs'/'attempt-directory'
        run.mkdir(parents=True)
        (run.parents[1]/'experiment.json').write_text('{"id":"example-20261125"}', encoding='utf-8')
        (run/'run.json').write_text(
            '{"id":"stable-run","experiment_id":"example-20261125","host":"server-1"}', encoding='utf-8')
        (run/'status.json').write_text('{"status":"COMPLETED","step":2}', encoding='utf-8')
        (run/'train.jsonl').write_text('{"step":2,"loss":0.25}\n', encoding='utf-8')
        (run/'prediction_test_1.png').write_bytes(b'sample-image')

        def check(base):
            with urlopen(base + '/api/runtime') as response:
                record = json.load(response)['records'][0]
                self.assertEqual(record['data_url'], '/api/runs/stable-run')
            with urlopen(base + record['data_url']) as response:
                detail = json.load(response)
                self.assertEqual(detail['id'], 'stable-run')
                self.assertEqual(detail['host'], 'server-1')
                self.assertEqual(detail['train'], [{'step': 2, 'loss': .25}])
            with urlopen(base+'/api/artifacts/stable-run/prediction_test_1.png') as response:
                self.assertEqual(response.read(), b'sample-image')

        self.check_http(Store(results), check)

    def test_live_wrong_shape_preserves_last_valid_curve(self):
        from live import LiveExperiment

        live = LiveExperiment(self.root)
        snapshot = {'status': {'phase': 'TRAIN'}, 'running': True,
                    'curves': {'uniform': [{'epoch': 1, 'train_loss': .7, 'val_miou': .4}]}}
        with patch.object(live, 'read_remote', side_effect=[snapshot, []]):
            live.refresh()
            live.refresh()
        self.assertEqual(live.snapshot['curves'], snapshot['curves'])
        self.assertFalse(live.snapshot['connected'])
        self.assertTrue(live.snapshot['sync_error'])

    def test_live_snapshot_updates_and_retains_record_on_ssh_failure(self):
        from live import LiveExperiment

        live = LiveExperiment(self.root)
        first = {'status': {'phase': 'TRAIN', 'epoch': 1, 'batch': 33}, 'running': True, 'curves': {}}
        second = {'status': {'phase': 'TRAIN', 'epoch': 2, 'batch': 1}, 'running': True,
                  'curves': {'uniform': [{'epoch': 1, 'train_loss': .73, 'val_miou': .43}]}}
        with patch.object(live, 'read_remote', side_effect=[first, second, OSError('offline')]):
            live.refresh()
            self.assertEqual(live.snapshot['status']['batch'], 33)
            self.assertTrue(live.snapshot['connected'])
            live.refresh()
            self.assertEqual(live.snapshot['status']['epoch'], 2)
            synced_at = live.snapshot['synced_at']
            live.refresh()
        self.assertFalse(live.snapshot['connected'])
        self.assertEqual(live.snapshot['synced_at'], synced_at)
        self.assertEqual(live.snapshot['curves'], second['curves'])
        restored = LiveExperiment(self.root).snapshot
        self.assertFalse(restored['connected'])
        self.assertEqual(restored['status'], second['status'])

    def test_study_updates_use_reports_and_result_files(self):
        from history import catalog, publication_updates

        study = self.root / 'example-20261125'
        study.mkdir()
        for name, timestamp in [('REPORT.md', 100), ('curves.svg', 200), ('STATUS.md', 300)]:
            path = study / name
            path.write_text('# Example', encoding='utf-8')
            os.utime(path, (timestamp, timestamp))
        (study / 'status.json').write_text('{"phase":"TRAIN","time":350}', encoding='utf-8')
        self.assertEqual(publication_updates(catalog(self.root)), {
            study.name: {'updated_at': 200, 'report': 'REPORT.md'},
        })
        (study / 'status.json').write_text('{"phase":"COMPLETED","time":400}', encoding='utf-8')
        self.assertEqual(publication_updates(catalog(self.root))[study.name]['completed_at'], 400)


if __name__ == '__main__':
    unittest.main()
