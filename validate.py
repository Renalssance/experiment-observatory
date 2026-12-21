"""Check observatory inputs without starting the service or changing any data."""
import argparse
from pathlib import Path

import charts
from experiments import Experiments, valid_id
from inventory import entries
from store import strict_json


class Validator:
    def __init__(self):
        self.errors = self.warnings = self.count = 0
        self.ids = {}
        self.parents = []
        self.checked_charts = set()

    def issue(self, path, message, *, warning=False):
        self.errors += not warning
        self.warnings += warning
        print(f'{"提示" if warning else "错误"}  {path}  {message}')

    def metadata(self, path):
        try:
            if path.is_symlink() or path.stat().st_size > 2_000_000:
                raise ValueError('不读取符号链接或超过 2 MB 的元数据')
            data = strict_json(path.read_text(encoding='utf-8-sig'))
            if not isinstance(data, dict):
                raise ValueError('应为 JSON 对象')
            return data
        except (ValueError, OSError) as exc:
            self.issue(path, str(exc))
            return {}

    def log(self, path):
        try:
            with path.open('rb') as source:
                for line_no, line in enumerate(source, 1):
                    try:
                        row = strict_json(line)
                        if not isinstance(row, dict):
                            raise ValueError('应为 JSON 对象')
                        if path.name != 'telemetry.jsonl' and type(row.get('step')) not in (int, float):
                            raise ValueError('缺少数值 step')
                        if 'metrics' in row and not isinstance(row['metrics'], dict):
                            raise ValueError('metrics 应为对象')
                    except ValueError as exc:
                        self.issue(f'{path}:{line_no}', str(exc))
        except OSError as exc:
            self.issue(path, str(exc))

    def run(self, folder, files, config, study=None, manifest=None):
        self.count += 1
        path = folder/'run.json'
        run = self.metadata(path) if 'run.json' in files else {}
        key = run.get('id', run.get('run_id'))
        if study:
            if not valid_id(key):
                self.issue(path, '缺少或无效的运行 id')
            if run.get('experiment_id', study.name) != study.name:
                self.issue(path, 'experiment_id 与实验目录不一致')
        for alias in {k for k in (key, None if study else folder.name) if isinstance(k, str) and k}:
            if alias in self.ids:
                self.issue(path, f'运行 ID 重复 {alias}，另一处在 {self.ids[alias]}')
            self.ids[alias] = folder
        if 'resume_from' in run:
            link = run['resume_from']
            if not isinstance(link, dict):
                self.issue(path, 'resume_from 应为对象')
            else:
                parent = link.get('run_id') or link.get('run')
                self.parents.append((folder, parent))
                if type(link.get('step')) is not int or link['step'] <= 0:
                    self.issue(path, 'resume_from.step 应为正整数')
                if link.get('step_mode', 'relative') not in ('relative', 'absolute'):
                    self.issue(path, 'step_mode 应为 relative 或 absolute')
        meta = {}
        for name in ('status.json', 'monitor.json', 'selected.json', 'test.json'):
            if name in files:
                meta[name] = self.metadata(folder/name)
        for name in ('val.jsonl', 'train.jsonl', 'train_diag.jsonl', 'telemetry.jsonl'):
            if name in files:
                self.log(folder/name)
        monitor, status = meta.get('monitor.json', {}), meta.get('status.json', {})
        if monitor.get('status', status.get('status', run.get('status'))) == 'RUNNING' and type(monitor.get('heartbeat')) not in (int,float):
            self.issue(folder, '运行中但缺少有效的 monitor.json 心跳', warning=True)
        if config is None:
            return
        settings = monitor.get('config') or status.get('config') or run.get('config')
        settings = settings if isinstance(settings, dict) else {}
        dataset = run.get('dataset') or settings.get('dataset') or (manifest or {}).get('dataset')
        if isinstance(dataset, dict):
            dataset = dataset.get('name') or dataset.get('id')
        name = charts.normalize(dataset)
        match = (name, study.name if study else str(run.get('experiment_id', '')))
        if match in self.checked_charts:
            return
        self.checked_charts.add(match)
        for group in (config, config.get('summaries', {})):
            registered = {charts.normalize(key) for key in group.get('datasets', {})}
            if dataset and name not in registered and match[1] not in group.get('experiments', {}):
                self.issue(folder, f'{dataset} 未匹配专用图表或摘要，请核对 YAML 键或使用默认配置', warning=True)
                break
        detail = dict(telemetry=[], config=settings, warnings=[])
        charts.attach_charts(detail, folder, study, run)
        for warning in detail['warnings']:
            if warning.startswith('charts.yaml'):
                self.issue(folder, warning)

    def check(self, root, studies):
        try:
            config = charts.read_registry([])
        except (OSError, ValueError, RecursionError) as exc:
            self.issue(charts.REGISTRY, str(exc))
            config = None
        for name, info in entries(root):
            if info is not None:
                continue
            files = {key for key, stat in entries(root/name) if stat is not None}
            if files & {'run.json', 'status.json', 'monitor.json', 'train.jsonl', 'val.jsonl'}:
                self.run(root/name, files, config)
        if studies:
            snapshot = Experiments((studies,)).scan()
            for name, info in entries(studies):
                if info is None and (studies/name/'runs').is_dir() and studies/name not in snapshot.folders:
                    self.issue(studies/name, '缺少 experiment.json 或实验目录名无效')
            for study in snapshot.folders:
                manifest = self.metadata(study/'experiment.json') if study/'experiment.json' in snapshot.files else {}
                if manifest.get('id', study.name) != study.name:
                    self.issue(study, '实验 id 与目录名不一致')
                if 'parents' in manifest and not isinstance(manifest['parents'], list):
                    self.issue(study, 'parents 应为数组')
                for directory in snapshot.runs.get(study, []):
                    self.run(directory, snapshot.run_files[directory], config, study, manifest)
                for key, info in entries(study):
                    if key == 'runs' and info is None:
                        for name, sub_info in entries(study/key):
                            if sub_info is None and study/key/name not in snapshot.run_files:
                                self.issue(study/key/name, '缺少 run.json')
            route = studies/'research-route.json'
            if route.exists():
                self.metadata(route)
        for child, parent in self.parents:
            if not isinstance(parent, str) or parent not in self.ids or self.ids[parent] == child:
                self.issue(child/'run.json', f'无效或找不到续训来源 {parent}')
        print(f'已检查 {self.count} 次运行，{self.errors} 个错误，{self.warnings} 条提示。')
        return int(bool(self.errors))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--studies', type=Path)
    parser.add_argument('--charts', type=Path, default=charts.REGISTRY)
    args = parser.parse_args()
    for path in (args.root, args.studies):
        if path and not path.is_dir():
            parser.error(f'目录不存在 {path}')
    charts.REGISTRY = args.charts.resolve()
    return Validator().check(args.root.resolve(), args.studies.resolve() if args.studies else None)


if __name__ == '__main__':
    raise SystemExit(main())
