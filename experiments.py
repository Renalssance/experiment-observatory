"""Join local experiment declarations, published evidence and execution IDs."""
import csv
import hashlib
import json
import logging
import re
from datetime import datetime
from threading import Lock

from history import REPORTS, STUDY, is_asset, publication_updates, url
from inventory import InventoryReader, entries
from recorder import atomic_json
from store import Store, strict_json

LOG = logging.getLogger(__name__)
ID = re.compile(r'[a-zA-Z0-9_.-]+')
EDITABLE = ('purpose', 'requirement', 'description', 'parents')


class RevisionConflict(ValueError):
    pass


def read_object(path):
    if path.is_symlink():
        return {}
    try:
        value = strict_json(path.read_text(encoding='utf-8-sig'))
        if isinstance(value, dict):
            return value
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        LOG.warning('无法读取观测台记录 %s', path.name)
        return {}
    LOG.warning('观测台记录应为 JSON 对象 %s', path.name)
    return {}


def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value) and value not in ('.', '..')


class Experiments:
    def __init__(self, roots, live=None):
        self.live = live
        self.roots = roots
        self.lock = Lock()
        self.stores = {}

        self.reader = InventoryReader()

    def directories(self):
        for root in self.roots:
            for name, info in entries(root):
                if info is None and valid_id(name):
                    path = root/name
                    if STUDY.fullmatch(name) or (path/'experiment.json').is_file():
                        yield path

    def scan(self, *, fresh=False):
        return self.reader.scan(self.directories, fresh=fresh)

    def index(self, snapshot=None):
        snapshot = snapshot or self.scan()
        paths = {p.name: p for p in snapshot.folders}
        archived = snapshot.archive
        publications = publication_updates(archived, snapshot)
        studies = {}
        for key, path in paths.items():
            manifest = snapshot.read(path/'experiment.json', read_object, {})
            if not manifest and key not in archived:
                continue
            if manifest and manifest.get('id', key) != key:
                LOG.warning('实验登记 ID 与目录不一致 %s', key)
                continue
            files = archived.get(key, {})
            publication = publications.get(key, {})
            state = snapshot.read(path/'status.json', read_object, {})
            record = {**manifest, 'id': key}
            record.pop('runs', None)
            date = STUDY.fullmatch(key)
            date = date[1] if date else ''
            if date:
                date = f'{date[:4]}-{date[4:6]}-{date[6:]}'
            raw_parents = manifest.get('parents', [manifest['parent']] if 'parent' in manifest else [])
            if not isinstance(raw_parents, list):
                raw_parents = []
            record.update(name=record.get('name') or key, date=record.get('date') or date,
                          kind=record.get('kind') or '', place=record.get('place') or '',
                          scope=record.get('scope') or [], parents=[p for p in raw_parents if valid_id(p)],
                          requirement=record.get('requirement', manifest.get('request_summary', '')),
                          status=state.get('phase') or state.get('status') or ('COMPLETED' if record.get('completed') else 'UNCONFIRMED'),
                          report=publication.get('report') or (record.get('report') if record.get('report') in files else ''),
                          updated_at=publication.get('updated_at'),
                          completed_at=publication.get('completed_at'),
                          attachments=[dict(name=name, url=url(key, name, True)) for name, path in files.items()
                                       if is_asset(path) and name != 'status.json'])
            if key not in archived and record.get('report') in REPORTS:
                record['report'] = ''
            if isinstance(record.get('completed'), str) and not record['completed_at']:
                try:
                    record['completed_at'] = datetime.fromisoformat(record['completed']+'T00:00:00+08:00').timestamp()
                except ValueError:
                    pass
            record['archive_available'] = key in archived
            record['editable'] = bool(manifest)
            if record['editable']:
                edits = snapshot.read(path/'observatory-edit.json', read_object, {})
                record.update({field: edits[field] for field in EDITABLE if field in edits})
                fingerprint = json.dumps([manifest, edits], sort_keys=True, ensure_ascii=False).encode()
                record['revision'] = hashlib.sha256(fingerprint).hexdigest()
            studies[key] = record
        for record in studies.values():
            record['parents'] = [p for p in record['parents'] if isinstance(p, str) and p in studies]
        route = next((read_object(root/'research-route.json') for root in self.roots
                      if (root/'research-route.json').is_file()), {})
        questions = []
        for question in route.get('questions', []):
            members = [key for key, study in studies.items() if key in question.get('studies', [])
                       or question['id'] in study.get('question_ids', [])]
            questions.append(dict(id=question['id'], title=question['title'], studies=members))
        return dict(studies=studies, questions=questions, aliases=route.get('aliases', {}),
                    live_study=self.live.directory.name if self.live else None)

    def run_entries(self, study=None, snapshot=None):
        snapshot = snapshot or self.scan()
        runs = {}
        for folder, directories in snapshot.runs.items():
            if study and folder.name != study:
                continue
            for directory in sorted(directories):
                run = snapshot.read(directory/'run.json', read_object, {})
                key = run.get('id', run.get('run_id'))
                if not valid_id(key) or run.get('experiment_id', folder.name) != folder.name:
                    continue
                status = snapshot.read(directory/'status.json', read_object, {})
                selected = snapshot.read(directory/'selected.json', read_object, {})
                native = any(directory/name in snapshot.files for name in ('monitor.json', 'train.jsonl', 'val.jsonl'))
                record = {**run, 'id': key, 'study_id': folder.name, 'native_series': native,
                             'state': status.get('status') or status.get('phase') or run.get('state')
                             or run.get('status') or ('COMPLETED' if selected else 'UNCONFIRMED'),
                             'group': run.get('group') or run.get('method'), 'selected': selected,
                             'updated_at': status.get('time')}
                previous = runs.get(key)
                if not previous or native or not previous[0]['native_series']:
                    runs[key] = (record, directory)
        return runs

    def registered_runs(self, study=None, snapshot=None):
        return [record for record, _ in self.run_entries(study, snapshot).values()]

    def native_store(self, directory):
        container = directory.parent
        with self.lock:
            if container not in self.stores:
                if len(self.stores) >= 16:
                    self.stores.pop(next(iter(self.stores)))
                self.stores[container] = Store(container)
            return self.stores[container]

    def native_run(self, record, directory, *, series=True):
        result = self.native_store(directory).detail(directory.name, series=series)
        return {**result, 'id': record['id'], 'study_id': record['study_id'],
                'host': record.get('host') or result['host'],
                'state': record['state'] if result['state'] == 'UNCONFIRMED' else result['state']}

    def detail(self, key, *, index=None, store=None, snapshot=None):
        snapshot = snapshot or self.scan()
        data = index if index is not None else self.index(snapshot)
        if key not in data['studies']:
            raise KeyError(key)
        record = dict(data['studies'][key])
        runs = self.registered_runs(key, snapshot)
        if record.get('primary_run') and store:
            try:
                primary = store.detail(record['primary_run'])
            except (OSError, ValueError):
                pass
            else:
                runs.append(dict(id=primary['id'], state=primary['state'], host=primary['host'],
                                 seed=primary['config'].get('seed'), evaluations=primary['evaluations']))
                record['primary'] = {k: primary.get(k) for k in ('id', 'state', 'host', 'evaluations', 'checkpoint')}
                record['primary']['training'] = [[row['step'], row['loss']] for row in primary['train']
                                                 if type(row.get('step')) in (int, float) and type(row.get('loss')) in (int, float)]
                metric = record.get('primary_metric')
                if not metric:
                    for row in reversed(primary['val']):
                        metric = next((k for k,v in row.get('metrics', row).items()
                                       if k not in ('step','epoch') and type(v) in (float,int)), None)
                        if metric:
                            break
                record['primary']['metric'] = metric
                record['primary']['validation'] = [[row['step'], row.get('metrics', row)[metric]] for row in primary['val']
                                                   if type(row.get('step')) in (int,float) and
                                                   type(row.get('metrics', row).get(metric)) in (int,float)]
        folder = next((path for path in reversed(snapshot.folders) if path.name == key), None)
        if folder:
            if key == 'full-ib-20261125':
                test = read_object(folder/'test.json')
                for run in runs:
                    group = run['group']
                    epoch = run['selected'].get('epoch')
                    values = read_object(folder/group/f'epoch-{epoch}.json') if valid_id(group) and type(epoch) is int else {}
                    run['validation'] = values.get('val', {}).get('miou')
                    run['test'] = test.get(group, {}).get('miou')
                    run['test_loss'] = test.get(group, {}).get('ce')
                    if type(epoch) is int:
                        run['evaluation_step'] = epoch * ((record['samples'][0] + 3) // 4) if record.get('samples') else None
            record['comparison'] = record.get('comparison') or self.comparison(folder, files=record.get('csv'),
                                                   checkpoints=record.get('checkpoints'))
        return {**record, 'runs': runs}

    @staticmethod
    def comparison(folder, files, checkpoints=None):
        records = {}
        if files == 'trajectory.csv' and (folder/files).is_file():
            with (folder/files).open(encoding='utf-8-sig', newline='') as source:
                for row in csv.DictReader(source):
                    try:
                        key = (int(row['K']), row['arm'], int(row['seed']))
                        point = (int(row['step']), float(row['miou_pct']), float(row['fixed_ce']))
                        if not all(float('-inf') < value < float('inf') for value in point):
                            continue
                    except (ValueError, KeyError, TypeError):
                        continue
                    records.setdefault(key, {})[point[0]] = point
        if checkpoints:
            for path in folder.glob('k*/results/*/history.json'):
                if not path.resolve().is_relative_to(folder.resolve()):
                    continue
                try:
                    group, seed = path.parent.name.rsplit('-', 1)
                    budget = int(path.parents[2].name[1:])
                    if str(budget) not in checkpoints:
                        continue
                    rows = strict_json(path.read_text(encoding='utf-8'))
                    points = {int(row['step']): (int(row['step']), 100*row['miou'], row['fixed_ce'])
                              for row in rows}
                    records[(budget, group, int(seed))] = points
                except (OSError, KeyError, TypeError, ValueError):
                    LOG.warning('无法读取续训曲线 %s', path.parent.name)
        return [dict(budget=k, group=group, seed=seed, points=sorted(points.values()))
                for (k, group, seed), points in sorted(records.items())]

    def edit(self, key, body):
        with self.lock:
            data = self.index(self.scan(fresh=True))
            record = data['studies'].get(key)
            if not record or not record['editable']:
                raise KeyError(key)
            if body.get('revision') != record['revision']:
                raise RevisionConflict('实验档案已更新，请重新打开后保存')
            changes = {field: body[field] for field in EDITABLE if field in body}
            if not changes:
                raise ValueError('没有可保存的字段')
            for field in changes.keys() - {'parents'}:
                if not isinstance(changes[field], str) or len(changes[field]) > 10000:
                    raise ValueError('文本字段格式无效')
            if 'parents' in changes:
                parents = changes['parents']
                known = data['studies']
                if not isinstance(parents, list) or not all(isinstance(p, str) and p in known for p in parents):
                    raise ValueError('上游实验不存在')
                pending, visited = list(parents), set()
                while pending:
                    parent = pending.pop()
                    if parent == key:
                        raise ValueError('实验血缘不能形成环')
                    if parent not in visited:
                        visited.add(parent)
                        pending.extend(known[parent]['parents'])
                changes['parents'] = list(dict.fromkeys(parents))
            folder = next(path for path in reversed(list(self.directories())) if path.name == key)
            path = folder/'observatory-edit.json'
            atomic_json(path, {**read_object(path), **changes})
            return self.index(self.scan(fresh=True))['studies'][key]
