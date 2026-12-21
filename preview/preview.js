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
  PASS: '检查通过', STOPPED: '已停止', TIME_LIMIT: '达到时间上限', PARTIAL: '状态不一',
  INTERRUPTED: '已中断', CANCELLED: '已取消', CANCELED: '已取消', PENDING: '等待中', QUEUED: '排队中'};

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

function projectLineage(records, state) {
  const ids = Object.keys(records);
  const up = new Map(ids.map(id => [id, records[id].parents.filter(p => Object.hasOwn(records,p))]));
  const down = new Map(ids.map(id => [id, []]));
  for (const [id, parents] of up) for (const p of parents) down.get(p).push(id);
  const choices = new Map(), folds = new Map(), context = new Set();
  let core = new Set(ids), error = '';
  if (state.mode === 'time') {
    core = new Set(ids.filter(id => {
      const date = records[id].date;
      return date && (!state.from || date >= state.from) && (!state.to || date <= state.to);
    }));
    if (!core.size) error = state.from > state.to && state.to ? '开始日期不能晚于结束日期' : '这段时间没有登记实验';
  }
  if (state.mode === 'path' && state.end) {
    // Memoize best paths. An explicit start excludes parents unreachable from that start.
    const memo = new Map();
    function best(id) {
      if (memo.has(id)) return memo.get(id);
      memo.set(id, null);
      const candidates = id === state.start ? [] : up.get(id).filter(p => best(p));
      candidates.sort((a,b) => best(b).length - best(a).length || a.localeCompare(b));
      const selected = candidates.includes(state.via?.[id]) ? state.via[id] : candidates[0];
      if (candidates.length > 1) choices.set(id,{candidates,selected});
      const path = selected ? [...best(selected),id] : (!state.start || id === state.start ? [id] : null);
      memo.set(id,path);
      return path;
    }
    core = new Set(up.has(state.end) ? best(state.end) : []);
    if (!core.size) error = '起点无法沿血缘到达终点，请调整起点或交换两端';
  }
  // Stop at the selected set. A shared descendant is counted only once per branch.
  for (const [dir,links] of [['up',up],['down',down]]) {
    for (const id of core) for (const near of links.get(id)) {
      if (core.has(near)) continue;
      context.add(near);
      const key = near + ':' + dir;
      if (folds.has(key)) continue;
      const members = new Set(), boundary = new Set(), queue = [near];
      for (const next of queue) {
        if (core.has(next)) { boundary.add(next); continue; }
        if (members.has(next)) continue;
        members.add(next);
        queue.push(...links.get(next));
      }
      folds.set(key,{near,dir,members,boundary});
    }
  }
  for (const [key,fold] of folds) {
    fold.hidden = new Set([...fold.members].filter(id => !context.has(id)));
    if (!fold.hidden.size) folds.delete(key);
  }
  // A hidden detour can leave the path and rejoin it. Keep its two visible
  // ends ordered, but never add the detour to the recorded direct parents.
  const bridges = new Map();
  for (const fold of folds.values()) {
    if (fold.dir !== 'down') continue;
    const queue = [...down.get(fold.near)], seen = new Set();
    for (const id of queue) {
      if (seen.has(id) || !fold.hidden.has(id)) continue;
      seen.add(id);
      for (const child of down.get(id)) {
        if (context.has(child) && folds.has(child+':up') && !up.get(child).includes(fold.near)) {
          if (!bridges.has(child)) bridges.set(child,new Set());
          bridges.get(child).add(fold.near);
        } else queue.push(child);
      }
    }
  }
  const branch = folds.get(state.branch);
  if (branch) {
    bridges.clear();
    const prior = core;
    core = branch.members;
    context.clear();
    for (const id of core) for (const neighbor of [...up.get(id),...down.get(id)]) {
      if (prior.has(neighbor)) context.add(neighbor);
    }
  }
  const visible = new Set([...core,...context]);
  return {core,context,visible,choices,folds,branch,error,up,bridges};
}

let lineageState, projection;
const lineageStorage = 'observatory.lineage.v1';
function saveLineage(state, push = false) {
  history[push ? 'pushState' : 'replaceState']({...history.state,lineage:state}, '', location.href);
  const {branch,camera,...preferences} = state;
  try { localStorage.setItem(lineageStorage,JSON.stringify(preferences)); } catch {}
}
function defaultTimeWindow(now = Date.now()/1000) {
  const dates = Object.values(studies).map(s=>s.date).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d))).sort();
  const to = dateISO(now);
  for (const days of [7,30]) {
    const from = dateISO(now-(days-1)*86400);
    if (dates.some(d=>d>=from && d<=to)) {
      return {days,from,to,rangeNote:days===7?'':'近 7 天没有实验，已显示近 30 天。'};
    }
  }
  if (!dates.length) return {mode:'all',days:0,from:'',to:'',rangeNote:'实验未登记日期，已显示全部血缘。'};
  const latest = dates.at(-1);
  return {days:0,to:latest,from:dateISO(Date.parse(latest)/1000-6*86400),
          rangeNote:'近 30 天没有实验，已显示最近实验日期及此前 6 天。'};
}
function readLineage() {
  let state = history.state?.lineage;
  if (!state) {
    try { state = JSON.parse(localStorage.getItem(lineageStorage)); } catch {}
  }
  state = {...{mode:'all'},...state};
  if (state.mode === 'time' && state.days) {
    const now = Date.now()/1000;
    state.to = dateISO(now);
    state.from = dateISO(now - (state.days - 1)*86400);
  }
  return state;
}
function lineageTools(s,g) {
  const label = id => escape(studies[id]?.name || '选择实验');
  if (g.branch) return `<div class="lg-bar"><button data-lg="back">← 返回${s.mode === 'time'?'时间筛选':'主线'}</button>
    <button data-lg="back" class="lg-crumb">${s.mode === 'time'?s.from+' 至 '+s.to:label(s.end)}</button>
    <span> / </span><strong>${label(g.branch.near)}</strong><span>${g.core.size} 项实验</span></div>`;
  const tab = (id,text,on) => `<button data-lg="${id}" aria-pressed="${on}">${text}</button>`;
  let fields = '';
  if (s.mode === 'time') {
    fields = [1,3,7,30].map(n=>tab('days-'+n,n===1?'今天':'近 '+n+' 天',s.days===n)).join('') +
      `<label><input type="date" aria-label="开始日期" data-lg-date="from" value="${escape(s.from)}"></label> 至
      <label><input type="date" aria-label="结束日期" data-lg-date="to" value="${escape(s.to)}"></label>`;
  }
  if (s.mode === 'path') {
    const picker = (key,text,empty) => `<button class="lg-pick" data-lg="${key}" title="${label(s[key])}">${text} · ${s[key]?label(s[key]):empty} ▾</button>`;
    fields = picker('start','起点','自动追溯') + `<button data-lg="swap" title="交换起点和终点" ${s.start&&s.end?'':'disabled'}>⇄</button>` +
      picker('end','终点','选择实验') + (s.end && !g.error ? `<span>${Object.keys(s.via||{}).length?'指定路径':'推荐路径'} · ${g.core.size} 项</span>
      <button data-lg="locate">定位目标</button>` : '');
  }
  return `<div class="lg-bar"><div class="lg-tabs">${[['all','全部血缘'],['time','按时间'],['path','按主线']].map(([k,t])=>tab(k,t,s.mode===k)).join('')}</div>
    ${fields}${s.mode==='all'?'':'<button data-lg="all" class="lg-clear">重置</button>'}
    ${s.rangeNote?`<span role="status">${escape(s.rangeNote)}</span>`:''}</div>`;
}

function overview() {
  const s = lineageState = readLineage();
  const g = projection = projectLineage(studies,s);
  const path = s.mode==='path' && s.end && !g.branch;
  const parentsOf = id => g.up.get(id).filter(p=>g.visible.has(p));
  const layers = [];
  const ranks = new Map();
  const visiting = new Set();
  const edges = [];
  const rank = key => {
    if (!ranks.has(key)) {
      if (visiting.has(key)) return 0;
      visiting.add(key);
      const parents = [...parentsOf(key),...(g.bridges.get(key)||[])];
      ranks.set(key, parents.length ? 1 + Math.max(...parents.map(rank)) : 0);
      visiting.delete(key);
    }
    return ranks.get(key);
  };

  for (const key of g.visible) {
    const layer = rank(key);
    (layers[layer] ??= []).push(key);
    for (const parent of parentsOf(key)) edges.push([parent, key]);
    for (const parent of g.bridges.get(key)||[]) edges.push([parent,key]);
  }
  const order = new Map([...g.core].map((id,i)=>[id,i]));
  function edgeStyle(parent,child) {
    if (g.bridges.get(child)?.has(parent)) return 'lg-side lg-bridge';
    if (g.context.has(parent)||g.context.has(child)) return 'lg-side';
    return path && order.get(child)===order.get(parent)+1 ? 'lg-main' : '';
  }
  function node(key,i) {
    const {name,date} = currentStudy(key);
    const muted = g.context.has(key);
    const badge = path && key===s.end ? '终点' : path && key===[...g.core][0] ? '起点' : '';
    const choice = path && !muted && g.choices.get(key);
    const foldButton = dir => {
      const id = key+':'+dir, f = g.folds.get(id);
      if (!f || g.branch) return '';
      return `<button class="lg-fold ${dir}" data-fold="${escape(id)}" aria-label="查看${dir==='up'?'上':'下'}游 ${f.hidden.size} 项实验">··· ${f.hidden.size}</button>`;
    };
    return `<div class="lg-item ${muted?'lg-muted':'lg-core'}">
      <a class="overview-node" data-study-hover="${escape(key)}" data-rank="${i}" href="${studyLink(key)}"><strong>${escape(name)}</strong><time datetime="${escape(date)}">${escape(date)} ${badge}</time></a>
      <button class="lg-more" aria-label="${escape(name)}的操作" data-menu="${escape(key)}">⋮</button>
      ${choice?`<button class="lg-choice" data-via="${escape(key)}">${choice.candidates.length} 个上游 ▾</button>`:''}
      ${foldButton('up')}${foldButton('down')}</div>`;
  }

  return `<section id="overview" aria-labelledby="overview-title">
    <div class="section-head workspace-heading overview-heading"><h1 class="page-title" id="overview-title">实验血缘</h1><span>${g.core.size} 项实验${g.context.size?' · '+g.context.size+' 项关联':''}</span>
      <div class="canvas-tools" role="group" aria-label="画布缩放">
        <button type="button" data-canvas="out" aria-label="缩小画布"><svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-minus"/></svg></button>
        <output class="canvas-scale" aria-label="缩放比例"></output>
        <button type="button" data-canvas="in" aria-label="放大画布"><svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-plus"/></svg></button>
        <button type="button" data-canvas="read" class="canvas-fit">可读大小</button>
        <button type="button" data-canvas="fit" class="canvas-fit">适应全图</button>
      </div>
    </div>
    ${lineageTools(s,g)}
    <div class="sheet overview">${g.error?`<div class="lg-empty">${g.error}<button data-lg="all">清除筛选</button></div>`:`<div class="overview-viewport" tabindex="0" aria-label="实验血缘画布" aria-describedby="canvas-hint">
    <div class="overview-graph ${g.context.size&&!g.branch?'lg-filtered':''} ${g.bridges.size?'lg-bridged':''} ${path?'lg-path':''}">
      <svg class="overview-edges" width="100%" height="100%" aria-hidden="true"><defs>
        <marker id="edge-arrow" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="10" refX="7" refY="5" orient="auto"><path d="M2 1.5 7 5 2 8.5" fill="none" stroke="context-stroke" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></marker>
      </defs>${edges.map(([parent, child]) => `<path class="overview-edge ${edgeStyle(parent,child)}" data-parent="${escape(parent)}" data-child="${escape(child)}" marker-end="url(#edge-arrow)"/>`).join('')}</svg>
      ${layers.map((layer,i)=>`<div class="overview-layer">${layer.map(key=>node(key,i)).join('')}</div>`).join('')}
    </div></div>`}<p class="canvas-hint" id="canvas-hint">拖动空白处平移 · Ctrl + 滚轮缩放${g.context.size?'　浅色为关联实验':''}${!g.branch && g.folds.size?' · 点击省略号查看分支':''}${g.bridges.size?' · 虚线经过折叠实验':''}
    <span>显示 ${g.visible.size} / ${Object.keys(studies).length} 项</span></p></div></section>`;
}

function changeLineage(changes) {
  const old = new Map([...view.querySelectorAll('.overview-node')].map(n=>[n.dataset.studyHover,n.getBoundingClientRect()]));
  if (changes.branch) saveLineage(lineageState);
  const next = {...lineageState,branch:null,camera:null,rangeNote:'',...changes};
  if (lineageState.branch && !changes.branch) {
    // Switching to a new filter from a branch leaves its return entry intact.
    saveLineage(next,true);
  } else saveLineage(next,Boolean(changes.branch));
  route(false);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const graph = view.querySelector('.overview-graph');
  if (!graph) return;
  const scale = graph.getBoundingClientRect().width/graph.offsetWidth;
  for (const n of graph.querySelectorAll('.overview-node')) {
    const prev = old.get(n.dataset.studyHover), rect = n.getBoundingClientRect();
    const dx = prev ? (prev.left-rect.left)/scale : 0, dy = prev ? (prev.top-rect.top)/scale : 0;
    n.parentElement.animate([{opacity:.25, transform:`translate(${dx}px,${dy}px)`},{opacity:1,transform:'none'}],{duration:260,easing:'ease-out'});
  }
}
function lineagePopup(anchor,html,tip=false) {
  view.querySelector('.lg-popup')?.remove();
  const box = document.createElement('div');
  box.className = 'lg-popup' + (tip?' lg-tip':'');
  box.popover = tip?'manual':'auto';
  box.innerHTML = html;
  view.querySelector('#overview').append(box);
  box.showPopover();
  const r = anchor.getBoundingClientRect();
  box.style.left = Math.max(8,Math.min(r.left,innerWidth-box.offsetWidth-8))+'px';
  const gap = tip ? 0 : 6;
  box.style.top = Math.max(8,r.bottom+box.offsetHeight+gap+8>innerHeight?r.top-box.offsetHeight-gap:r.bottom+gap)+'px';
  if (tip) {
    box.foldAnchor = anchor;
  } else {
    box.addEventListener('toggle',()=>{if (!box.matches(':popover-open')) box.remove();});
    box.querySelector('input,button')?.focus({preventScroll:true});
  }
  return box;
}
function pickLineage(anchor,key) {
  const sorted = Object.values(studies).sort((a,b)=>b.date.localeCompare(a.date)||a.name.localeCompare(b.name));
  const box = lineagePopup(anchor,`<input type="search" placeholder="搜索实验名称或 ID" aria-label="搜索实验名称或 ID"><div></div>`);
  const input = box.querySelector('input'), list = box.querySelector('div');
  function update() {
    const q = input.value.trim().toLowerCase();
    const items = sorted.filter(item=>(item.name+' '+item.id).toLowerCase().includes(q));
    list.innerHTML = (key==='start'&&!q?'<button data-start="">自动追溯</button>':'') +
      (items.map(item=>`<button data-${key}="${escape(item.id)}">${escape(item.name)}<small>${escape(item.date)} · ${escape(item.id)}</small></button>`).join('') || '<p>未找到匹配实验</p>');
  }
  input.oninput = update;
  input.onkeydown = e=>{if(e.key==='Enter') list.querySelector('button')?.click();};
  update();
  box.style.top = Math.max(8, Math.min(anchor.getBoundingClientRect().bottom+6,innerHeight-box.offsetHeight-8))+'px';
}
function previewFold(e) {
  const btn = e.target.closest?.('[data-fold]');
  const open = view.querySelector('.lg-popup:popover-open');
  if (open && (open.contains(e.target) || (btn && open.foldAnchor === btn))) {
    clearTimeout(open.closeTimer);
    return;
  }
  if (!btn || (open && !open.foldAnchor)) return;
  const f = projection.folds.get(btn.dataset.fold);
  const link = id => `<a href="${studyLink(id)}">${escape(studies[id].name)}</a>`;
  lineagePopup(btn,`<strong>${link(f.near)}</strong><small>${escape(studies[f.near].date)} · 折叠 ${f.hidden.size} 项</small>
    ${[...f.hidden].slice(0,5).map(link).join('')}
    <button type="button" data-open-fold="${escape(btn.dataset.fold)}">点击查看此分支 →</button>`,true);
}
function leaveFold(e) {
  const box = view.querySelector('.lg-tip:popover-open');
  if (!box || !(box.contains(e.target) || box.foldAnchor === e.target)) return;
  if (e.relatedTarget instanceof Node && (box.contains(e.relatedTarget) || box.foldAnchor === e.relatedTarget)) return;
  clearTimeout(box.closeTimer);
  box.closeTimer = setTimeout(()=>{
    if (!box.matches(':hover, :focus-within') && !box.foldAnchor.matches(':hover, :focus-visible')) box.remove();
  },250);
}
view.addEventListener('pointerover',previewFold);
view.addEventListener('focusin',previewFold);
view.addEventListener('pointerout',leaveFold);
view.addEventListener('focusout',leaveFold);
view.addEventListener('keydown',e=>{
  const box = view.querySelector('.lg-tip:popover-open');
  if (!box) return;
  if (e.key==='Escape') {
    if (box.contains(e.target)) box.foldAnchor.focus({preventScroll:true});
    box.remove();
  } else if (e.key==='Tab' && !e.shiftKey && e.target===box.foldAnchor) {
    e.preventDefault();
    box.querySelector('a').focus();
  }
});
view.addEventListener('change',e=>{
  const key = e.target.dataset.lgDate;
  if (key) changeLineage({days:0,[key]:e.target.value});
});
document.addEventListener('keydown',e=>{
  if (e.key==='Escape' && view.querySelector('#overview') && lineageState.branch && !view.querySelector('.lg-popup:not(.lg-tip):popover-open')) history.back();
});
view.addEventListener('click',e=>{
  const btn = e.target.closest('#overview button');
  if (!btn) return;
  const d = btn.dataset, action = d.lg, s = lineageState;
  if (d.fold || d.openFold) return changeLineage({branch:d.fold || d.openFold});
  if (d.menu) {
    const id = escape(d.menu);
    return lineagePopup(btn,`<a href="${studyLink(d.menu)}">查看实验详情</a><button data-focus-path="${id}">聚焦此实验的主线</button><button data-start="${id}">设为起点</button><button data-end="${id}">设为终点</button>`);
  }
  if (d.via) {
    const c = projection.choices.get(d.via);
    return lineagePopup(btn,'<strong>切换路径 · 选择直接上游</strong>'+c.candidates.map(p=>`<button data-parent-of="${escape(d.via)}" data-source="${escape(p)}">${p===c.selected?'✓ ':''}${escape(studies[p].name)}</button>`).join(''));
  }
  if (d.parentOf) return changeLineage({via:{...s.via,[d.parentOf]:d.source}});
  if (d.focusPath) return changeLineage({mode:'path',start:'',end:d.focusPath,via:{}});
  if ('start' in d || d.end) {
    const key = 'start' in d?'start':'end';
    changeLineage({mode:'path',[key]:d[key],via:{}});
    if (!lineageState.end) pickLineage(view.querySelector('[data-lg="end"]'),'end');
    return;
  }
  if (action==='back') return history.back();
  if (action==='all') return changeLineage({mode:'all',start:'',end:'',via:{},days:0,from:'',to:''});
  if (action==='time') return changeLineage({mode:'time',...defaultTimeWindow()});
  if (action?.startsWith('days-')) return changeLineage({mode:'time',days:Number(action.slice(5))});
  if (action==='swap') return changeLineage({start:s.end,end:s.start,via:{}});
  if (action==='path') {
    changeLineage({mode:'path'});
    if (!s.end) pickLineage(view.querySelector('[data-lg="end"]'),'end');
  }
  if (action==='start'||action==='end') pickLineage(btn,action);
});

// Balance the context cards around a common baseline without changing their ranks.
function alignPath(graph) {
  if (!graph.classList.contains('lg-path')) return;
  const columns = [...graph.querySelectorAll('.overview-layer')];
  let baseline = 0;
  for (const column of columns) {
    const primary = column.querySelector('.lg-core');
    if (!primary) continue;
    const sides = [...column.querySelectorAll('.lg-muted')];
    sides.forEach((item,i)=>{if (i%2===0) column.insertBefore(item,primary);});
    column.center = primary.getBoundingClientRect().top-column.getBoundingClientRect().top+primary.offsetHeight/2;
    baseline = Math.max(baseline,column.center);
  }
  for (const column of columns) if (column.center) {
    column.style.alignSelf = 'start';
    column.style.paddingTop = (baseline-column.center)+'px';
  }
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
  let drag, pending;
  const map = document.createElement('button');
  map.className = 'canvas-map';
  map.setAttribute('aria-label','血缘缩略图，拖动蓝框平移，点击定位，方向键平移');
  map.title = '拖动蓝框平移 · 点击定位 · 方向键平移';
  const navigator = document.createElement('span');
  navigator.className = 'map-navigator';
  navigator.setAttribute('role','group');
  navigator.setAttribute('aria-label','缩略图与画布缩放');
  const field = document.createElement('label');
  field.className = 'map-percent';
  field.title = '输入 12% 至 250%，回车确认，Esc 取消';
  field.innerHTML = '<input type="text" inputmode="numeric" autocomplete="off" aria-label="画布缩放百分比">%';
  const input = field.querySelector('input');
  function zoomButton(action) {
    const original = tools.querySelector('[data-canvas="'+action+'"]');
    const button = original.cloneNode(true);
    button.removeAttribute('data-canvas');
    button.title = button.getAttribute('aria-label');
    button.addEventListener('click',()=>original.click());
    return button;
  }
  navigator.append(map,zoomButton('out'),field,zoomButton('in'));
  graph.closest('#overview').querySelector('.canvas-hint').prepend(navigator);
  const displayedScale = () => String(Math.round(scale*100));
  input.addEventListener('focus',()=>input.select());
  input.addEventListener('keydown',event=>{
    if (event.isComposing || !['Enter','Escape'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key==='Escape') input.value = displayedScale();
    input.blur();
  });
  input.addEventListener('blur',()=>{
    const value = input.value.trim().replace(/[%％]$/, '').trim();
    if (/^\d+$/.test(value) && Number(value)!==Number(displayedScale())) {
      zoom(Number(value)/100/scale);
    }
    input.value = displayedScale();
  });
  function buildMap() {
    const base = graph.getBoundingClientRect();
    const width = graph.offsetWidth, height = graph.offsetHeight;
    const nodes = [...graph.querySelectorAll('.overview-node')].map(n=>{
      const rect = n.getBoundingClientRect();
      return `<rect x="${rect.left-base.left}" y="${rect.top-base.top}" width="${rect.width}" height="${rect.height}" rx="8" fill="${n.closest('.lg-muted')?'#bfccd6':'#6486a3'}"/>`;
    });
    map.innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true">${nodes.join('')}<rect class="map-window" vector-effect="non-scaling-stroke"/></svg>`;
    return map.querySelector('.map-window');
  }
  let frame;
  function readAt(cx,cy) {
    scale = 1;
    pan(viewport.clientWidth/2-cx,viewport.clientHeight/2-cy);
  }
  function mapPoint(event) {
    const matrix = map.firstElementChild.getScreenCTM();
    return new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
  }
  let mapDrag, suppressClick = false;
  map.addEventListener('pointerdown', event=>{
    if (event.button !== 0 || !event.isPrimary || mapDrag) return;
    suppressClick = false;
    const point = mapPoint(event);
    // Keep the grab point inside the frame fixed, even at non-unit zoom.
    const anchor = !fitted && frame.isPointInFill(point);
    mapDrag = {
      id:event.pointerId, startX:event.clientX, startY:event.clientY,
      scale:fitted ? 1 : scale,
      offsetX:anchor ? x + point.x*scale : viewport.clientWidth/2,
      offsetY:anchor ? y + point.y*scale : viewport.clientHeight/2,
    };
    map.setPointerCapture(event.pointerId);
  });
  map.addEventListener('pointermove', event=>{
    if (mapDrag?.id !== event.pointerId) return;
    if (!suppressClick && Math.hypot(event.clientX-mapDrag.startX,event.clientY-mapDrag.startY)<3) return;
    suppressClick = true;
    map.classList.add('is-panning');
    const point = mapPoint(event);
    scale = mapDrag.scale;
    const clamp = (value, size, space) => size <= space ? (space-size)/2 : Math.max(space-size,Math.min(0,value));
    pan(clamp(mapDrag.offsetX-point.x*scale,graph.offsetWidth*scale,viewport.clientWidth),
        clamp(mapDrag.offsetY-point.y*scale,graph.offsetHeight*scale,viewport.clientHeight));
  });
  function endMapDrag(event) {
    if (mapDrag?.id !== event.pointerId) return;
    mapDrag = undefined;
    map.classList.remove('is-panning');
  }
  map.addEventListener('pointerup',endMapDrag);
  map.addEventListener('pointercancel',endMapDrag);
  map.addEventListener('lostpointercapture',endMapDrag);
  map.onclick = event=>{
    if (!event.detail || suppressClick) return;
    const point = mapPoint(event);
    readAt(Math.max(0,Math.min(graph.offsetWidth,point.x)),Math.max(0,Math.min(graph.offsetHeight,point.y)));
  };
  map.onkeydown = e=>{
    const delta = {ArrowRight:[-1,0],ArrowLeft:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];
    if (!delta) return;
    e.preventDefault();
    pan(x+delta[0]*viewport.clientWidth*.6,y+delta[1]*viewport.clientHeight*.6);
  };
  function remember() {
    if (graph.isConnected && location.pathname==='/lineage') saveLineage(lineageState);
  }
  function locate() {
    const target = [...graph.querySelectorAll('.overview-node')].find(n=>n.dataset.studyHover===lineageState.end);
    if (!target) return;
    const rect = target.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    pan(x + bounds.left + viewport.clientWidth*.72 - rect.left - rect.width/2,
        y + bounds.top + viewport.clientHeight/2 - rect.top - rect.height/2);
  }
  graph.closest('#overview').querySelector('[data-lg="locate"]')?.addEventListener('click',locate);

  function draw() {
    graph.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    const percent = displayedScale()+'%';
    if (readout.textContent !== percent) input.value = displayedScale();
    lineageState.camera = {x,y,scale,fitted};
    frame.setAttribute('x',-x/scale);
    frame.setAttribute('y',-y/scale);
    frame.setAttribute('width',viewport.clientWidth/scale);
    frame.setAttribute('height',viewport.clientHeight/scale);
    map.hidden = graph.offsetWidth<=viewport.clientWidth && graph.offsetHeight<=viewport.clientHeight;
    clearTimeout(pending);
    pending = setTimeout(remember,150);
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
    if (action === 'read') {
      if (fitted) focusRecent();
      else readAt((viewport.clientWidth/2-x)/scale,(viewport.clientHeight/2-y)/scale);
    }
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
    if (event.button !== 0 || drag || trackedStudy(event.target) || event.target.closest('button')) return;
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
    const node = trackedStudy(event.target) || event.target.closest('button');
    if (!node?.matches(':focus-visible')) return;
    const frame = viewport.getBoundingClientRect();
    const card = node.getBoundingClientRect();
    const dx = Math.max(0, frame.left + 8 - card.left) + Math.min(0, frame.right - 8 - card.right);
    const dy = Math.max(0, frame.top + 8 - card.top) + Math.min(0, frame.bottom - 8 - card.bottom);
    if (dx || dy) pan(x + dx, y + dy);
  });

  alignPath(graph);
  positionOverview(graph);
  frame = buildMap();
  function focusRecent() {
    const candidates = [...graph.querySelectorAll('.lg-core .overview-node')];
    const target = candidates.find(n=>n.dataset.studyHover===(projection.branch?.near || (lineageState.mode==='path' && lineageState.end))) ||
      candidates.sort((a,b)=>studies[b.dataset.studyHover].date.localeCompare(studies[a.dataset.studyHover].date) || b.dataset.rank-a.dataset.rank)[0];
    if (!target) return;
    const base = graph.getBoundingClientRect(), rect = target.getBoundingClientRect();
    const cx = (rect.left-base.left+rect.width/2)/scale;
    const cy = (rect.top-base.top+rect.height/2)/scale;
    const center = (value,size,space)=>size<=space?size/2:Math.min(size-space/2,Math.max(space/2,value));
    readAt(center(cx,graph.offsetWidth,viewport.clientWidth),center(cy,graph.offsetHeight,viewport.clientHeight));
  }
  const camera = lineageState.camera;
  if (camera && !camera.fitted) {
    scale = camera.scale;
    pan(camera.x,camera.y);
  } else {
    fit();
    if (!camera && lineageState.mode==='all' && scale<.82) focusRecent();
    if (!camera && lineageState.mode!=='all' && scale < .82) {
      scale = .9;
      const left = projection.branch?.dir==='down';
      pan(left ? 0 : viewport.clientWidth-graph.offsetWidth*scale, (viewport.clientHeight-graph.offsetHeight*scale)/2);
      if (!projection.branch && lineageState.mode==='path' && lineageState.end) locate();
    }
  }
  remember();
  overviewObserver = new ResizeObserver(() => { if (fitted) fit(); else draw(); });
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
  const date = update && !study.date_only ? `${dateISO(updateTime(key))} ${updatedClock.format(update)}` : study.date;
  return `<tr class="data-row"><td class="name"><a class="experiment-name" href="${studyLink(key)}">${escape(study.name)}</a>${question ? `<small class="research-context">研究问题 · ${researchLink(question)}</small>` : ''}</td><td data-label="${update ? '更新时间' : '日期'}"><time datetime="${escape(update ? update.toISOString() : study.date)}">${escape(date)}</time></td><td data-label="状态">${key === liveStudy ? '<span data-live-state></span>' : statusBadge(study.status)}</td><td data-label="主机">${place(study.place)}</td><td data-label="样本" class="samples-cell">${samples(study.samples) || escape(study.scope?.join("、"))}</td><td data-label="类型" class="kind">${escape(study.kind || '—')}</td><td data-label="改动" class="change">${escape(study.change)}</td></tr>`;
}

function recentResult(key) {
  const {delta,conclusion} = currentStudy(key);
  const report = metricSummary(currentStudy(key));
  return `<tr class="recent-result"><td colspan="7"><div>
    <div class="recent-metric">${report || '暂无登记指标'}${delta ? '<p>'+escape(delta)+'</p>' : ''}</div>
    ${conclusion ? `<p>${escape(conclusion)}</p>` : ''}
  </div></td></tr>`;
}

const collapsedQuestions = new Set();
function catalog(rows, {groupByQuestion = true} = {}) {
  const body = rows.filter(row => row.studies.length).map(question => {
    const id = question.id || 'unassigned';
    const heading = groupByQuestion ? `<tr class="question-row"><th colspan="7" scope="rowgroup">
      <button class="question-toggle" data-group-key="${escape(id)}" aria-expanded="${!collapsedQuestions.has(id)}" aria-label="折叠或展开${escape(question.title)}">${question.studies.length} 项</button>
      <span class="research-label">${question.id ? '研究问题' : '实验归类'}</span>${researchLink(question)}</th></tr>` : '';
    return `<tbody class="experiment-group">${heading}${question.studies.map(key => recordRow(key, groupByQuestion ? null : question)+(groupByQuestion?'':recentResult(key))).join('')}</tbody>`;
  }).join('');
  if (!body) return '<div class="empty">没有符合条件的实验</div>';
  return `<div class="table-wrap catalog-wrap"><table class="catalog-table"><thead><tr>${['实验', groupByQuestion ? '日期' : '更新时间', '状态', '运行位置', '样本范围', '类型', '关键改动'].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>${body}</table></div>`;
}

let activeRuns;
function activeContent(records) {
  const runs = (records || []).filter(r=>r.state==='RUNNING' && r.kind!=='campaign');
  const covered = new Set(runs.map(r=>r.study_id));
  const links = runs.map(r=>`<p><a href="${runLink(r.id)}">${escape(r.id)}</a> · ${place(r.host || r.study_name)} ${statusBadge(r.state)}</p>`);
  for (const study of Object.values(studies)) {
    if (covered.has(study.id)) continue;
    const live = study.id === liveStudy;
    if (live ? !liveSnapshot?.running : study.inferred_status || !['RUNNING','TRAIN','EVALUATE','TEST','WAITING_GPU'].includes(study.status)) continue;
    links.push(`<p><a href="${studyLink(study.id)}">${escape(study.name)}</a> · ${place(study.place)}
      ${live ? '<span id="latest-study"></span>' : statusBadge(study.status)}</p>`);
  }
  if (records === null) links.push('<p>运行列表暂时无法读取</p>');
  return '<h2>正在运行</h2>' + (links.join('') || (records ? '<p>当前无运行任务</p>' : '<p>正在同步运行列表…</p>'));
}

async function refreshActiveRuns() {
  if (document.hidden || area!=='research' || !view.querySelector('.active-strip') || refreshActiveRuns.pending) return;
  refreshActiveRuns.pending = true;
  try {
    const data = await fetchJSON('/api/runtime',{signal:AbortSignal.timeout(15000)});
    activeRuns = data.records.filter(r=>r.state==='RUNNING');
  } catch {
    activeRuns = null;
  } finally {
    refreshActiveRuns.pending = false;
  }
  const strip = view.querySelector('.active-strip');
  if (strip) {
    const content = activeContent(activeRuns);
    if (content !== strip.lastContent) {
      strip.innerHTML = strip.lastContent = content;
      renderLive();
    }
  }
}

function lineagePage() {
  return `${overview()}<section class="sheet active-strip">${activeContent(activeRuns)}</section>`;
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
  const groups = questions.length ? questions : Object.keys(studies).map(key=>({title:'未归类',studies:[key]}));
  const recent = groups.map(question => ({...question, studies: question.studies.filter(updateTime).sort(byUpdate).slice(0, 1)}))
    .filter(question => question.studies.length)
    .sort((a, b) => byUpdate(a.studies[0], b.studies[0])).slice(0, 5);
  return `<header class="section-head workspace-heading"><h1 class="page-title">最近更新</h1></header><section class="sheet experiment-section" id="recent"><p class="catalog-note">每个研究问题展示最近更新的一项实验，最多显示五项。</p>${catalog(recent, {groupByQuestion: false})}</section>`;
}

function roadmapPage() {
  const available = questions.map(question => ({...question, studies: question.studies.filter(fits)}));
  const assigned = new Set(questions.flatMap(question => question.studies));
  const missing = Object.keys(studies).filter(key => !assigned.has(key) && fits(key));
  const months = [...new Set(Object.values(studies).map(study => study.date.slice(0, 7)).filter(Boolean))].sort().reverse();
  const rows = [...available, {title:'未归类',studies:missing}].filter(q=>q.studies.length);
  return `<header class="section-head workspace-heading"><h1 class="page-title">研究路线</h1></header><section class="sheet experiment-section" id="roadmap">
      <form class="filters" aria-label="筛选实验">
        ${filterControl('date', '日期', months.map(month => [month, month]))}
        ${filterControl('lineage', '血缘', Object.entries(studies).map(([key, study]) => [key, study.name]))}
        ${filterControl('scope', '样本范围', [...new Set(Object.values(studies).flatMap(s=>s.scope))].map(x=>[x,x]))}
        ${filterControl('kind', '类型', [...new Set(Object.values(studies).map(s=>s.kind).filter(Boolean))].map(x=>[x,x]))}
        <button class="plain-button" type="reset">清除筛选</button>
      </form>
      ${rows.length?`<div class="question-nav"><select aria-label="跳转到研究问题" id="question-jump">
        <option value="">跳转到研究问题</option>
        ${rows.map((q,i)=>`<option value="${i}">${escape(q.title)} · ${q.studies.length} 项</option>`).join('')}
        </select><button class="plain-button" data-fold-all="yes">全部折叠</button><button class="plain-button" data-fold-all="no">全部展开</button></div>`:''}
      ${catalog(rows)}
    </section>`;
}

function expandQuestion(button,open) {
  if (open) collapsedQuestions.delete(button.dataset.groupKey);
  else collapsedQuestions.add(button.dataset.groupKey);
  button.setAttribute('aria-expanded',String(open));
}
view.addEventListener('click',e=>{
  const btn = e.target.closest('.question-toggle,[data-fold-all]');
  if (!btn) return;
  if (btn.dataset.foldAll) {
    for (const item of view.querySelectorAll('.question-toggle')) expandQuestion(item,btn.dataset.foldAll==='no');
  } else expandQuestion(btn,btn.getAttribute('aria-expanded')==='false');
});
view.addEventListener('change',e=>{
  if (e.target.id!=='question-jump'||!e.target.value) return;
  const btn = view.querySelectorAll('.question-toggle')[Number(e.target.value)];
  expandQuestion(btn,true);
  btn.scrollIntoView({block:'start'});
  btn.focus({preventScroll:true});
  e.target.value='';
});

function crumbs(question) {
  return `<nav class="crumbs" aria-label="页面路径"><a href="/roadmap">研究路线</a>${question ? `<span aria-hidden="true">/</span><a href="${questionLink(question.id)}">${escape(question.title)}</a>` : ''}</nav>`;
}

function summaryValue(card, value) {
  if(!Number.isFinite(value)) return '';
  if(card.raw) return String(value);
  if(card.unit==='B' && Math.abs(value)>=1e6) {
    const power=Math.min(5,Math.floor(Math.log10(Math.abs(value))/3));
    return (value/1000**power).toFixed(2)+' '+['B','kB','MB','GB','TB','PB'][power];
  }
  const scale=card.unit==='fraction'?100:1;
  const suffix=['fraction','percent'].includes(card.unit)?'%':card.unit==='pp'?' 个百分点':card.unit?' '+card.unit:'';
  return (value*scale).toFixed(card.precision)+suffix;
}

function displayMetric(value, label, format) {
  if (format && Number.isFinite(value)) return escape(summaryValue(format,value));
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))) {
    if (/[%％]/.test(label)) return Number(value).toFixed(2)+'%';
    if (/\(ms\)/i.test(label) && Math.abs(value)>=.01) return Number(value).toFixed(2);
  }
  return escape(value);
}

function metricSummary(study) {
  if ((study.metric_source || study.metric == null) && study.metric_label && Array.isArray(study.comparison)) {
    const entries = study.comparison.flatMap(run => {
      const point = run.points?.findLast(p => Number.isFinite(p[1]));
      if (!point) return [];
      const completed = ['COMPLETED', 'PASS'].includes(run.state);
      const origin = [study.groups?.[run.group] || run.group, run.seed != null && `种子 ${run.seed}`, run.budget != null && `预算 ${run.budget}`].filter(Boolean).map(escape).join(' · ');
      return [{completed, html: `<div class="sample-line"><strong>${displayMetric(point[1],study.metric_label)}</strong><span>${origin}</span><small>${statusBadge(run.state || 'UNCONFIRMED')} · 第 ${escape(point[0])} 步</small></div>`}];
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
  return `<small>${escape(study.metric_label || '登记指标')}</small><strong class="metric-number">${displayMetric(study.metric,study.metric_label,study.metric_format)}</strong>${context ? `<small>${context}</small>` : ''}`;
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
  return `<section class="sheet lineage" id="ancestry">
    <div class="ancestry-head"><h2>实验血缘</h2><span>${seen.size-1} 项上游</span>
      <div class="ancestry-tools"><button data-shift="-1" aria-label="向前查看更早实验">←</button>
      <button data-shift="1" aria-label="向后查看较近实验">→</button>
      <button data-shift="end">回到当前</button></div>
    </div>
    <div class="lineage-grid" tabindex="0" role="region" aria-label="上游至当前实验，可横向滚动">${rows.map(row => `<div class="lineage-step${row.length > 1 ? ' multi' : ''}">${row.map(item => {
    const {name, date} = currentStudy(item);
    const value = `<span>${escape(name)}</span><time datetime="${escape(date)}">${escape(date)}</time>`;
    return item === key ? `<div class="lineage-node current">${value}</div>` : `<a class="lineage-node" href="${studyLink(item)}">${value}</a>`;
  }).join('')}</div>`).join('')}</div></section>`;
}

function initAncestry(grid,key,offset) {
  grid.dataset.key = key;
  const tools = grid.previousElementSibling.querySelector('.ancestry-tools');
  const max = () => grid.scrollWidth - grid.clientWidth;
  let remaining = offset;
  function update() {
    remaining = max()-grid.scrollLeft;
    tools.querySelector('[data-shift="-1"]').disabled = grid.scrollLeft < 1;
    tools.querySelector('[data-shift="1"]').disabled = remaining < 1;
    tools.querySelector('[data-shift="end"]').disabled = remaining < 1;
  }
  function restore() {
    grid.scrollLeft = max()-remaining;
    update();
  }
  tools.onclick = e => {
    const step = e.target.closest('button')?.dataset.shift;
    if (!step) return;
    grid.scrollTo({left:step==='end'?max():grid.scrollLeft+Number(step)*grid.clientWidth*.85,
      behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  };
  grid.addEventListener('scroll',update);
  restore();
  ancestryObserver = new ResizeObserver(restore);
  ancestryObserver.observe(grid);
}
let ancestryObserver;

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
      const measured = end ? (study.metric_label ? displayMetric(end[1],study.metric_label) : score(end[1])) : '—';
      return `<tr${isControl ? ' class="control-group"' : ''}><td class="numeric">${seed}</td><td class="group">${groups[run.group].label}</td><td>${statusBadge(run.state || 'COMPLETED')}</td><td>${place(run.host || '服务器')}</td><td class="numeric">${measured}</td><td class="delta">${closing}</td><td class="delta">${aligned}</td><td class="numeric">${end ? int.format(end[0]) : '—'}</td><td>—</td></tr>`;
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

function resultSummary(study, primary, section='results') {
  if (primary?.evaluations.length) {
    const checkpoint = primary.checkpoint?.sha ? ` · ${escape(primary.checkpoint.name)}
      <code title="${escape(primary.checkpoint.sha)}">${escape(primary.checkpoint.sha.slice(0, 12))}</code>` : '';
    return `<section class="section" id="${section}"><div class="section-head"><h2>验证与测试</h2></div><div class="sheet result-summary"><div class="eval-grid">${primary.evaluations.map(row => `<div><h3>${row.split === 'test' ? '独立测试' : '验证'}</h3><span class="metric-number">${escape((row.metrics.metrics || row.metrics)[primary.metric] ?? '—')}</span><p>${escape(primary.metric)} · ${Number.isFinite(row.step) ? `第 ${int.format(row.step)} 步` : '评估步未记录'}</p></div>`).join('')}</div><div>${attachments(study)}<p><a href="${runLink(primary.id)}">${escape(primary.id)} ${arrow}</a> · ${escape(primary.host || '')}${checkpoint}</p></div></div></section>`;
  }
  if (study.commonSteps) {
    const comparisons = study.commonSteps.map(([budget, step, difference]) =>
      `<span>${budget} 点档（${int.format(step)} 步）<strong>${valueLabel(difference)}</strong> 个百分点</span>`);
    return `<section class="section sheet result-brief" id="${section}"><h2>实验结论</h2><p>${study.conclusion}</p>
      <p class="comparison-note">各预算在最后共同评估步的指标平均差值</p>
      <div class="comparison-values">${comparisons.join('')}</div>${attachments(study)}</section>`;
  }
  const evaluations = study.evaluations
    ? `<div class="eval-grid">${study.evaluations.map(([split, miou, accuracy]) => `<div><h3>${split}</h3><span class="metric-number">${miou}</span><p>mIoU · 像素准确率 ${accuracy}</p></div>`).join('')}</div>`
    : `<div>${metricSummary(study)}<p>${escape(study.delta)}</p></div>`;
  return `<section class="section" id="${section}"><div class="section-head"><h2>主要指标</h2></div><div class="sheet result-summary">${evaluations}<div><p>${escape(study.conclusion)}</p>${attachments(study)}</div></div></section>`;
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
  if (currentKey() && currentKey() !== liveStudy) return;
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
  if ((view.querySelector('#latest-study, .active-strip') && Boolean(previous?.running) !== Boolean(liveSnapshot.running))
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
    const request = fetchJSON('/api/experiments');
    // Direct links can fetch their run data while the catalogue is loading.
    const key = currentKey();
    if (!studies && key && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(key)) void loadDetail(key);
    const next = await request;
    const changed = JSON.stringify(next.studies) !== JSON.stringify(studies) ||
      JSON.stringify(next.questions) !== JSON.stringify(questions);
    studies = next.studies;
    liveStudy = next.live_study;
    questions = next.questions;
    aliases = next.aliases;
    catalogError = '';
    if (changed && area === 'research') {
      route(false);
      const section = pathParts()[2];
      if (section && currentKey()) document.getElementById(section)?.scrollIntoView();
    }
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
  if (studies && currentKey() === key && !document.getElementById('editor')?.open) {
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
  const jump = (section,label) => `<a href="${studyLink(key,section)}">${label} <svg class="kubai-action" width="1em" height="1em" aria-hidden="true"><use href="#kubai-arrow-down"/></svg></a>`;
  const registeredRuns = detail?.runs?.filter(run => run.id !== detail?.primary?.id) || [];
  const error = detailErrors.get(key);
  const notice = error ? `<p role="alert">运行数据暂时无法读取（${escape(error)}）。 <button class="button" data-action="retry-detail">重试</button></p>` : '';
  return `${crumbs(question)}<div class="heading"><div><h1>${escape(study.name)}</h1><div class="summary-meta"><time datetime="${escape(study.date)}">${escape(study.date)}</time>${running ? '<span data-live-state></span>' : statusBadge(study.status)}${place(study.place)}<span>${escape(study.kind)}</span>${samples(study.samples)}</div></div>${study.editable ? '<button type="button" class="button" data-action="edit">编辑</button>' : ''}</div>
  <nav class="jumpbar" aria-label="实验详情章节">
    ${jump(running?'summary':'results',detail?.primary?.evaluations.length?'验证与测试':study.commonSteps?'实验结论':'主要指标')}
    ${study.parents.length ? jump('ancestry','实验血缘') : ''}
    ${running ? jump('results','运行结果与附件') : registeredRuns.length ? jump('records','运行明细') : ''}
    ${running ? jump('progress','各组轮末进度') : ''}
    ${!running && runs ? jump('runs','逐种子结果') : ''}
    ${charts || running ? jump('curves','曲线') : ''}
    ${running && runs ? jump('runs','逐种子结果') : ''}
    ${running ? `<a href="${runLink(key)}">组合运行监控 ${arrow}</a>` : ''}
    ${study.primary_run && (!running || study.primary_run !== key) ? `<a href="${runLink(study.primary_run)}">单次运行监控 ${arrow}</a>` : ''}
  </nav>
  ${notice}
  <div class="detail-top">${resultSummary(study, detail?.primary, running?'summary':'results')}
    <section class="sheet purpose"><h2>实验目的</h2><p>${escape(study.purpose)}</p>${study.requirement ? `<p class="muted">${escape(study.requirement)}</p>` : ''}${study.description ? `<p>${escape(study.description)}</p>` : ''}${study.request ? `<details><summary>原始提示词</summary><p>${escape(study.request)}</p></details>` : ''}</section></div>
  ${changeBlock(study)}
  ${lineage(key)}
  ${registeredRuns.length || running ? `<div id="${running?'results':'records'}">${registeredRuns.length ? campaignView.results(registeredRuns,true,running?'运行结果与附件':'各次运行的登记结果') : '<div class="section-head"><h2>运行结果与附件</h2></div>'}${running?attachments(study):''}</div>`:''}
  ${running?'<div id="full-ib-live"></div>':''}
  ${runs ? runTable(study, runs) : ''}${running?'':charts}
  ${study.editable ? editPanel(key, study) : ''}`;
}

function route(scroll = true, requestDetail = true) {
  ancestryObserver?.disconnect();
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
    const oldGrid = view.querySelector('.lineage-grid');
    const offset = oldGrid?.dataset.key === key ? oldGrid.scrollWidth-oldGrid.clientWidth-oldGrid.scrollLeft : 0;
    view.innerHTML = experiment(key);
    const grid = view.querySelector('.lineage-grid');
    if (grid) initAncestry(grid,key,offset);
    if (requestDetail) void loadDetail(key);
  } else if (page === 'experiments' || page === 'questions') {
    view.innerHTML = `<h1>记录不存在</h1><p>${escape(routeKey)}</p><a href="/roadmap">查看研究路线</a>`;
  } else if (page === 'recent') {
    view.innerHTML = recentPage();
  } else if (page === 'roadmap') {
    view.innerHTML = roadmapPage();
  } else {
    view.innerHTML = lineagePage();
    void refreshActiveRuns();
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

let archiveSearch = '';
let archiveSizeObserver;
function archiveDirectory(index, dates, catalog) {
  const nav = index.querySelector('nav');
  const entries = [...nav.querySelectorAll('.archive-study')];
  const current = nav.querySelector('[aria-current]');
  const groups = new Map();
  for (const item of entries) {
    const id = item.querySelector('small').textContent;
    const date = dates[id] || catalog[id]?.date || '日期未登记';
    if (!groups.has(date)) groups.set(date,[]);
    groups.get(date).push(item);
    item.dataset.query = [id,item.querySelector('strong').textContent,catalog[id]?.name,date].join(' ').toLowerCase();
  }
  const tools = document.createElement('div');
  tools.className = 'directory-tools';
  tools.innerHTML = '<input type="search" placeholder="名称、ID 或日期" aria-label="搜索实验档案"><button class="plain-button">定位当前</button>';
  nav.before(tools);
  const input = tools.querySelector('input');
  input.value = archiveSearch;
  const locate = tools.querySelector('button');
  locate.disabled = !current;
  const counter = index.querySelector('.workspace-index-head span');
  const ordered = [...groups].sort(([a],[b])=>a==='日期未登记'?1:b==='日期未登记'?-1:b.localeCompare(a));
  function render() {
    archiveSearch = input.value;
    const query = input.value.trim().toLowerCase();
    let count = 0;
    nav.replaceChildren();
    for (const [date,items] of ordered) {
      const matches = items.filter(item=>item.dataset.query.includes(query));
      if (!matches.length) continue;
      const heading = document.createElement('h3');
      heading.textContent = date+' · '+matches.length+' 项';
      nav.append(heading,...matches);
      count += matches.length;
    }
    counter.textContent = (query?count+' / ':'')+entries.length+' 项';
    if (!count) nav.textContent = '没有匹配的实验';
    nav.scrollTop = 0;
  }
  function reveal() {
    if (!current?.isConnected) return;
    nav.scrollTop += current.getBoundingClientRect().top-nav.getBoundingClientRect().top-36;
  }
  input.oninput = render;
  input.onkeydown = e=>{if(e.key==='Enter') nav.querySelector('a')?.click();};
  locate.onclick = ()=>{input.value=''; render(); reveal();};
  render();
  reveal();
  archiveSizeObserver = new ResizeObserver(reveal);
  archiveSizeObserver.observe(nav);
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
      const index = view.querySelector('.archive-index');
      if (index) archiveDirectory(index,data.dates || {},data.names || studies || {});
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      view.innerHTML = `<h1>实验档案</h1><p role="alert">${escape(error.message)}</p><a href="/history">查看实验档案列表</a>`;
    }
  }
}

function navigateRoute() {
  archiveSizeObserver?.disconnect();
  ancestryObserver?.disconnect();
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
  if (view.querySelector('#overview')) saveLineage(lineageState);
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
setInterval(refreshActiveRuns, 4000);
setInterval(refreshCatalog, 12000);
