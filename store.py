"""Bounded, read-only adapter for experiment results and telemetry."""
from collections import deque
import json
import math
from pathlib import Path, PurePosixPath
from threading import Lock
import time

from inventory import entries


def strict_json(text):
    def reject(value):
        raise ValueError('non-finite JSON: '+value)
    def parse_float(value):
        number = float(value)
        return number if math.isfinite(number) else reject(value)

    return json.loads(text, parse_constant=reject, parse_float=parse_float)


def monitor_state(monitor, status, metadata):
    state = monitor.get('status', status.get('status', metadata.get('status', metadata.get('state', 'UNCONFIRMED'))))
    if not isinstance(state, str):
        return 'UNCONFIRMED'
    if state == 'RUNNING':
        heartbeat = monitor.get('heartbeat')
        if not isinstance(heartbeat, (float, int)):
            return 'UNCONFIRMED'
        return 'RUNNING' if time.time()-heartbeat <= 120 else 'STALE'
    return state


REVISION_FILES = ('status.json', 'monitor.json', 'train.jsonl', 'val.jsonl', 'telemetry.jsonl',
                  'run.json', 'train_diag.jsonl', 'test.json', 'confusion_matrix.json', 'confusion_matrix.png')


class Store:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.train_cache = {}
        self.list_cache = {}
        self.cache_lock = Lock()

    def run_path(self, name):
        if not name or name in ('.', '..') or any(c in name for c in '/\\:'):
            raise ValueError('Invalid run id')
        path = (self.root/name).resolve()
        if path.parent != self.root or not path.is_dir():
            raise ValueError('Unknown run')
        return path

    @staticmethod
    def file(directory, name):
        path = (directory/name).resolve()
        if path.parent != directory:
            raise ValueError('File outside run')
        return path

    def read(self, directory, name, warnings):
        try:
            path = self.file(directory, name)
            if not path.exists():
                return {}
            if path.stat().st_size > 2_000_000:
                raise ValueError('Metadata exceeds 2 MB')
            data = strict_json(path.read_text(encoding='utf-8'))
            if not isinstance(data, dict):
                raise ValueError('Expected object')
            return data
        except (OSError, ValueError) as exc:
            warnings.append(f'{name}: {exc}')
            return {}

    def lines(self, directory, name, warnings):
        try:
            path = self.file(directory, name)
            if not path.exists():
                return []
            if name == 'train.jsonl':
                stat = path.stat()
                fingerprint = (stat.st_mtime_ns, stat.st_size)
                with self.cache_lock:
                    cached = self.train_cache.get(path)
                if cached and cached[0] == fingerprint:
                    warnings.extend(cached[2])
                    return cached[1]
                start = len(warnings)
                # Keep short histories intact. For long histories, sample a stable
                # prefix in a second pass so the response stays bounded.
                limit = 10_000
                result, bad, valid = [], 0, 0

                def parse_row(line):
                    row = strict_json(line)
                    if not isinstance(row, dict):
                        raise ValueError('Expected object')
                    return row

                with path.open('rb') as f:
                    for line in f:
                        try:
                            row = parse_row(line)
                        except (ValueError, UnicodeError):
                            bad += 1
                            continue
                        valid += 1
                        if valid <= limit:
                            result.append(row)
                    if valid > limit:
                        stride = (valid - 1 + limit - 2) // (limit - 1)
                        result.clear()
                        f.seek(0)
                        index = 0
                        for line in f:
                            try:
                                row = parse_row(line)
                            except (ValueError, UnicodeError):
                                continue
                            if index % stride == 0 or index == valid - 1:
                                result.append(row)
                            index += 1
                            if index == valid:
                                break
                if valid > limit:
                    warnings.append(f'{name}: 完整历史，共 {valid} 条；每 {stride} 条取一点，保留首末点（未平滑）')
                if bad:
                    warnings.append(f'{name}: 跳过 {bad} 条不完整或损坏记录')
                with self.cache_lock:
                    if len(self.train_cache) >= 12:
                        self.train_cache.pop(next(iter(self.train_cache)))
                    self.train_cache[path] = (fingerprint, result, warnings[start:])
                return result
            # Bound both I/O and returned points for long-running experiments.
            with path.open('rb') as f:
                size = path.stat().st_size
                if size > 8_000_000:
                    f.seek(size-8_000_000)
                    f.readline()
                    warnings.append(f'{name}: 仅展示末尾 8 MB')
                raw = f.read(8_000_000)
            lines = raw.splitlines(keepends=True)
            if len(lines) > 5000:
                warnings.append(f'{name}: 仅展示最近 5000 条')
            result = []
            bad = 0
            for line in deque(lines, maxlen=5000):
                try:
                    row = strict_json(line)
                    if not isinstance(row, dict):
                        raise ValueError('Expected object')
                    result.append(row)
                except (ValueError, UnicodeError):
                    bad += 1
            if bad:
                warnings.append(f'{name}: 跳过 {bad} 条不完整或损坏记录')
            return result
        except (OSError, ValueError) as exc:
            warnings.append(f'{name}: {exc}')
            return []

    def detail(self, name, series=True, *, include_source=True, resolve_source=None):
        directory = self.run_path(name)
        warnings = []
        status = self.read(directory, 'status.json', warnings)
        monitor = self.read(directory, 'monitor.json', warnings)
        metadata = self.read(directory, 'run.json', warnings)
        source = self.read(directory, 'observatory-import.json', warnings)
        state = monitor_state(monitor, status, metadata)
        result = dict(id=name, state=state, status=status, monitor=monitor,
                       note=metadata.get('note'),
                       host=metadata.get('host') or source.get('host') or monitor.get('host'),
                       config=monitor.get('config') or status.get('config') or metadata.get('config') or {}, warnings=warnings,
                      modified=directory.stat().st_mtime)
        if not series:
            result['revision'] = []
            for filename in REVISION_FILES:
                try:
                    stat = self.file(directory, filename).stat()
                except (OSError, ValueError):
                    continue
                result['revision'].append(f'{filename}:{stat.st_mtime_ns}:{stat.st_size}')
        result['artifacts'] = []
        for path in sorted(directory.iterdir()):
            try:
                self.artifact(name, path.name)
                result['artifacts'].append(path.name)
            except ValueError:
                pass
        if series:
            for key, filename in [('train', 'train.jsonl'), ('val', 'val.jsonl'), ('telemetry', 'telemetry.jsonl')]:
                result[key] = self.lines(directory, filename, warnings)
            session = monitor.get('session')
            if session:
                result['telemetry'] = [r for r in result['telemetry'] if r.get('session') == session]
            result['evaluations'] = self.evaluations(status, result['val'])
            if include_source:
                continuation = self.continuation(name, metadata, result, resolve_source)
                if continuation:
                    result['continuation'] = continuation
            if status.get('selected_epoch') and (directory/'SHA256_inventory.json').is_file():
                try:
                    inventory = strict_json(self.file(directory, 'SHA256_inventory.json').read_text(encoding='utf-8'))
                    best = next((item for item in inventory if isinstance(item, dict)
                                 and str(item.get('path', '')).endswith('/best.pt')), None)
                    if best:
                        result['checkpoint'] = {'name': 'best.pt', 'sha': best.get('sha256')}
                except (OSError, ValueError, TypeError):
                    warnings.append('无法读取选中检查点摘要')
        return result

    def source_detail(self, source_id):
        try:
            return self.detail(source_id, include_source=False)
        except ValueError:
            # Local URLs retain the directory name, even if run.json declares an alias.
            for path in self.root.iterdir():
                if not path.is_dir() or path.is_symlink() or path.resolve().parent != self.root:
                    continue
                run = self.read(path.resolve(), 'run.json', [])
                if run.get('id', run.get('run_id')) == source_id:
                    return self.detail(path.name, include_source=False)
            raise

    def continuation(self, name, metadata, result, resolve_source):
        source = metadata.get('resume_from')
        mode = None
        if isinstance(source, dict):
            source_id = source.get('run_id') or source.get('run')
            mode = source.get('step_mode')
            step = source.get('step')
            checkpoint = source.get('checkpoint')
            if type(step) is not int or step <= 0:
                return None
        else:
            config = result['config']
            checkpoint_path = config.get('init_task_checkpoint') if isinstance(config, dict) else None
            if not isinstance(checkpoint_path, str):
                return None
            parts = PurePosixPath(checkpoint_path.replace('\\', '/')).parts
            if len(parts) < 3 or parts[-3] != 'results' or parts[-1] not in ('best.pt', 'final.pt'):
                return None
            source_id, checkpoint = parts[-2:]
            step = None
        if not isinstance(source_id, str) or not source_id or source_id == metadata.get('id', metadata.get('run_id', name)):
            return None
        try:
            prior = (resolve_source or self.source_detail)(source_id)
        except (OSError, ValueError, KeyError):
            if isinstance(source, dict):
                result['warnings'].append(f'找不到续训来源 {source_id}')
            return None
        if step is None and checkpoint == 'best.pt':
            receipt = prior['status']
            if receipt.get('validation') or receipt.get('selected_step') or receipt.get('best_step'):
                step = next((row['step'] for row in prior['evaluations'] if row['split'] == 'validation'), None)
        if step is None and checkpoint == 'final.pt':
            step = prior['status'].get('steps', prior['status'].get('step'))
        if type(step) is not int or step <= 0:
            return None
        def through(rows):
            return [row for row in rows if type(row.get('step')) is int and row['step'] <= step]
        if mode not in ('absolute', 'relative'):
            first = next((r['step'] for key in ('train', 'val') for r in result[key]
                          if type(r.get('step')) is int), None)
            mode = 'absolute' if first is not None and first > step else 'relative'
        return dict(run_id=prior['id'], checkpoint=checkpoint, step=step, step_mode=mode,
                    train=through(prior['train']), val=through(prior['val']))

    @staticmethod
    def evaluations(status, validation):
        rows = {'validation': [], 'test': []}
        for row in validation:
            split = row.get('split')
            if split in (None, '', 'validation', 'valid', 'val', 'dev', 'development'):
                rows['validation'].append(row)
            elif split == 'test':
                rows['test'].append(row)

        epoch = status.get('selected_epoch')
        if epoch is None:
            epoch = status.get('best_epoch')
        selected = status.get('selected_step')
        if selected is None:
            selected = status.get('best_step')

        result = []
        for split, samples in rows.items():
            final = status.get(split)
            if split == 'validation' and not final:
                final = status.get('full_time_validation')
            step = status.get('test_step') if split == 'test' else selected
            sample_epoch = epoch
            if isinstance(final, dict) and final:
                if isinstance(final.get('metrics'), dict):
                    final = final['metrics']
                if step is None:
                    matches = [r for r in samples if isinstance(r.get('metrics', r), dict)
                               and all(r.get('metrics', r).get(k) == v for k, v in final.items())]
                    if len(matches) == 1:
                        step = matches[0].get('step')
                        sample_epoch = matches[0].get('epoch', epoch)
                if step is None and epoch is not None:
                    step = next((r.get('step') for r in reversed(samples) if r.get('epoch') == epoch), None)
                if step is None and split == 'test' and not samples:
                    step = selected
                if step is not None:
                    sample = next((r for r in reversed(samples) if r.get('step') == step), {})
                    values = sample.get('metrics', sample)
                    if isinstance(values, dict):
                        # Preserve the receipt's field order for automatic primary metric selection.
                        extra = {k: v for k, v in values.items() if k not in final and k not in ('step', 'epoch', 'split')}
                        final = {**final, **extra}
                    sample_epoch = sample.get('epoch', sample_epoch)
            elif samples:
                sample = next((r for r in reversed(samples) if step is not None and r.get('step') == step), samples[-1])
                final = sample.get('metrics', sample)
                step, sample_epoch = sample.get('step'), sample.get('epoch')
            if isinstance(final, dict) and final:
                result.append(dict(split=split, metrics=final, epoch=sample_epoch, step=step))
        return result

    def runs(self):
        result = []
        previous, current = self.list_cache, {}
        for name, info in entries(self.root):
            if info is not None:
                continue
            files = {key: (s.st_mtime_ns, s.st_size, s.st_ctime_ns, s.st_ino)
                     for key, s in entries(self.root/name) if s is not None}
            if not files.keys() & {'run.json', 'status.json', 'monitor.json', 'train.jsonl', 'val.jsonl'}:
                continue
            saved = previous.get(name)
            if saved and saved[0] == files:
                run = saved[1]
                if run['state'] in ('RUNNING', 'STALE'):
                    run = {**run, 'state': monitor_state(run['monitor'], run['status'], {'status': 'RUNNING'})}
            else:
                try:
                    run = self.detail(name, series=False)
                except (OSError, ValueError):
                    continue
            result.append(run)
            current[name] = (files, run)
        self.list_cache = current
        return sorted(result, key=lambda r: r['modified'], reverse=True)

    def artifact(self, run, name):
        if '/' in name or '\\' in name or Path(name).suffix.lower() not in ('.png', '.jpg', '.jpeg'):
            raise ValueError('Only run images are served')
        path = self.file(self.run_path(run), name)
        if not path.is_file() or path.stat().st_size > 20_000_000:
            raise ValueError('Image unavailable')
        return path
