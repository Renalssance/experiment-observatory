'use strict';

const view = document.getElementById('view');
const int = new Intl.NumberFormat('zh-CN');
const dateISO = seconds => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(seconds * 1000);
const groups = {
  no_ib: {label: '学习无 IB', color: 'var(--steel)'},
  full_ib: {label: '完整 IB', color: 'var(--accent)'},
  uniform: {label: '均匀选点', color: 'var(--sage)'},
  mask_only: {label: '仅位置 IB', color: 'var(--terracotta)'},
  value_only: {label: '仅特征 IB', color: 'var(--ochre)'},
};
let liveStudy;
let liveSnapshot;
let studies;
let questions = [];
let aliases = {};
let catalogError = '';
const details = new Map();
const detailErrors = new Map();
const detailLoading = new Set();
let area = 'research';
let stopRuntime;
let archiveRequest;
const states = {COMPLETED: '已完成', RUNNING: '运行中', TRAIN: '训练中', WAITING_GPU: '等待 GPU',
  EVALUATE: '评估中', TEST: '测试中', FAILED: '失败', STALE: '心跳超时', UNCONFIRMED: '状态待确认',
  PASS: '检查通过', STOPPED: '已停止', TIME_LIMIT: '达到时间上限'};

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const studyLink = (key, section) => `/experiments/${encodeURIComponent(key)}${section ? '/' + section : ''}`;
const questionLink = key => `/questions/${encodeURIComponent(key)}`;
const runLink = key => `/runs/${encodeURIComponent(key)}`;
const arrow = '<svg class="kubai-action arrow" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-right"/></svg>';
const statusBadge = (name, label = states[name] || name || '状态待确认') => `<span class="status" data-state="${escape(name)}">${escape(label)}</span>`;
const filters = {date: '', lineage: '', scope: '', kind: ''};
let selectedControl = 'no_ib';
let overviewObserver;

function currentStudy(key) {
  return studies[key];
}

function newLink(label, href) {
  return `<a href="${escape(href)}" target="_blank" rel="noopener">${label} <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-up-right"/></svg></a>`;
}

function attachments(study) {
  const files = new Map(study.attachments.map(file => [file.name, file.url]));
  const links = [study.report ? newLink('实验报告', reportURL(study))
    : study.archive_available ? newLink('实验档案', reportURL(study)) : '',
    files.has(study.csv) ? newLink('指标表', files.get(study.csv)) : '',
    files.has(study.figure) ? newLink('配套图', files.get(study.figure)) : '',
    files.has('test.json') ? newLink('原始测试结果', files.get('test.json')) : ''];
  return `<div class="evidence-links">${links.join('')}</div>`;
}

function reportURL(study) {
  return `/history/${encodeURIComponent(study.id)}${study.report ? '?' + new URLSearchParams({doc: study.report}) : ''}`;
}

function place(text) {
  if (!text) return '—';
  const icon = text === '本机'
    ? '<path d="M2 3.2h12v8H2zM6 13.5h4M8 11.2v2.3"/>'
    : '<rect x="2" y="2.5" width="12" height="4.8" rx="1"/><rect x="2" y="8.8" width="12" height="4.8" rx="1"/><path d="M4.5 5h.1m-.1 6.2h.1"/>';
  return `<span class="place"><svg viewBox="0 0 16 16" aria-hidden="true">${icon}</svg>${escape(text)}</span>`;
}

function samples(data) {
  if (!Array.isArray(data)) return '';
  return `<span class="samples">${data.map((count, i) => count === undefined ? '' : `<span><small>${['训练', '验证', '测试'][i]}</small>${int.format(count)}</span>`).join('')}</span>`;
}

function ancestors(key) {
  const result = new Set();
  const walk = item => {
    for (const host of currentStudy(item).parents) {
      if (result.has(host)) continue;
      result.add(host);
      walk(host);
    }
  };
  walk(key);
  return result;
}

function overview() {
  const layers = [];
  const ranks = new Map();
  const visiting = new Set();
  const edges = [];
  const rank = key => {
    if (!ranks.has(key)) {
      if (visiting.has(key)) return 0;
      visiting.add(key);
      const parents = currentStudy(key).parents;
      ranks.set(key, parents.length ? 1 + Math.max(...parents.map(rank)) : 0);
      visiting.delete(key);
    }
    return ranks.get(key);
  };

  for (const key of Object.keys(studies)) {
    const layer = rank(key);
    (layers[layer] ??= []).push(key);
    for (const parent of currentStudy(key).parents) edges.push([parent, key]);
  }

  return `<section id="overview" aria-labelledby="overview-title">
    <div class="section-head workspace-heading overview-heading"><h1 class="page-title" id="overview-title">实验血缘</h1><span>${ranks.size} 项实验</span>
      <div class="canvas-tools" role="group" aria-label="画布缩放">
        <button type="button" data-canvas="out" aria-label="缩小画布"><svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-minus"/></svg></button>
        <output class="canvas-scale" aria-label="缩放比例"></output>
        <button type="button" data-canvas="in" aria-label="放大画布"><svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-plus"/></svg></button>
        <button type="button" data-canvas="fit" class="canvas-fit">适应全图</button>
      </div>
    </div>
    <div class="sheet overview"><div class="overview-viewport" tabindex="0" aria-label="实验血缘画布" aria-describedby="canvas-hint">
    <div class="overview-graph">
      <svg class="overview-edges" width="100%" height="100%" aria-hidden="true"><defs>
        <marker id="edge-arrow" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="10" refX="7" refY="5" orient="auto"><path d="M2 1.5 7 5 2 8.5" fill="none" stroke="context-stroke" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></marker>
      </defs>${edges.map(([parent, child]) => `<path class="overview-edge" data-parent="${parent}" data-child="${child}" marker-end="url(#edge-arrow)"/>`).join('')}</svg>
      ${layers.map((layer, i) => `<div class="overview-layer">${layer.map(key => {
        const {name, date} = currentStudy(key);
        return `<a class="overview-node" data-study-hover="${key}" data-rank="${i}" href="${studyLink(key)}"><strong>${escape(name)}</strong><time datetime="${escape(date)}">${escape(date)}</time></a>`;
      }).join('')}</div>`).join('')}
    </div></div><p class="canvas-hint" id="canvas-hint">拖动空白处平移 · Ctrl + 滚轮缩放</p></div></section>`;
}

function positionOverview(graph) {
  const boundary = graph.getBoundingClientRect();
  const gap = Number.parseFloat(getComputedStyle(graph).columnGap);
  const nodes = new Map([...graph.querySelectorAll('.overview-node')].map(node => [node.dataset.studyHover, {
    box: node.getBoundingClientRect(), rank: Number(node.dataset.rank), incoming: [], outgoing: [],
  }]));
  const edges = [...graph.querySelectorAll('.overview-edge')];
  for (const edge of edges) {
    nodes.get(edge.dataset.parent).outgoing.push(edge);
    nodes.get(edge.dataset.child).incoming.push(edge);
  }
  const port = (box, connections, edge) => box.top - boundary.top + box.height * (connections.indexOf(edge) + 1) / (connections.length + 1);
  let topTracks = 0;
  let bottomTracks = 0;

  for (const edge of edges) {
    const from = nodes.get(edge.dataset.parent);
    const to = nodes.get(edge.dataset.child);
    const x1 = from.box.right - boundary.left;
    const y1 = port(from.box, from.outgoing, edge);
    const tip = to.box.left - boundary.left - 1;
    const x2 = tip - 9;
    const y2 = port(to.box, to.incoming, edge);
    if (to.rank - from.rank > 1) {
      const track = y1 + y2 < boundary.height
        ? 12 + (topTracks++ % 6) * 6
        : boundary.height - 12 - (bottomTracks++ % 6) * 6;
      const start = x1 + gap * .46;
      const end = x2 - gap * .46;
      const radius = gap * .58;
      const rise = (y1 + track) / 2;
      const fall = (y2 + track) / 2;
      edge.setAttribute('d', [
        `M ${x1} ${y1}`,
        `C ${x1 + gap * .23} ${y1}, ${start} ${y1}, ${start} ${rise}`,
        `C ${start} ${track}, ${start + radius / 2} ${track}, ${start + radius} ${track}`,
        `L ${end - radius} ${track}`,
        `C ${end - radius / 2} ${track}, ${end} ${track}, ${end} ${fall}`,
        `C ${end} ${y2}, ${x2 - gap * .23} ${y2}, ${x2} ${y2}`,
        `H ${tip}`,
      ].join(' '));
    } else {
      const middle = (x1 + x2) / 2;
      edge.setAttribute('d', `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2} H ${tip}`);
    }
  }
}

function startOverviewCanvas(graph) {
  const viewport = graph.parentElement;
  const tools = graph.closest('#overview').querySelector('.canvas-tools');
  const readout = tools.querySelector('.canvas-scale');
  let scale = 1;
  let x = 0;
  let y = 0;
  let fitted = true;
  let drag;

  function draw() {
    graph.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    const percent = `${Math.round(scale * 100)}%`;
    if (readout.textContent !== percent) readout.textContent = percent;
  }

  function fit() {
    fitted = true;
    scale = Math.min(1, (viewport.clientWidth - 24) / graph.offsetWidth, (viewport.clientHeight - 16) / graph.offsetHeight);
    x = (viewport.clientWidth - graph.offsetWidth * scale) / 2;
    y = (viewport.clientHeight - graph.offsetHeight * scale) / 2;
    draw();
  }

  function pan(nextX, nextY) {
    fitted = false;
    const limit = (value, content, available) => Math.max(40 - content * scale, Math.min(available - 40, value));
    x = limit(nextX, graph.offsetWidth, viewport.clientWidth);
    y = limit(nextY, graph.offsetHeight, viewport.clientHeight);
    draw();
  }

  function zoom(factor, anchorX = viewport.clientWidth / 2, anchorY = viewport.clientHeight / 2) {
    const next = Math.max(.12, Math.min(2.5, scale * factor));
    const ratio = next / scale;
    scale = next;
    pan(anchorX - (anchorX - x) * ratio, anchorY - (anchorY - y) * ratio);
  }

  tools.addEventListener('click', event => {
    const action = event.target.closest('[data-canvas]')?.dataset.canvas;
    if (action === 'fit') fit();
    if (action === 'in') zoom(1.25);
    if (action === 'out') zoom(.8);
  });
  viewport.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const bounds = viewport.getBoundingClientRect();
    const adjustment = Math.max(-90, Math.min(90, event.deltaY));
    zoom(Math.exp(-adjustment * .005), event.clientX - bounds.left, event.clientY - bounds.top);
  }, {passive: false});

  viewport.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag || trackedStudy(event.target)) return;
    drag = {pointer: event.pointerId, x: event.clientX - x, y: event.clientY - y};
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('is-panning');
  });
  viewport.addEventListener('pointermove', event => {
    if (drag?.pointer === event.pointerId) pan(event.clientX - drag.x, event.clientY - drag.y);
  });
  viewport.addEventListener('lostpointercapture', event => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    viewport.classList.remove('is-panning');
  });
  viewport.addEventListener('focusin', event => {
    const node = trackedStudy(event.target);
    if (!node?.matches(':focus-visible')) return;
    const frame = viewport.getBoundingClientRect();
    const card = node.getBoundingClientRect();
    const dx = Math.max(0, frame.left + 8 - card.left) + Math.min(0, frame.right - 8 - card.right);
    const dy = Math.max(0, frame.top + 8 - card.top) + Math.min(0, frame.bottom - 8 - card.bottom);
    if (dx || dy) pan(x + dx, y + dy);
  });

  positionOverview(graph);
  fit();
  overviewObserver = new ResizeObserver(() => { if (fitted) fit(); });
  overviewObserver.observe(viewport);
}

function highlightOverview(key) {
  const graph = view.querySelector('.overview-graph');
  if (!graph) return;
  graph.classList.toggle('has-selection', Boolean(key));
  const upstream = key ? ancestors(key) : new Set();
  const downstream = new Set(key ? Object.keys(studies).filter(item => ancestors(item).has(key)) : []);
  if (key) {
    upstream.add(key);
    downstream.add(key);
  }
  for (const node of graph.querySelectorAll('.overview-node')) {
    const item = node.dataset.studyHover;
    node.classList.toggle('is-related', upstream.has(item) || downstream.has(item));
    node.classList.toggle('is-selected', item === key);
  }
  for (const edge of graph.querySelectorAll('.overview-edge')) {
    const {parent, child} = edge.dataset;
    edge.classList.toggle('is-related', [upstream, downstream].some(branch => branch.has(parent) && branch.has(child)));
  }
}

function fits(key) {
  const study = currentStudy(key);
  const lineage = filters.lineage;
  return (!filters.date || study.date.startsWith(filters.date))
    && (!filters.kind || study.kind === filters.kind)
    && (!filters.scope || study.scope.includes(filters.scope))
    && (!lineage || key === lineage || ancestors(key).has(lineage) || ancestors(lineage).has(key));
}

function filterControl(field, label, items) {
  return `<label>${label}<select name="${field}" data-filter="${field}"><option value="">全部</option>${items.map(([value, name]) => `<option value="${escape(value)}"${filters[field] === value ? ' selected' : ''}>${name}</option>`).join('')}</select></label>`;
}

function researchLink(question) {
  return question.id ? `<a href="${questionLink(question.id)}">${escape(question.title)} ${arrow}</a>` : escape(question.title);
}

const updatedClock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'});
function recordRow(key, question) {
  const study = currentStudy(key);
  const update = question && new Date(updateTime(key) * 1000);
  const date = update ? `${dateISO(updateTime(key))} ${updatedClock.format(update)}` : study.date;
  return `<tr class="data-row"><td class="name"><a class="experiment-name" href="${studyLink(key)}">${escape(study.name)}</a>${question ? `<small class="research-context">研究问题 · ${researchLink(question)}</small>` : ''}</td><td data-label="${update ? '更新时间' : '日期'}"><time datetime="${escape(update ? update.toISOString() : study.date)}">${escape(date)}</time></td><td data-label="状态">${key === liveStudy ? '<span data-live-state></span>' : statusBadge(study.status)}</td><td data-label="主机">${place(study.place)}</td><td data-label="样本" class="samples-cell">${samples(study.samples) || escape(study.scope?.join("、"))}</td><td data-label="类型" class="kind">${escape(study.kind || '—')}</td><td data-label="改动" class="change">${escape(study.change)}</td></tr>`;
}

function catalog(rows, {groupByQuestion = true} = {}) {
  const body = rows.filter(row => row.studies.length).map(question => {
    const heading = groupByQuestion ? `<tr class="question-row"><th colspan="7" scope="rowgroup"><span class="research-label">${question.id ? '研究问题' : '实验归类'}</span>${researchLink(question)}</th></tr>` : '';
    return `<tbody class="experiment-group">${heading}${question.studies.map(key => recordRow(key, groupByQuestion ? null : question)).join('')}</tbody>`;
  }).join('');
  if (!body) return '<div class="empty">没有符合条件的实验</div>';
  return `<div class="table-wrap catalog-wrap"><table class="catalog-table"><thead><tr>${['实验', groupByQuestion ? '日期' : '更新时间', '状态', '运行位置', '样本范围', '类型', '关键改动'].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>${body}</table></div>`;
}

function lineagePage() {
  const active = Object.values(studies).filter(study => study.id === liveStudy ? liveSnapshot?.running :
    ['RUNNING', 'TRAIN', 'EVALUATE', 'TEST', 'WAITING_GPU'].includes(study.status));
  return `${overview()}<section class="sheet active-strip"><h2>正在运行</h2>${active.length ?
    active.map(study => `<p><a href="${studyLink(study.id)}">${escape(study.name)}</a> · ${place(study.place)}
      ${study.id === liveStudy ? '<span id="latest-study"></span>' : statusBadge(study.status)}</p>`).join('') :
      '<p>当前无运行任务</p>'}</section>`;
}

function completionTime(key) {
  const study = currentStudy(key);
  const snapshotComplete = key === liveStudy && liveSnapshot?.status?.phase === 'COMPLETED' ? liveSnapshot.status.time : 0;
  return Math.max(study.completed_at || 0, snapshotComplete || 0);
}

function updateTime(key) {
  const study = currentStudy(key);
  const evaluationTime = key === liveStudy ? liveSnapshot?.results_updated_at : 0;
  return Math.max(completionTime(key), study.updated_at || 0, evaluationTime || 0);
}

function recentPage() {
  const byUpdate = (a, b) => updateTime(b) - updateTime(a);
  const recent = questions.map(question => ({...question, studies: question.studies.filter(updateTime).sort(byUpdate).slice(0, 1)}))
    .filter(question => question.studies.length)
    .sort((a, b) => byUpdate(a.studies[0], b.studies[0])).slice(0, 5);
  return `<header class="section-head workspace-heading"><h1 class="page-title">最近更新</h1></header><section class="sheet experiment-section" id="recent"><p class="catalog-note">每个研究问题展示最近更新的一项实验，最多显示五项。</p>${catalog(recent, {groupByQuestion: false})}</section>`;
}

function roadmapPage() {
  const available = questions.map(question => ({...question, studies: question.studies.filter(fits)}));
  const assigned = new Set(questions.flatMap(question => question.studies));
  const missing = Object.keys(studies).filter(key => !assigned.has(key) && fits(key));
  const months = [...new Set(Object.values(studies).map(study => study.date.slice(0, 7)).filter(Boolean))].sort().reverse();
  return `<header class="section-head workspace-heading"><h1 class="page-title">研究路线</h1></header><section class="sheet experiment-section" id="roadmap">
      <form class="filters" aria-label="筛选实验">
        ${filterControl('date', '日期', months.map(month => [month, month]))}
        ${filterControl('lineage', '血缘', Object.entries(studies).map(([key, study]) => [key, study.name]))}
        ${filterControl('scope', '样本范围', [...new Set(Object.values(studies).flatMap(s=>s.scope))].map(x=>[x,x]))}
        ${filterControl('kind', '类型', [...new Set(Object.values(studies).map(s=>s.kind).filter(Boolean))].map(x=>[x,x]))}
        <button class="plain-button" type="reset">清除筛选</button>
      </form>${catalog([...available, {title: '未归类', studies: missing}])}
    </section>`;
}

function crumbs(question) {
  return `<nav class="crumbs" aria-label="页面路径"><a href="/roadmap">研究路线</a>${question ? `<span aria-hidden="true">/</span><a href="${questionLink(question.id)}">${escape(question.title)}</a>` : ''}</nav>`;
}

function metricSummary(study) {
  if (study.metric_source && study.metric_label && Array.isArray(study.comparison)) {
    const entries = study.comparison.flatMap(run => {
      const point = run.points?.findLast(p => Number.isFinite(p[1]));
      if (!point) return [];
      const completed = ['COMPLETED', 'PASS'].includes(run.state);
      const origin = [study.groups?.[run.group] || run.group, run.seed != null && `种子 ${run.seed}`, run.budget != null && `预算 ${run.budget}`].filter(Boolean).map(escape).join(' · ');
      return [{completed, html: `<div class="sample-line"><strong>${escape(point[1])}</strong><span>${origin}</span><small>${statusBadge(run.state || 'UNCONFIRMED')} · 第 ${escape(point[0])} 步</small></div>`}];
    });
    if (entries.length) {
      const samples = (completed, title) => {
        const rows = entries.filter(entry => entry.completed === completed);
        return rows.length ? `<div class="sample-group"><small>${title}</small>${rows.map(entry => entry.html).join('')}</div>` : '';
      };
      return `<div class="run-samples"><b>${escape(study.metric_label)}</b>${samples(true, '已完成运行的末次采样')}${samples(false, '未完成运行的最近采样')}</div>`;
    }
  }
  if (study.metric === undefined || study.metric === '') return '';
  const source = study.metric_source;
  const context = source ? [escape(source.group), source.state && statusBadge(source.state),
    Number.isFinite(source.step) ? `第 ${source.step} 步` : ''].filter(Boolean).join(' · ') : '';
  return `<small>${escape(study.metric_label || '登记指标')}</small><strong class="metric-number">${escape(study.metric)}</strong>${context ? `<small>${context}</small>` : ''}`;
}

function questionPage(question) {
  const matched = question.studies.filter(completionTime).sort((a, b) => completionTime(b) - completionTime(a));
  const list = matched.map(key => {
    const study = currentStudy(key);
    const completed = dateISO(completionTime(key));
    const evidenceLinks = attachments(study);
    const comparison = study.commonSteps
      ? study.commonSteps.map(([budget, , difference]) => `${budget} 点档 ${valueLabel(difference)} 个百分点`).join(' · ')
      : study.delta;
    const summary = metricSummary(study);
    const metric = summary ? `<div class="result-metric">${summary}${comparison ? `<p>${escape(comparison)}</p>` : ''}</div>` : '';
    return `<article class="sheet result-card"><div><time datetime="${completed}">${completed}</time>${place(study.place)}</div><div><h3><a href="${studyLink(key)}">${escape(study.name)} ${arrow}</a></h3>${study.conclusion ? `<p>${escape(study.conclusion)}</p>` : ''}${evidenceLinks}</div>${metric}</article>`;
  }).join('');
  return `${crumbs()}<div class="heading"><h1>${escape(question.title)}</h1></div><section class="section" id="question-results"><div class="section-head"><h2>已结束实验的结果</h2></div><div class="results-list">${list}</div></section>`;
}

function lineage(key) {
  const rows = [];
  const seen = new Set();
  let level = [key];
  while (level.length) {
    rows.unshift(level);
    level.forEach(item => seen.add(item));
    level = [...new Set(level.flatMap(item => currentStudy(item).parents))].filter(item => !seen.has(item));
  }
  if (rows.length === 1) return '';
  return `<section class="sheet lineage"><h2>实验血缘</h2><div class="lineage-grid">${rows.map(row => `<div class="lineage-step${row.length > 1 ? ' multi' : ''}">${row.map(item => {
    const {name, date} = currentStudy(item);
    const value = `<span>${escape(name)}</span><time datetime="${escape(date)}">${escape(date)}</time>`;
    return item === key ? `<div class="lineage-node current">${value}</div>` : `<a class="lineage-node" href="${studyLink(item)}">${value}</a>`;
  }).join('')}</div>`).join('')}</div></section>`;
}

function changeBlock(study) {
  const changes = Array.isArray(study.changes) ? study.changes : [];
  const notes = changes.filter(item => typeof item === 'string');
  const rows = changes.filter(Array.isArray);
  if (!study.change && !notes.length && !rows.length) return '';
  const summary = study.change ? `<p>${escape(study.change)}</p>` : '';
  const list = notes.length ? `<ul>${notes.map(note => `<li>${escape(note)}</li>`).join('')}</ul>` : '';
  const table = rows.length ? `<details class="details-inline"><summary>逐项对照</summary><div class="table-wrap"><table><thead><tr><th>改动项</th><th>原值</th><th>新值</th><th>原因</th></tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>` : '';
  return `<section class="sheet change-sheet"><h2>关键改动</h2>${summary}${list}${table}</section>`;
}

const valueLabel = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)}`;
const score = value => `${value.toFixed(2)}%`;
const deltaCell = (value, note) => `<span class="numeric">${valueLabel(value)}</span><br><span>${note}</span>`;

function runRows(data, budget, study) {
  const records = data.filter(run => run.budget === budget);
  return [...new Set(records.map(run => run.seed))].sort((a, b) => a - b).map(seed => {
    const seedRuns = records.filter(run => run.seed === seed);
    const control = seedRuns.find(run => run.group === selectedControl);
    const reference = new Map((control?.points || []).map(point => [point[0], point[1]]));
    return seedRuns.map(run => {
      const end = run.points.at(-1);
      const common = run.points.findLast(point => reference.has(point[0]));
      const isControl = run.group === selectedControl;
      const controlEnd = control?.points.at(-1);
      const closing = isControl || !end || !controlEnd ? '—' : deltaCell(end[1] - controlEnd[1], `${int.format(end[0])} / ${int.format(controlEnd[0])} 步`);
      const aligned = isControl || !common ? '—' : deltaCell(common[1] - reference.get(common[0]), `${int.format(common[0])} 步`);
      return `<tr${isControl ? ' class="control-group"' : ''}><td class="numeric">${seed}</td><td class="group">${groups[run.group].label}</td><td>${statusBadge(run.state || 'COMPLETED')}</td><td>${place(run.host || '服务器')}</td><td class="numeric">${end ? (study.metric_label ? end[1].toFixed(2) : score(end[1])) : '—'}</td><td class="delta">${closing}</td><td class="delta">${aligned}</td><td class="numeric">${end ? int.format(end[0]) : '—'}</td><td>—</td></tr>`;
    }).join('');
  }).join('');
}

function runTable(study, data) {
  const unit = study.delta_unit ? ' · ' + escape(study.delta_unit) : '';
  const fields = ['种子', '组别', '状态', '运行位置', escape(study.metric_label || '最终指标'), `各自最终差${unit}`, `共同步差${unit}`, '评估步', '耗时'];
  const available = [...new Set(data.map(run => run.group))];
  return `<section class="section" id="runs"><div class="section-head"><h2>逐种子结果</h2><label class="control">对照组 <select id="control">${available.map(key => `<option value="${key}"${selectedControl === key ? ' selected' : ''}>${groups[key].label}</option>`).join('')}</select></label></div>
  <div class="sheet table-wrap"><table class="run-table"><thead><tr>${fields.map(field => `<th scope="col">${field}</th>`).join('')}</tr></thead><tbody>${study.budgets.map(budget => `<tr class="budget-row"><th colspan="9">预算 ${budget}</th></tr>${runRows(data, budget, study)}`).join('')}</tbody></table></div></section>`;
}

function meanSeries(runs, metric) {
  const values = new Map();
  for (const run of runs) for (const row of run.points) {
    const point = values.get(row[0]) || {sum: 0, count: 0};
    if (!Number.isFinite(row[metric])) continue;
    point.sum += row[metric];
    point.count++;
    values.set(row[0], point);
  }
  return [...values].sort(([a], [b]) => a - b).map(([step, {sum, count}]) => [step, sum / count, count]);
}

function plot(series, options) {
  return campaignView.plot(series, {palette: groups, control: selectedControl, ...options});
}

function legend(available) {
  return `<div class="legend">${available.map(group => `<span data-group="${group}"><svg width="15" height="4" aria-hidden="true"><path d="M0 2h15" stroke="${groups[group].color}" stroke-width="2"/></svg>${groups[group].label}${group === selectedControl && available.length > 1 ? '（对照）' : ''}</span>`).join('')}</div>`;
}

function graphs(study, data, primary) {
  if (primary) {
    return `<section class="section" id="curves"><div class="section-head"><h2>曲线</h2></div><div class="chart-layout">${[['训练损失', primary.training, false], [escape(primary.metric || '验证指标'), primary.validation, false]].map(([name, points, percent]) => `<article class="sheet chart-panel"><h3>${name}</h3>${plot([{group: 'no_ib', points}], {name, percent})}</article>`).join('')}</div></section>`;
  }
  if (!data) return '';
  return `<section class="section" id="curves"><div class="section-head"><h2>曲线</h2><span class="chart-note">n 为参与平均的种子数</span></div>${study.budgets.map(budget => {
    const runs = data.filter(run => run.budget === budget);
    const seeds = [...new Set(runs.map(run => run.seed))].sort((a, b) => a - b);
    return `<div class="budget-block"><h3>预算 ${budget}</h3><div class="chart-layout">${[[2, '训练损失', '固定训练集 · 交叉熵'], [1, escape(study.metric_label || '验证指标'), '']].filter(([metric]) => runs.some(run => run.points.some(point => Number.isFinite(point[metric])))).map(([metric, title, units]) => {
      const present = [...new Set(runs.map(run => run.group))];
      const options = {join: study.checkpoints?.[budget], percent: metric === 1 && (!study.metric_label || study.metric_label.includes('%'))};
      const avg = present.map(group => ({group, points: meanSeries(runs.filter(run => run.group === group), metric)}));
      return `<article class="sheet chart-panel"><div class="chart-panel-head"><h3>${title}</h3><span>${units}</span></div>${plot(avg, {...options, name: `${budget} 点 ${title}均值`})}${legend(present)}
      <div class="seed-grid">${seeds.map(seed => `<div class="seed-chart"><span>种子 ${seed}</span>${plot(runs.filter(run => run.seed === seed).map(run => ({group: run.group, points: run.points.map(p => [p[0], p[metric]])})), {...options, small: true, name: `${seed} ${title}`})}</div>`).join('')}</div></article>`;
    }).join('')}</div></div>`;
  }).join('')}</section>`;
}

function editPanel(key, study) {
  const eligible = Object.keys(studies).filter(item => key !== item && !ancestors(item).has(key));
  return `<dialog id="editor"><form class="editor" id="edit-form" data-study="${key}" data-revision="${study.revision}"><h2>编辑实验说明</h2><label>实验目的<textarea name="purpose" rows="2" maxlength="10000">${escape(study.purpose)}</textarea></label><label>整理后的要求<textarea name="requirement" rows="3" maxlength="10000">${escape(study.requirement)}</textarea></label><label>实验说明<textarea name="description" rows="2" maxlength="10000">${escape(study.description)}</textarea></label><label>上游实验<select name="parents" multiple size="4">${eligible.map(item => `<option value="${item}"${study.parents.includes(item) ? ' selected' : ''}>${escape(studies[item].name)}</option>`).join('')}</select></label><p id="edit-error" role="alert"></p><div class="editor-actions"><button type="button" class="button" data-action="close">取消</button><button class="button primary" type="submit">保存</button></div></form></dialog>`;
}

function resultSummary(study, primary) {
  if (primary?.evaluations.length) {
    const checkpoint = primary.checkpoint?.sha ? ` · ${escape(primary.checkpoint.name)}
      <code title="${escape(primary.checkpoint.sha)}">${escape(primary.checkpoint.sha.slice(0, 12))}</code>` : '';
    return `<section class="section" id="results"><div class="section-head"><h2>验证与测试</h2></div><div class="sheet result-summary"><div class="eval-grid">${primary.evaluations.map(row => `<div><h3>${row.split === 'test' ? '独立测试' : '验证'}</h3><span class="metric-number">${escape((row.metrics.metrics || row.metrics)[primary.metric] ?? '—')}</span><p>${escape(primary.metric)} · ${Number.isFinite(row.step) ? `第 ${int.format(row.step)} 步` : '评估步未记录'}</p></div>`).join('')}</div><div>${attachments(study)}<p><a href="${runLink(primary.id)}">${escape(primary.id)} ${arrow}</a> · ${escape(primary.host || '')}${checkpoint}</p></div></div></section>`;
  }
  if (study.commonSteps) {
    const comparisons = study.commonSteps.map(([budget, step, difference]) =>
      `<span>${budget} 点档（${int.format(step)} 步）<strong>${valueLabel(difference)}</strong> 个百分点</span>`);
    return `<section class="section sheet result-brief" id="results"><h2>实验结论</h2><p>${study.conclusion}</p>
      <p class="comparison-note">各预算在最后共同评估步的指标平均差值</p>
      <div class="comparison-values">${comparisons.join('')}</div>${attachments(study)}</section>`;
  }
  const evaluations = study.evaluations
    ? `<div class="eval-grid">${study.evaluations.map(([split, miou, accuracy]) => `<div><h3>${split}</h3><span class="metric-number">${miou}</span><p>mIoU · 像素准确率 ${accuracy}</p></div>`).join('')}</div>`
    : `<div>${metricSummary(study)}<p>${escape(study.delta)}</p></div>`;
  return `<section class="section" id="results"><div class="section-head"><h2>主要指标</h2></div><div class="sheet result-summary">${evaluations}<div><p>${escape(study.conclusion)}</p>${attachments(study)}</div></div></section>`;
}

function renderLive() {
  const snapshot = liveSnapshot || {};
  const archivedCompleted = Boolean(studies?.[liveStudy]?.completed_at);
  const label = campaignView.status(snapshot, archivedCompleted);
  for (const node of view.querySelectorAll('[data-live-state]')) node.innerHTML = statusBadge(label === '失败' ? 'FAILED' : label === '已完成' ? 'COMPLETED' : snapshot.connected ? snapshot.status?.phase : 'UNCONFIRMED', label);
  const home = document.getElementById('latest-study');
  if (home) home.textContent = [label, campaignView.phase(snapshot.status || {}, snapshot)].filter(Boolean).join(' · ');
  const detail = document.getElementById('full-ib-live');
  if (detail) {
    const markup = campaignView.details(snapshot, archivedCompleted);
    if (detail.liveMarkup !== markup) {
      detail.liveMarkup = markup;
      detail.innerHTML = markup;
    }
  }
}

async function fetchJSON(url, options) {
  const response = await fetch(url, {signal: AbortSignal.timeout(5000), ...options});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `HTTP ${response.status}`);
  return body;
}

async function refreshLive() {
  if (area !== 'research' || document.hidden || !studies?.[liveStudy] || refreshLive.pending) return;
  refreshLive.pending = true;
  const previous = liveSnapshot;
  try {
    liveSnapshot = await fetchJSON(`/api/live/${liveStudy}`);
  } catch {
    liveSnapshot = {...liveSnapshot, connected: false, running: false, sync_error: 'api_unavailable'};
  } finally {
    refreshLive.pending = false;
  }
  const phaseChanged = previous?.status?.phase !== liveSnapshot?.status?.phase;
  if (phaseChanged && currentKey() === liveStudy && details.has(liveStudy)) {
    void loadDetail(liveStudy, true);
  }
  if ((view.querySelector('#latest-study, .active-strip') && previous?.running !== liveSnapshot.running)
      || (view.querySelector('#recent, #question-results') &&
          (phaseChanged || previous?.results_updated_at !== liveSnapshot.results_updated_at))) route(false);
  else renderLive();
}

function pathParts(path = location.pathname) {
  return path.split('/').filter(Boolean).map(part => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
}

function experimentKey(key) {
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

function currentKey() {
  const [page, key] = pathParts();
  return page === 'experiments' ? experimentKey(key) : '';
}

async function refreshCatalog() {
  if (area !== 'research' || document.hidden || refreshCatalog.pending) return;
  if (studies && currentKey()) return;
  refreshCatalog.pending = true;
  try {
    const next = await fetchJSON('/api/experiments');
    const changed = JSON.stringify(next.studies) !== JSON.stringify(studies) ||
      JSON.stringify(next.questions) !== JSON.stringify(questions);
    studies = next.studies;
    liveStudy = next.live_study;
    questions = next.questions;
    aliases = next.aliases;
    catalogError = '';
    if (changed) route(false);
    if (!liveSnapshot) void refreshLive();
  } catch (error) {
    catalogError = `实验目录暂时无法读取（${error.message}）`;
    if (!studies) route(false);
  } finally {
    refreshCatalog.pending = false;
  }
}

async function loadDetail(key, reload = false) {
  if (detailLoading.has(key) || (!reload && details.has(key))) return;
  detailLoading.add(key);
  try {
    details.set(key, await fetchJSON(`/api/experiments/${encodeURIComponent(key)}`));
    detailErrors.delete(key);
  } catch (error) {
    detailErrors.set(key, error.message);
  } finally {
    detailLoading.delete(key);
  }
  if (currentKey() === key && !document.getElementById('editor')?.open) {
    route(false, false);
    const section = pathParts()[2];
    if (section) document.getElementById(section)?.scrollIntoView();
  }
}

function experiment(key) {
  const detail = details.get(key);
  const study = detail ? {...detail, ...currentStudy(key)} : currentStudy(key);
  const question = questions.find(q => q.studies.includes(key));
  const data = detail?.comparison;
  for (const [i, group] of [...new Set((data || []).map(run => run.group))].entries()) {
    if (/^[A-Za-z0-9_-]+$/.test(group)) groups[group] = {label: escape(study.groups?.[group] || group),
      color: ['var(--accent)','var(--steel)','var(--sage)','var(--ochre)'][i % 4]};
  }
  const runs = data?.length ? data.filter(run => groups[run.group]) : null;
  if (runs?.length && !runs.some(run => run.group === selectedControl)) selectedControl = runs[0].group;
  const charts = graphs(study, runs, detail?.primary);
  const running = key === liveStudy;
  const registeredRuns = detail?.runs?.filter(run => run.id !== detail?.primary?.id) || [];
  const error = detailErrors.get(key);
  const notice = error ? `<p role="alert">运行数据暂时无法读取（${escape(error)}）。 <button class="button" data-action="retry-detail">重试</button></p>` : '';
  return `${crumbs(question)}<div class="heading"><div><h1>${escape(study.name)}</h1><div class="summary-meta"><time datetime="${escape(study.date)}">${escape(study.date)}</time>${running ? '<span data-live-state></span>' : statusBadge(study.status)}${place(study.place)}<span>${escape(study.kind)}</span>${samples(study.samples)}</div></div>${study.editable ? '<button type="button" class="button" data-action="edit">编辑</button>' : ''}</div>
  <div class="detail-top"><section class="sheet purpose"><h2>实验目的</h2><p>${escape(study.purpose)}</p>${study.requirement ? `<p class="muted">${escape(study.requirement)}</p>` : ''}${study.description ? `<p>${escape(study.description)}</p>` : ''}${study.request ? `<details><summary>原始提示词</summary><p>${escape(study.request)}</p></details>` : ''}</section>${lineage(key)}</div>
  ${changeBlock(study)}
  <nav class="jumpbar" aria-label="实验详情章节"><a href="${studyLink(key, 'results')}">${running ? '运行结果与附件' : detail?.primary?.evaluations.length ? '验证与测试' : study.commonSteps ? '实验结论' : '主要指标'} <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>
  ${running ? `<a href="${studyLink(key, 'progress')}">各组轮末进度 <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>` : ''}
  ${!running && runs ? `<a href="${studyLink(key, 'runs')}">逐种子结果 <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>` : ''}
  ${charts || running ? `<a href="${studyLink(key, 'curves')}">曲线 <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>` : ''}
  ${running && runs ? `<a href="${studyLink(key, 'runs')}">逐种子结果 <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>` : ''}
  ${running ? `<a href="${runLink(key)}">组合运行监控 ${arrow}</a>` : ''}
  ${study.primary_run && (!running || study.primary_run !== key) ? `<a href="${runLink(study.primary_run)}">单次运行监控 ${arrow}</a>` : ''}</nav>
  ${notice}${running ? `<section id="results" class="section">${registeredRuns.length ? campaignView.results(registeredRuns, true, '运行结果与附件') : '<div class="section-head"><h2>运行结果与附件</h2></div>'}${attachments(study)}</section><div id="full-ib-live"></div>${runs ? runTable(study, runs) : ''}` : `
  ${resultSummary(study, detail?.primary)}${registeredRuns.length ? campaignView.results(registeredRuns) : ''}
  ${runs ? runTable(study, runs) : ''}${charts}`}
  ${study.editable ? editPanel(key, study) : ''}`;
}

function route(scroll = true, requestDetail = true) {
  if (area !== 'research') return;
  const [page = 'lineage', routeKey, section] = pathParts();
  if (!studies) {
    markNavigation(page, '实验观测台');
    view.innerHTML = `<h1>实验观测台</h1><p role="status">${escape(catalogError || '正在读取实验目录')}</p>${catalogError ? '<button class="button" data-action="retry-catalog">重试</button>' : ''}`;
    return;
  }
  const key = page === 'experiments' ? experimentKey(routeKey) : routeKey;
  const question = questions.find(item => item.id === key);
  if (page === 'questions' && question) view.innerHTML = questionPage(question);
  else if (page === 'experiments' && Object.hasOwn(studies, key)) {
    if (key !== routeKey) history.replaceState(null, '', studyLink(key, section));
    view.innerHTML = experiment(key);
    if (requestDetail) void loadDetail(key);
  } else if (page === 'experiments' || page === 'questions') {
    view.innerHTML = `<h1>记录不存在</h1><p>${escape(routeKey)}</p><a href="/roadmap">查看研究路线</a>`;
  } else if (page === 'recent') {
    view.innerHTML = recentPage();
  } else if (page === 'roadmap') {
    view.innerHTML = roadmapPage();
  } else {
    view.innerHTML = lineagePage();
  }
  markNavigation(page, view.querySelector('h1')?.textContent || '实验观测台');
  overviewObserver?.disconnect();
  const graph = view.querySelector('.overview-graph');
  if (graph) startOverviewCanvas(graph);
  renderLive();
  if (scroll) {
    const target = document.getElementById(section || '');
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }
}

function markNavigation(page, title) {
  if (page === 'questions' || page === 'experiments') page = 'roadmap';
  document.title = `${title} · 实验观测台`;
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

async function showArchive(study, doc) {
  const controller = new AbortController();
  archiveRequest = controller;
  const query = new URLSearchParams();
  if (study) query.set('study', study);
  if (doc) query.set('doc', doc);
  view.innerHTML = '<h1>实验档案</h1><p role="status">正在读取实验档案</p>';
  try {
    const data = await fetchJSON(`/api/history?${query}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    });
    if (!controller.signal.aborted) {
      view.innerHTML = data.html;
      const item = view.querySelector('.archive-study[aria-current]');
      if (item && item.parentElement.scrollWidth > item.parentElement.clientWidth)
        item.parentElement.scrollLeft += item.getBoundingClientRect().left - item.parentElement.getBoundingClientRect().left;
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      view.innerHTML = `<h1>实验档案</h1><p role="alert">${escape(error.message)}</p><a href="/history">查看实验档案列表</a>`;
    }
  }
}

function navigateRoute() {
  stopRuntime?.();
  stopRuntime = undefined;
  archiveRequest?.abort();
  archiveRequest = undefined;
  overviewObserver?.disconnect();
  const [page = 'lineage', key] = pathParts();
  const query = new URLSearchParams(location.search);
  if (page === 'runs') {
    area = 'runs';
    markNavigation('runs', '运行监控');
    view.replaceChildren(document.getElementById('runtime-template').content.cloneNode(true));
    stopRuntime = mountRuntime(view.firstElementChild, key, query.get('study'));
    window.scrollTo(0, 0);
  } else if (page === 'history') {
    area = 'history';
    markNavigation('history', '实验档案');
    void showArchive(key, query.get('doc'));
    window.scrollTo(0, 0);
  } else {
    area = 'research';
    route();
    if (!studies) void refreshCatalog();
    else if (!liveSnapshot) void refreshLive();
  }
}

function rewriteLegacyFragment() {
  if (!['/', '/lineage'].includes(location.pathname) || !location.hash.startsWith('#/')) return false;
  const [page, key, section] = pathParts(location.hash.slice(1));
  const chapter = ['results', 'runs', 'progress', 'curves'].includes(section) ? section : '';
  let path = '/lineage';
  if (page === 'experiment' && key) path = studyLink(experimentKey(key), chapter);
  else if (page === 'question' && key) path = questionLink(key);
  else if (page === 'recent' || (page === 'home' && key === 'recent')) path = '/recent';
  else if (page === 'roadmap' || (page === 'home' && key === 'roadmap')) path = '/roadmap';
  history.replaceState(null, '', path);
  return true;
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  let link = event.target.closest('a[href]');
  if (!link && window.getSelection()?.isCollapsed) {
    link = event.target.closest('.catalog-table .data-row')?.querySelector('.experiment-name');
  }
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.hash || url.pathname === '/history/file') return;
  if (!/^\/(?:lineage|recent|roadmap|runs|history|experiments|questions)(?:\/|$)/.test(url.pathname)) return;
  event.preventDefault();
  if (url.href !== location.href) history.pushState(null, '', url);
  navigateRoute();
});

function trackedStudy(target) {
  return target instanceof Element ? target.closest('[data-study-hover]') : null;
}

view.addEventListener('pointerover', event => {
  const node = trackedStudy(event.target);
  if (node && node !== trackedStudy(event.relatedTarget)) highlightOverview(node.dataset.studyHover);
});
view.addEventListener('pointerout', event => {
  if (trackedStudy(event.target) && !trackedStudy(event.relatedTarget)) {
    const focused = document.activeElement?.matches(':focus-visible') ? trackedStudy(document.activeElement) : null;
    highlightOverview(focused?.dataset.studyHover);
  }
});
view.addEventListener('focusin', event => {
  const node = trackedStudy(event.target);
  if (node) highlightOverview(node.dataset.studyHover);
});
view.addEventListener('focusout', event => {
  if (trackedStudy(event.target)) {
    highlightOverview(trackedStudy(event.relatedTarget)?.dataset.studyHover);
  }
});

view.addEventListener('change', event => {
  const field = event.target.dataset.filter;
  if (field) {
    filters[field] = event.target.value;
    route(false);
    view.querySelector(`[data-filter="${field}"]`)?.focus({preventScroll: true});
  } else if (event.target.id === 'control') {
    selectedControl = event.target.value;
    route(false);
    document.getElementById('control')?.focus({preventScroll: true});
  }
});
view.addEventListener('reset', event => {
  if (!event.target.matches('.filters')) return;
  for (const field of Object.keys(filters)) filters[field] = '';
  route(false);
  view.querySelector('.filters button')?.focus({preventScroll: true});
});
view.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'edit') document.getElementById('editor').showModal();
  if (action === 'close') document.getElementById('editor').close();
  if (action === 'retry-detail') void loadDetail(currentKey(), true);
  if (action === 'retry-catalog') void refreshCatalog();
});
view.addEventListener('submit', async event => {
  if (event.target.id !== 'edit-form') return;
  event.preventDefault();
  const editor = event.target;
  const {study: key, revision} = editor.dataset;
  const form = new FormData(editor);
  const button = editor.querySelector('[type=submit]');
  button.disabled = true;
  try {
    studies[key] = await fetchJSON(`/api/experiments/${encodeURIComponent(key)}`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({revision, purpose: form.get('purpose'), requirement: form.get('requirement'),
        description: form.get('description'), parents: form.getAll('parents')}),
    });
    if (currentKey() === key) {
      route(false);
      view.querySelector('[data-action="edit"]')?.focus({preventScroll: true});
    }
  } catch (error) {
    editor.querySelector('#edit-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
window.addEventListener('popstate', () => {
  rewriteLegacyFragment();
  navigateRoute();
});
window.addEventListener('hashchange', () => {
  if (rewriteLegacyFragment()) navigateRoute();
});
if (!rewriteLegacyFragment() && location.pathname === '/') history.replaceState(null, '', '/lineage');
navigateRoute();
setInterval(refreshLive, 4000);
setInterval(refreshCatalog, 12000);
