"""Read the local chart registry and only the requested run's extra data."""
import csv
from functools import lru_cache
import math
from pathlib import Path
import re

import yaml

from store import Store

REGISTRY = Path(__file__).with_name('charts.yaml')
_last_valid = {}


@lru_cache(maxsize=2)
def registry(path, stamp):
    try:
        return yaml.safe_load(path.read_text(encoding='utf-8')) or {}
    except yaml.YAMLError as exc:
        raise ValueError('YAML 语法错误') from exc


def normalize(name):
    return re.sub(r'[-_\s]', '', str(name)).casefold()


def read_registry(warnings):
    try:
        stat = REGISTRY.stat()
        config = registry(REGISTRY, (stat.st_mtime_ns, stat.st_size))
        if not isinstance(config, dict):
            raise ValueError('配置必须是键值映射')
        for group in (config, config.get('summaries', {})):
            if not isinstance(group, dict) or not all(isinstance(group.get(k, {}), dict)
                                                      for k in ('defaults', 'datasets', 'experiments')):
                raise ValueError('图表和摘要配置必须是键值映射')
            for section in ('datasets', 'experiments'):
                if not all(isinstance(v, dict) for v in group.get(section, {}).values()):
                    raise ValueError(f'{section} 下的清单必须是键值映射')
        _last_valid[REGISTRY] = config
    except (OSError, ValueError, RecursionError) as exc:
        config = _last_valid.get(REGISTRY)
        if config is None:
            raise
        warnings.append(f'charts.yaml: {exc}，沿用上次有效配置')
    return config


def specs(config, dataset, study, native):
    defaults = config.get('defaults', {}) if native else {}
    datasets = {normalize(k): v for k, v in config.get('datasets', {}).items()}
    base = datasets.get(normalize(dataset), defaults)
    return {**base, **config.get('experiments', {}).get(study, {})}


def flattened(row):
    if not isinstance(row, dict):
        return {}
    metrics = row.get('metrics')
    return {**row, **metrics} if isinstance(metrics, dict) else row


def summary_cards(specifications, detail, run, test):
    """Read only the configured scalar fields. Never expose the entire run metadata."""
    sources = {'run': run, 'test': test, 'validation': run.get('validation')}
    for row in detail.get('evaluations', []):
        if row.get('split') in ('validation', 'test'):
            sources[row['split']] = {**row, **row['metrics']}
    for name in ('monitor', 'status', 'config'):
        sources[name] = detail.get(name)
    for name in ('train', 'train_diag', 'telemetry'):
        rows = detail.get(name)
        sources[name] = rows[-1] if isinstance(rows, list) and rows else None

    for key, spec in specifications.items():
        try:
            source = spec['source']
            if source not in sources and source not in ('progress', 'memory'):
                raise ValueError('摘要数据源无效')
            row = sources.get(source)
            if spec.get('hide_without_record') is True and not row:
                continue
            row = flattened(row)
            unit = str(spec.get('unit', ''))
            precision = spec.get('precision', 2)
            if type(precision) is not int or not 0 <= precision <= 10:
                raise ValueError('精度应为 0 到 10 的整数')
            card = dict(id=str(key), source=source, title=str(spec['title']), note=str(spec.get('note', '')),
                        precision=precision, unit=unit)
            if source not in ('progress', 'memory'):
                fields = spec['field']
                if isinstance(fields, str):
                    fields = [fields]
                if not isinstance(fields, list) or not fields or not all(isinstance(k, str) for k in fields):
                    raise ValueError('field 应为字段名或候选字段列表')
                for field in fields:
                    if field == '{primary}':
                        field = detail.get('primary_metric')
                        if field in ('miou_fixed19_absent_zero', 'miou_present_union'):
                            card['unit'] = 'fraction'
                        else:
                            card['raw'] = True
                            card['precision'] = spec.get('precision', 3)
                    if field == '{iou}':
                        field = detail['iou_field']
                    value = row.get(field)
                    if number(value):
                        card.update(field=field, value=float(value))
                        break
                if spec.get('show_step') is True:
                    card.update(step=row.get('step'), epoch=row.get('epoch'))
            if spec.get('hide_if_missing') is True:
                if source == 'memory':
                    if not (number(flattened(sources['monitor']).get('allocated_gib')) or
                            number(flattened(sources['status']).get('peak_allocated_gib'))):
                        continue
                elif 'value' not in card:
                    continue
            yield card
        except (AttributeError, KeyError, ValueError, TypeError) as exc:
            detail['warnings'].append(f'charts.yaml · summaries.{key}: {exc}')


def evaluation_formats(config, run, dataset):
    """Reuse configured summary units without changing raw experiment metrics."""
    settings = run.get('config')
    dataset = run.get('dataset') or (settings.get('dataset') if isinstance(settings, dict) else None) or dataset
    if isinstance(dataset, dict):
        dataset = dataset.get('name') or dataset.get('id')
    summary = specs(config, dataset, run['study_id'], run['native_series'])
    fixed = 'miou_fixed19_absent_zero'
    detail = dict(warnings=[], iou_field=fixed if fixed in flattened(run.get('validation')) else 'miou_present_union')
    formats = {}
    for card in summary_cards(summary, detail, run, run.get('test')):
        split = card['source']
        if split in ('validation', 'test') and 'value' in card and not card.get('raw'):
            formats.setdefault(split, {}).setdefault(card['field'], dict(unit=card['unit'], precision=card['precision']))
    return formats


def filename(name, suffixes):
    if not isinstance(name, str) or not re.fullmatch(r'[\w.-]+', name) or Path(name).suffix.lower() not in suffixes:
        raise ValueError('文件名或格式无效')
    return name


def read_csv(folder, name):
    path = Store.file(folder, filename(name, ('.csv',)))
    if not path.exists():
        return []
    if path.stat().st_size > 4_000_000:
        raise ValueError('CSV 超过 4 MB')
    with path.open(encoding='utf-8-sig', newline='') as source:
        return list(csv.DictReader(source))


def matrix_rows(rows, match, run):
    filters = {}
    for key, value in match.items():
        if isinstance(value, str) and value.startswith('$'):
            value = run.get(value[1:])
            if value is None:
                return []
        filters[key] = str(value)
    selected = [r for r in rows if all(r.get(k) == v for k, v in filters.items())]
    if not selected:
        return []
    size = sum(bool(re.fullmatch(r'pred_\d+', k or '')) for k in selected[0])
    if not 0 < size <= 100 or len(selected) != size:
        return []
    indexed = {int(r['category']): r for r in selected}
    matrix = [[int(indexed[i][f'pred_{j}']) for j in range(size)] for i in range(size)]
    if any('total' in indexed[i] and sum(row) != int(indexed[i]['total']) for i, row in enumerate(matrix)):
        raise ValueError('类别总数与矩阵不一致')
    return matrix


def valid_matrix(data):
    return (isinstance(data, list) and 0 < len(data) <= 100
            and all(isinstance(row, list) and len(row) == len(data)
                    and all(type(v) in (int, float) and 0 <= v < 1e308 for v in row) for row in data))


def number(value):
    try:
        return not isinstance(value, bool) and math.isfinite(float(value))
    except (ValueError, TypeError, OverflowError):
        return False


def attach_charts(detail, directory, study, run):
    directory = directory.resolve()
    if study:
        study = study.resolve()
    warnings = detail.setdefault('warnings', [])
    store = Store(directory.parent)
    config = detail.get('config') if isinstance(detail.get('config'), dict) else {}
    study_id = study.name if study else run.get('experiment_id')
    dataset = run.get('dataset') or config.get('dataset')
    if not dataset and study:
        dataset = store.read(study, 'experiment.json', warnings).get('dataset')
    if isinstance(dataset, dict):
        dataset = dataset.get('name') or dataset.get('id')
    try:
        settings = read_registry(warnings)
        native = 'telemetry' in detail
        cards = specs(settings, dataset, study_id, native)
        summaries = settings.get('summaries', {})
        summary = specs(summaries, dataset, study_id, native)
    except (OSError, TypeError, AttributeError, ValueError, RecursionError) as exc:
        warnings.append(f'charts.yaml: {exc}')
        return
    if not cards and not summary and not native:
        return
    detail['chart_dataset'] = str(dataset or '')
    detail['charts'] = charts = []
    tables = {}

    def table(name):
        if name not in tables:
            tables[name] = read_csv(study, name) if study else []
        return tables[name]

    def image(card, name):
        name = filename(name, ('.png', '.jpg', '.jpeg'))
        if (directory/name).exists():
            store.artifact(directory.name, name)
            card['image'] = name

    needs_test = (any(isinstance(c, dict) and c.get('type') in ('test', 'matrix') for c in cards.values())
                  or any(isinstance(c, dict) and c.get('source') == 'test' for c in summary.values()))
    logged = detail.get('val') if isinstance(detail.get('val'), list) else []
    prior = next((r for r in detail.get('evaluations', []) if r['split'] == 'test'), {})
    test = store.read(directory, 'test.json', warnings) if needs_test else {}
    if test.get('split', 'test') != 'test':
        test = {}
    if test and 'evaluations' in detail:
        # Keep the selected test metrics when a separate file supplies only a matrix.
        if prior and (test.get('step') is None or test.get('step') == prior.get('step')):
            test = {**flattened(prior['metrics']), **flattened(test)}
            test.pop('metrics', None)
            test.setdefault('step', prior.get('step'))
            test.setdefault('epoch', prior.get('epoch'))
        detail['evaluations'] = [r for r in detail['evaluations'] if r['split'] != 'test']
        detail['evaluations'].append(dict(split='test', metrics=test, step=test.get('step'), epoch=test.get('epoch')))
    test = flattened(test or prior.get('metrics') or run.get('test'))
    if test and 'step' not in test and prior.get('step') is not None:
        test = dict(test, step=prior['step'])

    def load_diagnostics():
        if 'train_diag' not in detail:
            rows = store.lines(directory, 'train_diag.jsonl', warnings)
            rows = rows or [r for r in logged if r.get('split') == 'train_diag']
            detail['train_diag'] = [{'split': r.get('split'), **{k: v for k, v in flattened(r).items()
                                      if type(v) in (float, int)}} for r in rows]

    validation = next((r['metrics'] for r in detail.get('evaluations', []) if r['split'] == 'validation'), {})
    fixed, present = 'miou_fixed19_absent_zero', 'miou_present_union'
    validation = flattened(validation or run.get('validation'))
    metrics = validation or test
    scores = metrics.get('metrics') if isinstance(metrics.get('metrics'), dict) else metrics
    fields = [k for k, v in scores.items() if k not in ('epoch', 'step') and type(v) in (int, float)]
    detail['iou_field'] = fixed if number(metrics.get(fixed)) else present
    detail['primary_metric'] = next((k for k in (fixed, present) if k in fields), fields[0] if fields else None)
    if any(isinstance(s, dict) and s.get('source') == 'train_diag' for s in summary.values()):
        load_diagnostics()
    detail['summaries'] = list(summary_cards(summary, detail, run, test))

    for key, spec in cards.items():
        try:
            kind = str(spec['type'])
            title = str(spec['title'])
            unit = spec.get('unit', '')
            if unit not in ('', 'fraction', 'percent', 'pp'):
                raise ValueError('单位无效')
            if kind not in ('loss', 'validation', 'class_iou', 'auto', 'line', 'test', 'bars', 'matrix', 'image'):
                raise ValueError('图表类型无效')
            card = dict(id=str(key), type=kind, title=title, unit=unit,
                        note=str(spec.get('note', '')), wide=spec.get('wide') is True)
            charts.append(card)
            if kind == 'validation':
                card['field'] = str(spec.get('field') or detail.get('primary_metric') or '')
                if card['field'] in ('miou_fixed19_absent_zero', 'miou_present_union'):
                    card['unit'] = 'fraction'
            if kind in ('loss', 'validation', 'class_iou', 'auto'):
                continue
            if kind == 'line':
                card['series'] = []
                for line in spec['series']:
                    source = line['source']
                    if source not in ('train', 'val', 'telemetry', 'train_diag'):
                        raise ValueError('曲线数据源无效')
                    if source == 'train_diag':
                        load_diagnostics()
                    if not isinstance(line.get('split'), (str, type(None))):
                        raise ValueError('split 必须为字符串')
                    card['series'].append(dict(source=source, field=str(line['field']),
                                               label=str(line['label']), split=line.get('split')))
            elif kind == 'test':
                field = spec['field']
                card['field'] = str(field)
                card['step'] = test.get('step')
                card['bars'] = []
                if number(test.get(field)):
                    card['bars'].append(['测试集', float(test[field])])
                for name, values in (test.get('scenarios') or {}).items():
                    if isinstance(values, dict) and number(values.get(field)):
                        card['bars'].append([name, float(values[field])])
            elif kind == 'bars':
                card['scope'] = '整个实验'
                card['bars'] = []
                for row in table(spec['file']):
                    value = row.get(spec['field'])
                    if number(value) and all(row.get(k) for k in spec['labels']):
                        label = ' · '.join(f'{k} {row[k]}' for k in spec['labels'])
                        card['bars'].append([label, float(value)])
            elif kind == 'matrix':
                name = spec.get('file', '')
                if name.endswith('.csv'):
                    data = matrix_rows(table(name), spec['match'], run)
                else:
                    data = test.get('confusion_matrix')
                    if name and not valid_matrix(data):
                        data = store.read(directory, filename(name, ('.json',)), warnings).get('matrix')
                if valid_matrix(data):
                    card['matrix'] = data
                elif spec.get('image'):
                    image(card, spec['image'])
            elif kind == 'image':
                image(card, spec['file'])
        except (KeyError, TypeError, AttributeError, ValueError, OSError, csv.Error, OverflowError) as exc:
            warnings.append(f'charts.yaml · {key}: {exc}')
