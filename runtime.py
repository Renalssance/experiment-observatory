"""List linked runtime records and keep local, reversible deletions."""
from threading import Lock
from urllib.parse import quote, urlencode

from history import url as archive_url
from recorder import atomic_json
from store import strict_json, REVISION_FILES
from experiments import run_metadata


class RuntimeRecords:
    def __init__(self, store, live, experiments=None):
        self.store = store
        self.live = live
        self.experiments = experiments
        self.path = store.root / 'observatory-deleted-runs.json'
        self.lock = Lock()

    @staticmethod
    def _summary(snapshot, directory, run, *, full=False):
        files = snapshot.run_files[directory]
        warnings = []

        def metadata(name):
            if name not in files:
                return {}
            data, issue = snapshot.read(directory/name, run_metadata)
            if issue:
                warnings.append(issue)
            return data

        monitor = metadata('monitor.json')
        revision = []
        for name in REVISION_FILES:
            info = files.get(name)
            if info:
                revision.append(f'{name}:{info.st_mtime_ns}:{info.st_size}')
        summary = dict(state=run['state'],
                       host=run.get('host') or metadata('observatory-import.json').get('host') or monitor.get('host'),
                       monitor=monitor, revision=revision)
        if full:
            status = metadata('status.json')
            summary.update(id=run['id'], study_id=run['study_id'], status=status,
                           config=monitor.get('config') or status.get('config') or run.get('config') or {},
                           modified=max(info.st_mtime for info in files.values()),
                           artifacts=sorted(name for name, info in files.items() if info.st_size <= 20_000_000
                                            and name.lower().endswith(('.png', '.jpg', '.jpeg'))),
                           warnings=warnings)
        return summary

    def runs(self):
        """Full public summaries, including hidden runs, without reading time series."""
        runs = {run['id']: run for run in self.store.runs()}
        if self.experiments:
            snapshot = self.experiments.scan()
            for key, (run, directory) in self.experiments.run_entries(snapshot=snapshot).items():
                runs[key] = self._summary(snapshot, directory, run, full=True)
        return list(runs.values())

    def _records(self, index=None, snapshot=None):
        for run in self.store.runs():
            run_id = run['id']
            started = run['monitor'].get('started')
            yield dict(id=run_id, name=run_id, kind='baseline', host=run['host'],
                       study_id="local", state=run['state'], time=started or run['modified'],
                       revision=run['revision'],
                       time_label='开始' if started else '记录',
                       data_url='/api/runs/' + quote(run_id, safe=''),
                       detail_url=None, archive_url=None)
        if self.experiments:
            snapshot = snapshot or self.experiments.scan()
            for run, directory in self.experiments.run_entries(snapshot=snapshot).values():
                key = run['study_id']
                study = (index or {}).get('studies', {}).get(key, {})
                native = run['native_series']
                source = self._summary(snapshot, directory, run) if native else {}
                yield dict(id=run['id'], name=run.get('name') or run.get('group') or run['id'],
                           kind='baseline' if native else 'registered', study_id=key,
                           state=source.get('state', run['state']), host=source.get('host', run.get('host')),
                           time=source.get('monitor', {}).get('started') or run.get('updated_at'),
                           time_label='开始' if source.get('monitor', {}).get('started') else '记录',
                           revision=source.get('revision'),
                           data_url='/api/runs/' + quote(run['id'], safe=''),
                           detail_url=f'/experiments/{quote(key, safe="")}',
                           archive_url=archive_url(key) if study.get('archive_available') else None)
        if self.live:
            snapshot = self.live.snapshot
            status = snapshot.get('status', {})
            phase = status.get('phase')
            terminal = phase in ('COMPLETED', 'FAILED')
            state = phase if terminal else 'RUNNING' if snapshot.get('running') else 'UNCONFIRMED'
            yield dict(id=self.live.directory.name, name=(index or {}).get('studies', {}).get(self.live.directory.name, {}).get('name', self.live.directory.name), kind='campaign',
                       study_id=self.live.directory.name, state=state, time=status.get('time'),
                       time_label={'COMPLETED': '完成', 'FAILED': '失败'}.get(phase, '记录'),
                       data_url=f'/api/live/{self.live.directory.name}', detail_url=f'/experiments/{self.live.directory.name}',
                       archive_url=archive_url(self.live.directory.name))

    def _deleted(self):
        try:
            deleted = strict_json(self.path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return []
        if not isinstance(deleted, list) or not all(isinstance(item, str) for item in deleted):
            raise ValueError('Invalid runtime index')
        return deleted

    def list(self, snapshot=None, index=None):
        warnings = []
        try:
            with self.lock:
                deleted = self._deleted()
        except (OSError, ValueError):
            deleted = []
            warnings.append('隐藏记录索引无法读取，暂时显示全部运行。')
        snapshot = snapshot or (self.experiments.scan() if self.experiments else None)
        index = index or (self.experiments.index(snapshot, aggregate=False) if self.experiments else None)
        studies = index['studies'] if index else {}
        runs = {record['id']: record for record in self._records(index, snapshot)}
        for record in runs.values():
            study_id = record['study_id']
            fallback = ('本地运行' if study_id == 'local' else
                        record['name'] if record['kind'] == 'campaign' else study_id)
            record['study_name'] = studies.get(study_id, {}).get('name') or fallback
        visible = sorted((record for key, record in runs.items() if key not in deleted),
                         key=lambda record: (record['kind'] == 'campaign',
                                             record['time'] if type(record['time']) in (float, int) else 0),
                         reverse=True)
        last_deleted = next((runs[key] for key in reversed(deleted) if key in runs), None)
        return {'records': visible, 'last_deleted': last_deleted, 'warnings': warnings}

    def set_visible(self, run_id, visible):
        if not any(record['id'] == run_id for record in self._records()):
            raise KeyError(run_id)
        with self.lock:
            deleted = self._deleted()
            if visible and run_id in deleted:
                deleted.remove(run_id)
            elif not visible and run_id not in deleted:
                deleted.append(run_id)
            else:
                return
            atomic_json(self.path, deleted)

    def archive_links(self, snapshot=None, index=None):
        return {record['study_id']: '/runs?' + urlencode({'study': record['study_id']})
                for record in self.list(snapshot, index)['records']}
