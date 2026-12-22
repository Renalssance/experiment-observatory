"""Read-only experiment report catalogue and portable publication bundle."""
import argparse
import csv
from itertools import islice
import json
import math
import re
from html import escape, unescape
from pathlib import Path
from urllib.parse import quote, urlencode
from zipfile import ZIP_DEFLATED, ZipFile

HTML = {'.html', '.htm'}
REPORTS = ('REPORT.html', 'REPORT.htm', 'index.html', 'index.htm', 'REPORT.md',
           'ANALYSIS.html', 'ANALYSIS.md', 'RESULTS.html', 'RESULTS.md')
DOCS = REPORTS + ('COMPARISON.html', 'ABLATION.html', 'SPEC.md', 'STATUS.md', 'README.md', 'EXPERIMENT_TRACKER.md')
DOC_LABELS = {'REPORT.md': '实验报告', 'SPEC.md': '实验方案', 'STATUS.md': '运行记录',
              'README.md': '实验说明', 'EXPERIMENT_TRACKER.md': '实验跟踪'}
DOC_LABELS.update({'REPORT.html': '交互报告', 'REPORT.htm': '交互报告', 'ANALYSIS.html':'深入分析',
                   'COMPARISON.html':'对比分析', 'ABLATION.html':'消融分析', 'RESULTS.html':'实验结果'})
IMAGES = {'.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.avif'}
WEB_FILES = IMAGES | {'.css', '.js', '.woff', '.woff2'}
ASSETS = IMAGES | {'.csv', '.npy'}
LOG_FILES = {'status.json','train.jsonl','val.jsonl','selected.json','test.json','test-regions.json','test-regions.jsonl','SHA256_inventory.json'}
STUDY = re.compile(r'[a-z0-9-]+-(\d{8})(?:-r\d+)?$')
def is_asset(path):
    return path.suffix.lower() in ASSETS or path.name in LOG_FILES


def catalog(*roots):
    # Use exactly the same publication boundary for ZIP export and the live reader.
    from inventory import Inventory, entries
    folders = [root/name for root in roots for name, info in entries(root)
               if info is None and (STUDY.fullmatch(name) or (root/name/'experiment.json').is_file())]
    return Inventory(folders, {}).archive


def url(study, doc='', asset=False):
    if asset:
        return '/history/file?' + urlencode({'study': study, 'doc': doc})
    return '/history/' + quote(study, safe='') + ('?' + urlencode({'doc': doc}) if doc else '')


def documents(files):
    return sorted((k for k in files if Path(k).suffix.lower() in HTML | {'.md'}),
                  key=lambda k:(DOCS.index(Path(k).name) if Path(k).name in DOCS else len(DOCS),
                                k.count('/'), k))


def publication_updates(studies, snapshot=None):
    updates = {}
    for study, files in studies.items():
        reports = [key for key in documents(files) if files[key].name in REPORTS or files[key].suffix.lower() in HTML]
        timestamps = []
        for path in files.values():
            if path.name in REPORTS or path.suffix.lower() in HTML or (is_asset(path) and path.name != 'status.json'):
                try:
                    timestamps.append((snapshot.files[path] if snapshot else path.stat()).st_mtime)
                except OSError:
                    continue
        record = {}
        if timestamps:
            record['updated_at'] = max(timestamps)
        if reports:
            record['report'] = reports[0]
        if 'status.json' in files:
            try:
                state = json.loads(files['status.json'].read_text(encoding='utf-8-sig'))
                finished = state.get('time') if isinstance(state, dict) and (state.get('phase') or state.get('status')) == 'COMPLETED' else None
                if type(finished) in (int, float) and math.isfinite(finished):
                    record['completed_at'] = finished
            except (OSError, ValueError):
                pass
        if record:
            updates[study] = record
    return updates


def title(path):
    if path.suffix.lower() in HTML:
        with path.open(encoding='utf-8-sig', errors='replace') as f:
            match = re.search(r'<title(?:\s[^>]*)?>(.*?)</title\s*>', f.read(65536), re.I | re.S)
        return unescape(match[1].strip())[:160] if match else path.stem
    with path.open(encoding='utf-8-sig',errors='replace') as f:
        for line in f:
            if line.startswith('# '):
                return line[2:].strip()
    return path.stem


def render_doc(source, study, key, files):
    def inline(line):
        def link(m):
            label,target=m.groups()
            candidates = ((Path(key).parent/target).as_posix(), target)
            for relative in candidates:
                if relative in files:
                    path = files[relative]
                    return '<a href="'+escape(url(study, relative, is_asset(path)))+'">'+label+'</a>'
            return label
        value=re.sub(r'!?\[([^\]]+)\]\(([^)]+)\)',link,escape(line))
        return re.sub(r'\*\*(.+?)\*\*',r'<strong>\1</strong>',value)

    parts=[]; table=False; code=False
    for line in source.splitlines()+['']:
        line=line.strip()
        if line.startswith('|') and not code:
            cells=line.strip('|').split('|')
            if all(re.fullmatch(r'\s*:?-+:?\s*',x) for x in cells):continue
            if table:
                parts.append('<tr>'+''.join(f'<td>{inline(x.strip())}</td>' for x in cells)+'</tr>')
            else:
                parts.append('<div class="table-wrap archive-table" tabindex="0" role="region" aria-label="报告表格"><table><thead><tr>')
                parts.extend(f'<th scope="col">{inline(x.strip())}</th>' for x in cells)
                parts.append('</tr></thead><tbody>')
                table=True
            continue
        if table:parts.append('</tbody></table></div>');table=False
        if line.startswith('```'):
            parts.append('</pre>' if code else '<pre>');code=not code
        elif code:parts.append(escape(line)+'\n')
        elif heading := re.match(r'^(#{1,6})\s+(.+)$', line):
            level = min(6, len(heading[1]) + 1)
            parts.append(f'<h{level}>{inline(heading[2])}</h{level}>')
        elif line:parts.append('<p>'+inline(line)+'</p>')
    if code:parts.append('</pre>')
    return ''.join(parts)


def csv_preview(path, *, matrix=False):
    """Bound the preview independently of the original download."""
    try:
        if path.stat().st_size > 1_000_000:
            return '<small>文件超过 1 MB，请下载查看。</small>'
        with path.open(encoding='utf-8-sig', newline='') as source:
            rows = list(islice(csv.reader(source), 52))
    except (OSError, UnicodeError, csv.Error):
        return '<small>预览不可用，请下载原文件。</small>'
    if not rows:
        return ''
    limit = len(rows) > 51 or any(len(row) > 24 for row in rows)
    def row_html(i, row):
        cells = []
        for j, value in enumerate(row[:24]):
            tag = 'th' if not i or (matrix and not j) else 'td'
            hint = ''
            if matrix and i and j and j < len(rows[0]):
                label = f'真实 {row[0]} → 预测 {rows[0][j]} · {value}'
                hint = f' title="{escape(label)}"'
            cells.append(f'<{tag}{hint}>{escape(value[:256])}{"…" if len(value)>256 else ""}</{tag}>')
        return '<tr>'+''.join(cells)+'</tr>'
    table = ''.join(row_html(i, row) for i, row in enumerate(rows[:51]))
    note = '<small>仅展示前 50 行数据、前 24 列。</small>' if limit else ''
    return (f'<details><summary><svg class="kubai-icon" aria-hidden="true"><use href="#kubai-chevron-right"/></svg>{"混淆矩阵计数" if matrix else "预览表格"}</summary>'
            f'{note}<div class="table-wrap archive-table" tabindex="0"><table>{table}</table></div></details>')


def attachment_link(key, href, *, image=False):
    folder, _, name = key.rpartition('/')
    source = f'<small>{escape(folder)}</small>' if folder else ''
    kind = escape(Path(name).suffix[1:].upper())
    badge = '' if image else f'<span class="file-kind" aria-hidden="true">{kind}</span>'
    return (f'<a class="file-link" href="{href}" title="{escape(key)}" aria-label="{escape(key)}">'
            f'{badge}<span class="file-name"><strong>{escape(name)}</strong>{source}</span>'
            '<svg class="kubai-icon" aria-hidden="true"><use href="#kubai-arrow-up-right"/></svg></a>')


def archive_content(studies, study, doc, live_study=None, snapshot=None):
    def heading_for(path):
        return snapshot.read(path, title) if snapshot else title(path)
    if not study:study=next(iter(studies),'')
    if study and study not in studies:raise ValueError('Unknown study')
    files=studies.get(study,{})
    docs=documents(files)
    if not doc:doc=next(iter(docs),'')
    if doc and doc not in docs:raise ValueError('Unknown report')
    state=''
    if 'status.json' in files and study != live_study:
        try:
            record=json.loads(files['status.json'].read_text(encoding='utf-8-sig'))
            state='最近状态记录 · '+str(record.get('phase') or record.get('status') or '未标注') if isinstance(record,dict) else ''
        except (OSError,ValueError):pass
    tabs = []
    for key in docs:
        name = heading_for(files[key])
        label = DOC_LABELS.get(key, name)
        if key == 'REPORT.md' and any(Path(k).suffix.lower() in HTML for k in docs):
            label = 'Markdown'
        current = ' aria-current="page"' if key == doc else ''
        tabs.append(f'<a href="{escape(url(study, key))}" title="{escape(name)}"{current}>{escape(label)}</a>')
    doc_nav = f'<nav class="archive-docs" aria-label="实验文档">{"".join(tabs)}</nav>' if tabs else ''
    interactive = doc and files[doc].suffix.lower() in HTML
    body = ''
    if interactive:
        src = '/report/'+quote(study,safe='')+'/'+quote(doc)
        body = (f'<iframe class="report-frame" title="{escape(heading_for(files[doc]))}" '
                f'data-src="{escape(src)}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>')
    elif doc:
        body = render_doc(files[doc].read_text(encoding='utf-8-sig',errors='replace'),study,doc,files)
    assets = {"图件": [], "结果表": [], "原始记录": []}
    paired_tables = {k[:-len(p.suffix)]+'.csv' for k,p in files.items()
                     if p.stem.endswith('_confusion') and p.suffix.lower() in IMAGES}
    for k,p in files.items():
        if not is_asset(p) or k == 'status.json':continue
        href=escape(url(study,k,True))
        image = p.suffix.lower() in IMAGES
        link = attachment_link(k, href, image=image)
        if image:
            table = files.get(k[:-len(p.suffix)]+'.csv') if p.stem.endswith('_confusion') else None
            counts = csv_preview(table, matrix=True) if table else ''
            assets['图件'].append(
                f'<figure class="file-card"><button class="file-zoom" type="button" aria-label="放大 {escape(k)}">'
                f'<img loading="lazy" src="{href}" alt="{escape(k)}"></button>'
                f'<figcaption>{link}</figcaption>{counts}</figure>')
        else:
            group = '结果表' if p.suffix.lower() == '.csv' else '原始记录'
            preview = csv_preview(p) if group == '结果表' and k not in paired_tables else ''
            assets[group].append(f'<div class="file-card">{link}{preview}</div>')
    groups = ''.join(f'<div><h3>{name} <span>{len(items)}</span></h3>'
                     f'<div class="file-grid">{"".join(items)}</div></div>'
                     for name, items in assets.items() if items)
    attachments = f'<section class="sheet archive-attachments"><h2>附件</h2>{groups}</section>' if groups else ''
    return f'''<div class="archive-view">
  <header class="section-head workspace-heading"><h1 class="page-title">实验档案</h1></header>
  <div class="workspace-split">
    <div class="archive-reading" data-study="{escape(study)}" data-doc="{escape(doc)}">
      <article class="sheet archive-report">
        <div class="archive-meta"><span class="mono">{escape(study)}</span>{f'<span>{escape(state)}</span>' if state else ''}</div>
        {doc_nav}
        {body if interactive else f'<div class="archive-prose">{body}</div>' if body else ''}
      </article>
      {attachments}
    </div>
  </div>
</div>'''


if __name__=='__main__':
    parser=argparse.ArgumentParser(description='Bundle monitor reports and figures for the experiment observatory')
    parser.add_argument('root',type=Path);parser.add_argument('output',type=Path)
    args=parser.parse_args()
    with ZipFile(args.output,'w',ZIP_DEFLATED) as z:
        for name,files in catalog(args.root).items():
            for rel,path in files.items():z.write(path,name+'/'+rel)
