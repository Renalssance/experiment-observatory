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
  PASS: '检查通过', STOPPED: '已停止', TIME_LIMIT: '达到时间上限', PARTIAL: '部分完成',
  INTERRUPTED: '已中断', CANCELLED: '已取消', CANCELED: '已取消', PENDING: '等待中', QUEUED: '排队中'};

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const studyLink = (key, section) => `/experiments/${encodeURIComponent(key)}${section ? '/' + section : ''}`;
const questionLink = key => `/questions/${encodeURIComponent(key)}`;
const runLink = key => `/runs/${encodeURIComponent(key)}`;
// Use only the local line symbols produced by build-icons.mjs.
function kubaiIcon(name, extra='') {
  return `<svg class="kubai-icon${extra?' '+extra:''}" aria-hidden="true"><use href="#kubai-${name}"/></svg>`;
}
const arrow = kubaiIcon('arrow-right','arrow');
const statusBadge = (name, label = states[name] || name || '状态待确认') => `<span class="status" data-state="${escape(name)}">${escape(label)}</span>`;
let selectedControl = 'no_ib';
let overviewObserver;

function currentStudy(key) {
  return studies[key];
}

function newLink(label, href) {
  return `<a href="${escape(href)}" target="_blank" rel="noopener">${label} ${kubaiIcon('arrow-up-right')}</a>`;
}

function reportURL(study) {
  return `/history/${encodeURIComponent(study.id)}${study.report ? '?' + new URLSearchParams({doc: study.report}) : ''}`;
}

function place(text) {
  if (!text) return '—';
  return `<span class="place">${kubaiIcon(text==='本机'?'monitor':'server')}${escape(text)}</span>`;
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
  const choices = new Map(), folds = new Map(), context = new Set();
  let core = new Set(ids), error = '';
  if (state.mode === 'question' || state.members) {
    // Walk actual parent edges only. Keep shared and cross-question ancestors visible.
    const members = new Set(state.members);
    core = new Set(ids.filter(id => members.has(id)));
    const queue = [...core];
    for (const id of queue) for (const parent of up.get(id)) {
      if (core.has(parent) || context.has(parent)) continue;
      context.add(parent);
      queue.push(parent);
    }
    if (!core.size) error = '此研究问题下暂无实验';
    if (state.mode==='question') return {core,context,visible:new Set(queue),choices,folds,error,up,bridges:new Map()};
    // Keep genuine upstream edges, but never expand into another question's descendants.
    for (const id of ids) if (!core.has(id) && !context.has(id)) up.delete(id);
    context.clear();
  }
  const down = new Map([...up.keys()].map(id => [id, []]));
  for (const [id, parents] of up) for (const p of parents) down.get(p).push(id);
  if (state.mode === 'time') {
    core = new Set([...core].filter(id => {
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
  const url = state.mode==='question' ? questionGraph(state.question) : '/lineage';
  demoSite[push ? 'pushState' : 'replaceState']({...history.state,lineage:state}, '', url);
  if (!state.branch && state.mode!=='path') graphMemory.set(url,state);
  const {branch,camera,beforeTime,...preferences} = state.mode==='path' && state.beforePath ? state.beforePath : state;
  try { localStorage.setItem(lineageStorage,JSON.stringify(preferences)); } catch {}
}
function lineageCandidates(state) {
  if (!state.question) return Object.values(studies);
  const group=researchGroups().find(q=>q.id===state.question);
  return (group?.studies || []).map(id=>studies[id]).filter(Boolean);
}
function defaultTimeWindow(now = Date.now()/1000,records = Object.values(studies)) {
  const dates = records.map(s=>s.date).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d))).sort();
  const to = dateISO(now);
  for (const days of [7,30]) {
    const from = dateISO(now-(days-1)*86400);
    if (dates.some(d=>d>=from && d<=to)) {
      return {days,from,to,rangeNote:days===7?'':'近 7 天没有实验，已显示近 30 天。'};
    }
  }
  if (!dates.length) return {days:0,from:'',to:'',rangeNote:'当前范围内没有登记日期。'};
  const latest = dates.at(-1);
  return {days:0,to:latest,from:dateISO(Date.parse(latest)/1000-6*86400),
          rangeNote:'近 30 天没有实验，已显示最近实验日期及此前 6 天。'};
}
const graphMemory = new Map();
function readLineage() {
  const requested = typeof location === 'object' && new URLSearchParams(location.search).get('question');
  let state = history.state?.lineage;
  const focus = typeof location==='object' && new URLSearchParams(location.search).get('focus');
  if (!state && focus && Object.hasOwn(studies,focus)) return pathChanges({mode:'all'},{end:focus});
  if (!state && requested) state = graphMemory.get(questionGraph(requested)) || {mode:'question',question:requested};
  if (!state) {
    try { state = JSON.parse(localStorage.getItem(lineageStorage)); } catch {}
  }
  state = {...{mode:'all'},...state};
  if (!history.state?.lineage && !requested) {
    state = graphMemory.get(state.mode==='question' ? questionGraph(state.question) : '/lineage') || state;
  }
  if (state.mode === 'time' && state.days) {
    const now = Date.now()/1000;
    state.to = dateISO(now);
    state.from = dateISO(now - (state.days - 1)*86400);
  }
  return state;
}
function lineageTools(s,g) {
  const label = id => escape(studies[id]?.name || '选择实验');
  if (g.branch) return `<div class="lg-bar"><button data-lg="back">${kubaiIcon('arrow-left')} 返回${s.mode === 'time'?'时间筛选':'路径追溯'}</button>
    <button data-lg="back" class="lg-crumb">${s.mode === 'time'?s.from+' 至 '+s.to:label(s.end)}</button>
    <span> / </span><strong>${label(g.branch.near)}</strong></div>`;
  const tab = (id,text,on) => `<button data-lg="${id}" aria-pressed="${on}">${text}</button>`;
  const groups = researchGroups();
  const active = groups.find(q=>q.id===s.question);
  const scope = active ? `<span class="lg-scope" title="${escape(questionTitle(active))}">${escape(active.id===unassignedKey?'未归类':active.id)}</span>` : '';
  const exit = (mode,text)=>`<button data-lg="${mode}" class="lg-exit" title="返回原视图（Esc）">${kubaiIcon('arrow-left')}${text}</button>${scope}`;
  const trace = `<button data-lg="path" title="指定起点和终点，追溯实验路径">${kubaiIcon('route')}路径追溯</button>`;
  const time = `<button data-lg="time">${kubaiIcon('calendar')}按时间</button>`;
  if (s.mode === 'path') {
    const picker = (key,text,empty) => {
      const item = studies[s[key]];
      const name = item ? escape(dashboardName(item)) : empty;
      return `<button class="lg-pick" data-lg="${key}" title="${text} · ${item ? label(s[key]) : empty}" aria-haspopup="dialog"><span>${text}</span><strong>${name}</strong>
        ${kubaiIcon('chevron-down')}</button>`;
    };
    return `<div class="lg-bar lg-trace" role="group" aria-label="路径追溯">
      ${exit('path','退出追溯')}
      <div class="lg-endpoints">
        ${picker('start','起点','自动追溯')}
        <button data-lg="swap" title="交换起点和终点" aria-label="交换起点和终点" ${s.start&&s.end?'':'disabled'}>${kubaiIcon('arrow-left-right')}</button>
        ${picker('end','终点','选择实验')}
      </div>
      ${s.end && !g.error?'<button data-lg="locate">定位目标</button>':''}
    </div>`;
  }
  if (s.mode === 'time') {
    const days = [1,3,7,30].map(n=>tab('days-'+n,n===1?'今天':'近 '+n+' 天',s.days===n)).join('');
    return `<div class="lg-bar lg-dates" role="group" aria-label="按时间筛选">
      ${exit('time','退出时间筛选')}
      <div class="lg-time">${days}</div>
      <div class="lg-time"><span class="icon-field"><input type="date" aria-label="开始日期" data-lg-date="from" value="${escape(s.from)}">${kubaiIcon('calendar','native-indicator')}</span> 至
      <span class="icon-field"><input type="date" aria-label="结束日期" data-lg-date="to" value="${escape(s.to)}">${kubaiIcon('calendar','native-indicator')}</span></div>
      ${s.rangeNote?`<span role="status">${escape(s.rangeNote)}</span>`:''}</div>`;
  }
  const picker = `<label class="lg-question icon-field"><select aria-label="按研究问题筛选" data-lg-question>
    <option value="">全部血缘</option>${groups.map(q=>`<option value="${escape(q.id)}"${q===active?' selected':''}>${escape(questionTitle(q))} · ${q.studies.length} 项</option>`).join('')}
    </select>${kubaiIcon('chevron-down')}</label>`;
  const research = active && active.id!==unassignedKey ? `<a href="${questionLink(active.id)}">查看研究问题 ${arrow}</a>` : '';
  return `<div class="lg-bar">${picker}
    ${time}${trace}
    ${s.mode!=='all' ? '<button data-lg="all">清除筛选</button>':''}
    ${research}
    </div>`;
}

function lineagePage() {
  const s = lineageState = readLineage();
  // Keep the current graph under the picker until a destination is chosen.
  const base = s.mode==='path' && !s.end && s.beforePath ? {...s.beforePath,branch:s.branch} : s;
  const group = base.question && researchGroups().find(q=>q.id===base.question);
  const g = projection = projectLineage(studies,group ? {...base,members:group.studies} : base);
  if (base.question && !group) g.error = '研究问题不存在或已移除';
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
    const title = dashboardName({...currentStudy(key),id:key});
    const tooltip = title===key || String(name).startsWith(key+' · ') ? name : key+' · '+name;
    const muted = g.context.has(key);
    const badge = path && key===s.end ? '终点' : path && key===[...g.core][0] ? '起点'
      : muted && group ? '· '+(questions.filter(q=>q.studies.includes(key)).map(q=>escape(q.id)).join(' / ') || '未归类') : '';
    const choice = path && !muted && g.choices.get(key);
    const foldButton = dir => {
      const id = key+':'+dir, f = g.folds.get(id);
      if (!f || g.branch) return '';
      return `<button class="lg-fold ${dir}" data-fold="${escape(id)}" aria-label="查看${dir==='up'?'上':'下'}游 ${f.hidden.size} 项实验">${kubaiIcon('more-horizontal')} ${f.hidden.size}</button>`;
    };
    return `<div class="lg-item ${muted?'lg-muted':'lg-core'}">
      <a class="overview-node" data-study-hover="${escape(key)}" data-rank="${i}" title="${escape(tooltip)}" href="${studyLink(key)}"><strong>${escape(title)}</strong><time datetime="${escape(date)}">${escape(date)} ${badge}</time></a>
      <button class="lg-more" aria-label="${escape(name)}的操作" data-menu="${escape(key)}">⋮</button>
      ${choice?`<button class="lg-choice" data-via="${escape(key)}">${choice.candidates.length} 个上游 ${kubaiIcon('chevron-down')}</button>`:''}
      ${foldButton('up')}${foldButton('down')}</div>`;
  }

  const pathLabel = path ? (Object.keys(s.via||{}).length?'指定路径':'推荐路径')+' · ' : '';
  const stats = `<span class="canvas-count">${pathLabel}显示 ${g.visible.size} / ${Object.keys(studies).length} 项${g.context.size?'（含 '+g.context.size+' 项关联）':''}</span>`;
  const emptyAction = s.mode==='path' ? '<button data-lg="clear-path">重新选择路径</button>'
    : s.mode==='time' && s.question ? '<button data-lg="clear-time">清除时间筛选</button>' : '<button data-lg="all">清除筛选</button>';
  return `<section id="overview" aria-labelledby="overview-title">
    <div class="section-head workspace-heading overview-heading"><h1 class="page-title" id="overview-title">实验血缘</h1>${lineageTools(s,g)}</div>
    <div class="sheet overview">${g.error?`<div class="lg-empty">${g.error}${emptyAction}</div>`:`<div class="overview-viewport" tabindex="0" aria-label="实验血缘画布" aria-describedby="canvas-hint">
    <div class="overview-graph ${g.context.size&&!g.branch?'lg-filtered':''} ${g.bridges.size?'lg-bridged':''} ${path?'lg-path':''}">
      <svg class="overview-edges" width="100%" height="100%" aria-hidden="true"><defs>
        <marker id="edge-arrow" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="10" refX="7" refY="5" orient="auto"><path d="M2 1.5 7 5 2 8.5" fill="none" stroke="context-stroke" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></marker>
      </defs>${edges.map(([parent, child]) => `<path class="overview-edge ${edgeStyle(parent,child)}" data-parent="${escape(parent)}" data-child="${escape(child)}" marker-end="url(#edge-arrow)"/>`).join('')}</svg>
      ${layers.map((layer,i)=>`<div class="overview-layer">${layer.map(key=>node(key,i)).join('')}</div>`).join('')}
    </div></div>
    <footer class="canvas-hint">
      <button class="canvas-map" type="button" aria-label="血缘缩略图，拖动蓝框平移，点击定位，方向键平移" title="拖动蓝框平移 · 点击定位 · 方向键平移"></button>
      <span id="canvas-hint">拖动空白处平移 · Ctrl + 滚轮缩放${g.context.size?' · 浅色为关联实验':''}${!g.branch && g.folds.size?' · 点击省略号查看分支':''}${g.bridges.size?' · 虚线经过折叠实验':''}</span>
      <div class="map-navigator" role="group" aria-label="画布缩放">
        <button type="button" data-canvas="out" aria-label="缩小画布" title="缩小画布">${kubaiIcon('minus')}</button>
        <label class="map-percent" title="输入 12% 至 250%，回车确认，Esc 取消"><input type="text" inputmode="numeric" autocomplete="off" aria-label="画布缩放百分比">%</label>
        <button type="button" data-canvas="in" aria-label="放大画布" title="放大画布">${kubaiIcon('plus')}</button>
        <button type="button" data-canvas="read" class="canvas-fit">可读大小</button>
        <button type="button" data-canvas="fit" class="canvas-fit">适应全图</button>
      </div>
      ${stats}
    </footer>`}</div></section>`;
}

function pathChanges(s, selection = {}) {
  const camera = selection.end || (s.mode==='path' && s.end) ? null : s.camera;
  if (s.mode==='path') return {...selection,via:{},camera};
  // Preserve the actual pre-trace view, including its unsaved pan/zoom.
  const {mode,question,days,from,to,rangeNote,beforeTime} = s;
  const beforePath = {mode,question,days,from,to,rangeNote,beforeTime,camera:s.camera};
  return {mode:'path',question,beforePath,start:'',end:'',via:{},camera,...selection};
}
function exitTime() {
  const s=lineageState;
  changeLineage({mode:s.question?'question':'all',days:0,from:'',to:'',camera:s.beforeTime,beforeTime:null});
  view.querySelector('[data-lg="time"]')?.focus({preventScroll:true});
}
function exitPath() {
  const s = lineageState;
  const previous = s.beforePath || {mode:s.question?'question':'all'};
  changeLineage({...previous,beforePath:null,start:'',end:'',via:{}});
  view.querySelector('[data-lg="path"]')?.focus({preventScroll:true});
}
function changeLineage(changes) {
  if (changes.branch) saveLineage(lineageState);
  const next = {...lineageState,branch:null,camera:null,rangeNote:'',...changes};
  if (lineageState.branch && !changes.branch) {
    // Switching to a new filter from a branch leaves its return entry intact.
    saveLineage(next,true);
  } else saveLineage(next,Boolean(changes.branch));
  route(false);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Keep edges and nodes in the same coordinate system throughout the transition.
  view.querySelector('.overview-graph')?.animate([{opacity:.35},{opacity:1}],{duration:160,easing:'ease-out'});
}
function positionLineagePopup(box,anchor,tip=false) {
  const canvas = anchor.closest('.overview-viewport')?.getBoundingClientRect();
  const left = Math.max(0,canvas?.left ?? 0)+8, top = Math.max(0,canvas?.top ?? 0)+8;
  const right = Math.min(innerWidth,canvas?.right ?? innerWidth)-8;
  const bottom = Math.min(innerHeight,canvas?.bottom ?? innerHeight)-8;
  box.style.maxWidth = Math.max(0,right-left)+'px';
  box.style.maxHeight = 'min(410px,65vh,'+Math.max(0,bottom-top)+'px)';
  const r = anchor.getBoundingClientRect(), gap = tip ? 0 : 6;
  const y = r.bottom+gap+box.offsetHeight<=bottom ? r.bottom+gap : r.top-gap-box.offsetHeight;
  box.style.left = Math.max(left,Math.min(r.left,right-box.offsetWidth))+'px';
  box.style.top = Math.max(top,Math.min(y,bottom-box.offsetHeight))+'px';
}
function lineagePopup(anchor,html,tip=false) {
  view.querySelector('.lg-popup')?.remove();
  const box = document.createElement('div');
  box.className = 'lg-popup' + (tip?' lg-tip':'');
  box.popover = tip?'manual':'auto';
  box.innerHTML = html;
  view.querySelector('#overview').append(box);
  box.showPopover();
  positionLineagePopup(box,anchor,tip);
  if (tip) {
    box.foldAnchor = anchor;
  } else {
    box.addEventListener('keydown',e=>{
      if (e.key!=='Escape' || e.isComposing) return;
      e.preventDefault();
      box.hidePopover();
      anchor.focus({preventScroll:true});
    });
    box.addEventListener('toggle',()=>{if (!box.matches(':popover-open')) box.remove();});
    box.querySelector('input,button')?.focus({preventScroll:true});
  }
  return box;
}
function pickLineage(anchor,key) {
  const sorted = lineageCandidates(lineageState).sort((a,b)=>b.date.localeCompare(a.date)||a.name.localeCompare(b.name));
  const box = lineagePopup(anchor,`<span class="icon-field">${kubaiIcon('search')}<input type="search" placeholder="搜索实验名称或 ID" aria-label="搜索实验名称或 ID">${kubaiIcon('x','native-indicator')}</span><div></div>`);
  const input = box.querySelector('input'), list = box.querySelector('div');
  box.setAttribute('role','dialog');
  box.setAttribute('aria-label',key==='start'?'选择起点':'选择终点');
  function update() {
    const q = input.value.trim().toLowerCase();
    const items = sorted.filter(item=>(item.name+' '+item.id).toLowerCase().includes(q));
    list.innerHTML = (key==='start'&&!q?'<button data-start="">自动追溯</button>':'') +
      (items.map(item=>`<button data-${key}="${escape(item.id)}">${escape(dashboardName(item))}<small>${escape(item.date)} · ${escape(item.id)}</small></button>`).join('') || '<p>未找到匹配实验</p>');
  }
  input.oninput = update;
  input.onkeydown = e=>{if(e.key==='Enter') list.querySelector('button')?.click();};
  update();
  positionLineagePopup(box,anchor);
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
    <button type="button" data-open-fold="${escape(btn.dataset.fold)}">点击查看此分支 ${arrow}</button>`,true);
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
    e.preventDefault();
    if (box.contains(e.target)) box.foldAnchor.focus({preventScroll:true});
    box.remove();
  } else if (e.key==='Tab' && !e.shiftKey && e.target===box.foldAnchor) {
    e.preventDefault();
    box.querySelector('a').focus();
  }
});
view.addEventListener('change',e=>{
  if (e.target.hasAttribute('data-lg-question')) {
    const question = e.target.value;
    return changeLineage({mode:question?'question':'all',question});
  }
  const key = e.target.dataset.lgDate;
  if (key) changeLineage({days:0,[key]:e.target.value});
});
document.addEventListener('keydown',e=>{
  if (e.key!=='Escape' || e.defaultPrevented || e.isComposing || !view.querySelector('#overview') ||
      view.querySelector('.lg-popup:popover-open')) return;
  if (projection.branch) history.back();
  else if (lineageState.mode==='path') exitPath();
  else if (lineageState.mode==='time') exitTime();
});
view.addEventListener('click',e=>{
  const btn = e.target.closest('#overview button');
  if (!btn) return;
  const d = btn.dataset, action = d.lg, s = lineageState;
  if (d.fold || d.openFold) return changeLineage({branch:d.fold || d.openFold});
  if (d.menu) {
    const id = escape(d.menu);
    return lineagePopup(btn,`<button data-focus-path="${id}">追溯此实验的路径</button><button data-start="${id}">设为起点</button><button data-end="${id}">设为终点</button>`);
  }
  if (d.via) {
    const c = projection.choices.get(d.via);
    return lineagePopup(btn,'<strong>切换路径 · 选择直接上游</strong>'+c.candidates.map(p=>`<button data-parent-of="${escape(d.via)}" data-source="${escape(p)}">${p===c.selected?kubaiIcon('check')+' ':''}${escape(studies[p].name)}</button>`).join(''));
  }
  if (d.parentOf) return changeLineage({via:{...s.via,[d.parentOf]:d.source}});
  if (d.focusPath) return changeLineage(pathChanges(s,{start:'',end:d.focusPath}));
  if ('start' in d || d.end) {
    const key = 'start' in d?'start':'end';
    changeLineage(pathChanges(s,{[key]:d[key]}));
    if (!lineageState.end) pickLineage(view.querySelector('[data-lg="end"]'),'end');
    return;
  }
  if (action==='back') return history.back();
  if (action==='all') return changeLineage({mode:'all',question:'',start:'',end:'',via:{},days:0,from:'',to:''});
  if (action==='clear-time') return exitTime();
  if (action==='time') {
    if (s.mode==='time') return exitTime();
    changeLineage({mode:'time',beforeTime:s.camera,...defaultTimeWindow(Date.now()/1000,lineageCandidates(s))});
    view.querySelector('[data-lg="time"]')?.focus({preventScroll:true});
    return;
  }
  if (action?.startsWith('days-')) return changeLineage({mode:'time',days:Number(action.slice(5))});
  if (action==='swap') return changeLineage({start:s.end,end:s.start,via:{}});
  if (action==='clear-path') {
    changeLineage({start:'',end:'',via:{},camera:s.beforePath?.camera});
    return pickLineage(view.querySelector('[data-lg="end"]'),'end');
  }
  if (action==='path') {
    if (s.mode==='path') return exitPath();
    changeLineage(pathChanges(s));
    view.querySelector('[data-lg="end"]').focus({preventScroll:true});
    return;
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
  const tools = viewport.parentElement.querySelector('.map-navigator');
  const map = viewport.parentElement.querySelector('.canvas-map');
  const input = tools.querySelector('.map-percent input');
  let scale = 1;
  let x = 0;
  let y = 0;
  let fitted = true;
  let drag, pending;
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
  const clamp = (value, size, space) => size <= space ? (space-size)/2 : Math.max(space-size,Math.min(0,value));
  map.addEventListener('pointermove', event=>{
    if (mapDrag?.id !== event.pointerId) return;
    if (!suppressClick && Math.hypot(event.clientX-mapDrag.startX,event.clientY-mapDrag.startY)<3) return;
    suppressClick = true;
    map.classList.add('is-panning');
    const point = mapPoint(event);
    scale = mapDrag.scale;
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
    if (graph.isConnected && demoSite.current().pathname==='/lineage') saveLineage(lineageState);
  }
  function locate() {
    const target = [...graph.querySelectorAll('.overview-node')].find(n=>n.dataset.studyHover===lineageState.end);
    if (!target) return;
    if (scale<.82) return focusRecent();
    const rect = target.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    pan(x + bounds.left + viewport.clientWidth*.72 - rect.left - rect.width/2,
        y + bounds.top + viewport.clientHeight/2 - rect.top - rect.height/2);
  }
  graph.closest('#overview').querySelector('[data-lg="locate"]')?.addEventListener('click',locate);

  function draw() {
    graph.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    if (document.activeElement!==input) input.value = displayedScale();
    lineageState.camera = {x,y,scale,fitted};
    frame.setAttribute('x',-x/scale);
    frame.setAttribute('y',-y/scale);
    frame.setAttribute('width',viewport.clientWidth/scale);
    frame.setAttribute('height',viewport.clientHeight/scale);
    map.hidden = graph.offsetWidth<=viewport.clientWidth && graph.offsetHeight<=viewport.clientHeight;
    clearTimeout(pending);
    pending = setTimeout(remember,150);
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
    const overview = !projection.branch && ['all','path'].includes(lineageState.mode);
    if (!camera && !overview && scale < .82) {
      scale = .9;
      const left = projection.branch?.dir==='down';
      pan(left ? 0 : viewport.clientWidth-graph.offsetWidth*scale, (viewport.clientHeight-graph.offsetHeight*scale)/2);
    }
  }
  remember();
  let width = viewport.clientWidth, height = viewport.clientHeight;
  overviewObserver = new ResizeObserver(() => {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (fitted) fit();
    else if (w !== width || h !== height) {
      // Preserve the graph point at the viewport centre while resizing at a manual zoom.
      pan(clamp(x + (w-width)/2, graph.offsetWidth*scale, w),
          clamp(y + (h-height)/2, graph.offsetHeight*scale, h));
    }
    width = w;
    height = h;
  });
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

const updatedClock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'});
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

function navigationSection(page) {
  return ['experiments','questions','history'].includes(page) ? 'roadmap' : page;
}

function studyQuestion(id, catalog=questions) {
  const related=catalog.filter(q=>q.studies.includes(id));
  return related.find(q=>q.id===window.history?.state?.question) || (related.length===1 ? related[0] : null);
}

function crumbs(question, page = 'questions') {
  const source=page==='experiments' && window.history?.state?.experimentFrom;
  const start=source==='lineage' ? '<a href="/lineage">实验血缘</a>' :
    source==='home' ? '<a href="/">实验总览</a>' : '<a href="/roadmap">研究路线</a>';
  return `<nav class="crumbs" aria-label="页面路径">${start}${question ? `<span aria-hidden="true">/</span><a href="${questionLink(question.id)}">${escape(question.title)}</a>` : ''}</nav>`;
}

const metricNames = {accuracy:'准确率',loss:'损失',miou:'mIoU',ndcg10:'nDCG@10'};
function metricName(name) {
  return String(name).replace(/\b(accuracy|loss|miou|ndcg10)\b/g, key=>metricNames[key]);
}

function summaryTitle(card, detail) {
  const field = metricName(card.field || detail.primary_metric || '主指标');
  const phase = detail.config?.mode==='evaluation' ? '评估' : detail.train?.length ? '训练' : '采样';
  const title = card.title.replaceAll('{metric}',()=>field).replaceAll('{phase}',phase);
  const split = {validation:'验证',test:'测试',train:'训练'}[card.source];
  return card.title==='{metric}' && split && !title.startsWith(split) ? split+' · '+title : title;
}

function progressPercent(step,total) {
  if (!Number.isFinite(step) || !Number.isFinite(total) || total<=0) return null;
  return step>=total ? 100 : Math.max(0,Math.min(99.9,Math.round(step/total*1000)/10));
}

function summaryValue(card, value) {
  if(!Number.isFinite(value)) return '';
  if(card.raw) {
    const digits = card.precision ?? 3;
    if (digits===3 && value!==0 && Math.abs(value)<.001) return String(Number(value.toPrecision(3)));
    return value.toFixed(digits);
  }
  if(card.unit==='B' && Math.abs(value)>=1e6) {
    const power=Math.min(5,Math.floor(Math.log10(Math.abs(value))/3));
    return (value/1000**power).toFixed(2)+' '+['B','kB','MB','GB','TB','PB'][power];
  }
  const scale=card.unit==='fraction'?100:1;
  const suffix=['fraction','percent'].includes(card.unit)?'%':card.unit==='pp'?' 个百分点':card.unit?' '+card.unit:'';
  return (value*scale).toFixed(card.precision ?? (card.unit ? 2 : 3))+suffix;
}

function deltaText(card, delta) {
  const pp = ['fraction','percent'].includes(card.unit);
  const text = summaryValue(card,Math.abs(delta));
  const sign = parseFloat(text)===0 ? '' : delta<0 ? '−' : '+';
  return sign + (pp ? text.replace(/%$/,' pp') : text);
}

function displayMetric(value, label, format) {
  if (format && Number.isFinite(value)) return escape(summaryValue(format,value));
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))) {
    if (/[%％]/.test(label)) return Number(value).toFixed(2)+'%';
    if (/\(ms\)/i.test(label) && Math.abs(value)>=.01) return Number(value).toFixed(2);
    if (typeof value==='number' && !Number.isInteger(value)) {
      return summaryValue({raw:true},value);
    }
  }
  return escape(value);
}

function metricSummary(study) {
  if ((study.metric_source || study.metric == null) && study.metric_label && Array.isArray(study.comparison)) {
    const entries = study.comparison.flatMap(run => {
      const point = run.points?.findLast(p => Number.isFinite(p[1]));
      if (!point) return [];
      const completed = ['COMPLETED', 'PASS'].includes(run.state);
      const origin = [study.groups?.[run.group] || run.group, study.runs?.some(r=>r.id===run.group) && study.groups?.[run.group] && run.group, run.seed != null && `种子 ${run.seed}`, run.budget != null && `预算 ${run.budget}`].filter(Boolean).map(escape).join(' · ');
      return [{completed, html: `<div class="sample-line"><strong>${displayMetric(point[1],study.metric_label)}</strong><span>${origin}</span><small>${statusBadge(run.state || 'UNCONFIRMED')} · 第 ${escape(point[0])} 步</small></div>`}];
    });
    if (entries.length) {
      const samples = (completed, title) => {
        const rows = entries.filter(entry => entry.completed === completed);
        return rows.length ? `<div class="sample-group"><small>${title}</small>${rows.map(entry => entry.html).join('')}</div>` : '';
      };
      return `<div class="run-samples"><b>${escape(metricName(study.metric_label))}</b>${samples(true, '已完成运行的末次采样')}${samples(false, '未完成运行的最近采样')}</div>`;
    }
  }
  if (study.metric === undefined || study.metric === '') return '';
  const source = study.metric_source;
  const split = {validation:'验证',val:'验证',test:'测试'}[source?.split];
  const context = source ? [split && !study.metric_label?.startsWith(split) && split, escape(source.run || source.group), source.state && statusBadge(source.state),
    Number.isFinite(source.step) ? `第 ${source.step} 步` : ''].filter(Boolean).join(' · ') : '';
  return `<small>${escape(metricName(study.metric_label || '登记指标'))}</small><strong class="metric-number">${displayMetric(study.metric,study.metric_label,study.metric_format)}</strong>${context ? `<small>${context}</small>` : ''}`;
}

function lineage(key) {
  return `<div id="ancestry"><a href="/lineage?focus=${encodeURIComponent(key)}">查看实验血缘 ${arrow}</a></div>`;
}

function registeredResults(detail) {
  const ids = new Map(), rows = [];
  for (const run of [...(detail?.runs || []), detail?.primary]) {
    if (!run) continue;
    if (run.id && ids.has(run.id)) {
      Object.assign(ids.get(run.id),run);
      continue;
    }
    const row = {...run};
    rows.push(row);
    if (run.id) ids.set(run.id,row);
  }
  for (const row of rows) {
    for (const evaluation of row.evaluations || []) {
      const test = evaluation.split==='test';
      if (!test && !['val','validation'].includes(evaluation.split)) continue;
      const field = test ? 'test' : 'validation';
      if (row[field]!=null) continue;
      row[field] = evaluation.metrics;
      row[test?'test_step':'evaluation_step'] = evaluation.step;
    }
  }
  return rows;
}

// Keep measured steps, including gaps and resumed runs. Never turn a registered value into a series.
function measuredGraphs(runs) {
  const panels = [];
  const colors = ['var(--accent)','var(--sage)','var(--ochre)','var(--terracotta)','var(--steel)'];
  for (const run of runs) {
    const metric = run.summaries?.find(c=>c.source==='validation' && c.field===run.primary_metric);
    const dataset = runDataset(run);
    for (const source of ['val','train']) {
      const validation = source==='val';
      if (validation && !metric) continue;
      const field = validation ? metric.field : 'loss';
      const unit = validation ? metric.unit : '';
      const splits = new Map();
      for (const row of run[source] || []) {
        const split = row.split || (validation?'validation':'train');
        if (validation && ['test','train','train_diag'].includes(split)) continue;
        const value = (row.metrics || row)[field];
        if (!Number.isFinite(row.step) || !Number.isFinite(value)) continue;
        if (!splits.has(split)) splits.set(split,[]);
        splits.get(split).push([row.step,value*(unit==='fraction'?100:1)]);
      }
      for (const [split,points] of splits) {
        if (points.length<2) continue;
        const key = JSON.stringify([dataset || run.id,source,split,field,unit]);
        let panel = panels.find(item=>item.key===key && (!validation || comparisonMetric(item.run,item.metric,run)));
        if (!panel) {
          const name = validation ? `${['validation','val'].includes(split)?'验证':split} · ${metricName(field)}` : '训练损失';
          panel = {key,run,metric,name,percent:['percent','fraction'].includes(unit),series:[],palette:{}};
          panels.push(panel);
        }
        const group = 'run'+panel.series.length;
        panel.palette[group]={label:escape(run.id),color:colors[panel.series.length%colors.length]};
        panel.series.push({group,points});
      }
    }
  }
  if (!panels.length) return '';
  return `<section class="section" id="curves"><div class="section-head"><h2>运行曲线</h2></div><div class="chart-layout">${panels.map(({series,palette,name,percent})=>
    `<article class="sheet chart-panel"><h3>${escape(name)}${percent?' (%)':''}</h3>${campaignView.plot(series,{palette,name,percent})}
      ${legend(Object.keys(palette),palette)}</article>`).join('')}</div></section>`;
}

let seriesRequest;
async function loadMeasuredGraphs(detail, target) {
  const controller = seriesRequest = new AbortController();
  const runs = registeredResults(detail).filter(r=>r.id && r.native_series);
  const records = [];
  for (let i=0; i<runs.length; i+=4) {
    const batch = await Promise.all(runs.slice(i,i+4).map(r=>fetchJSON('/api'+runLink(r.id),
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])}).catch(()=>null)));
    if (controller.signal.aborted || !target.isConnected) return;
    records.push(...batch.filter(r=>r && r.study_id===detail.id));
  }
  target.innerHTML = detail.measuredGraphs = measuredGraphs(records);
  if (experimentSection()==='curves') target.querySelector('#curves')?.scrollIntoView();
}

function experimentSection() {
  const section = pathParts()[2] || location.hash?.slice(1);
  if (section==='records') return 'runs';
  if (section==='progress' && !document.getElementById('progress')) return 'runs';
  if (section==='summary' && !document.getElementById('summary')) return 'results';
  return section;
}
function distinctDescriptions(study) {
  const displayed = new Set([study.name,dashboardName(study)].filter(Boolean).map(s=>s.trim()));
  function unique(text) {
    const value = String(text ?? '').trim();
    if (!value || displayed.has(value)) return '';
    displayed.add(value);
    return text;
  }
  const purpose=unique(study.purpose);
  const requirement=unique(study.requirement);
  const description=unique(study.description);
  const change=unique(study.change);
  const changes=Array.isArray(study.changes) ? study.changes.filter(item=>typeof item!=='string' || unique(item)) : [];
  return {...study,purpose,requirement,description,change,changes};
}

function purposeBlock(study) {
  if (!study.purpose && !study.requirement && !study.description && !study.request) return '';
  return `<section class="sheet purpose"><h2>实验目的</h2>
    ${study.purpose?`<p>${escape(study.purpose)}</p>`:''}
    ${study.requirement?`<p class="muted">${escape(study.requirement)}</p>`:''}
    ${study.description?`<p>${escape(study.description)}</p>`:''}
    ${study.request?`<details><summary>${kubaiIcon('chevron-right')}原始提示词</summary><p>${escape(study.request)}</p></details>`:''}</section>`;
}

function changeBlock(study) {
  const changes = Array.isArray(study.changes) ? study.changes : [];
  const notes = changes.filter(item => typeof item === 'string');
  const rows = changes.filter(Array.isArray);
  if (!study.change && !notes.length && !rows.length) return '';
  const summary = study.change ? `<p>${escape(study.change)}</p>` : '';
  const list = notes.length ? `<ul>${notes.map(note => `<li>${escape(note)}</li>`).join('')}</ul>` : '';
  const table = rows.length ? `<details class="details-inline"><summary>${kubaiIcon('chevron-right')}逐项对照</summary><div class="table-wrap"><table><thead><tr><th>改动项</th><th>原值</th><th>新值</th><th>原因</th></tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>` : '';
  return `<section class="sheet change-sheet"><h2>关键改动</h2>${summary}${list}${table}</section>`;
}

const valueLabel = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)}`;
const deltaCell = (value, note) => `<span class="numeric">${valueLabel(value)}</span><br><span>${note}</span>`;

function runTable(study, registered, data) {
  if (!data?.length) return registered.length ? campaignView.results(registered,true,'运行结果') : '';
  const unit = study.delta_unit ? ' · ' + study.delta_unit : '';
  const available = [...new Set(data.map(run=>run.group))];
  const control = `<label class="control">对照组 <span class="icon-field"><select id="control">${available.map(key => `<option value="${escape(key)}"${selectedControl === key ? ' selected' : ''}>${groups[key].label}</option>`).join('')}</select>${kubaiIcon('chevron-down')}</span></label>`;
  const byId = new Map(registered.filter(r=>r.id).map(r=>[r.id,r]));
  const keyOf = r=>r.id || r.run_id || r.group;
  const counts = new Map();
  for (const r of data) counts.set(keyOf(r),(counts.get(keyOf(r)) || 0)+1);
  const deltas = new Map();
  const rows = [...data].sort((a,b)=>a.budget-b.budget || a.seed-b.seed).map(run=>{
    const id = keyOf(run);
    const match = counts.get(id)===1 && byId.get(id);
    const base = data.find(r=>r.budget===run.budget && r.seed===run.seed && r.group===selectedControl);
    const reference = new Map((base?.points || []).map(([x,y])=>[x,y]));
    const end = run.points.at(-1), baseEnd = base?.points.at(-1);
    const common = run.points.findLast(point=>reference.has(point[0]));
    const isControl = run.group===selectedControl;
    const row = match || {id:run.id || run.run_id,group:study.groups?.[run.group] || run.group,
      seed:run.seed,host:run.host,state:run.state || 'UNCONFIRMED'};
    if (end && !row.validation) {
      row.validation = study.metric_label ? {[study.metric_label]:end[1]} : end[1]/100;
      row.evaluation_step = end[0];
    }
    deltas.set(row,{isControl,budget:run.budget,
      closing:isControl || !end || !baseEnd ? '—' : deltaCell(end[1]-baseEnd[1],`${int.format(end[0])} / ${int.format(baseEnd[0])} 步`),
      aligned:isControl || !common ? '—' : deltaCell(common[1]-reference.get(common[0]),`${int.format(common[0])} 步`)});
    return row;
  });
  rows.push(...registered.filter(r=>!deltas.has(r)));
  return campaignView.results(rows,true,'运行结果',{control,unit,deltas});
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

function legend(available,palette=groups) {
  return `<div class="legend">${available.map(group => `<span data-group="${group}"><svg width="15" height="4" aria-hidden="true"><path d="M0 2h15" stroke="${palette[group].color}" stroke-width="2"/></svg>${palette[group].label}${group === selectedControl && available.length > 1 ? '（对照）' : ''}</span>`).join('')}</div>`;
}

function graphs(study, data, primary) {
  if (primary && !data?.length) {
    const charts = [['训练损失',primary.training],[primary.metric || '验证指标',primary.validation]]
      .filter(([,points])=>points?.length>1)
      .map(([name,points])=>`<article class="sheet chart-panel"><h3>${escape(name)}</h3>${plot([{group:'no_ib',points}],{name})}</article>`);
    return charts.length ? `<section class="section" id="curves"><div class="section-head"><h2>曲线</h2></div><div class="chart-layout">${charts.join('')}</div></section>` : '';
  }
  if (!data?.some(run=>run.points?.length)) return '';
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

function resultSummary(study, primary, section='results') {
  if (primary?.evaluations.length) {
    const checkpoint = primary.checkpoint?.sha ? ` · ${escape(primary.checkpoint.name)}
      <code title="${escape(primary.checkpoint.sha)}">${escape(primary.checkpoint.sha.slice(0, 12))}</code>` : '';
    return `<section class="section" id="${section}"><div class="section-head"><h2>验证与测试</h2></div><div class="sheet result-summary"><div class="eval-grid">${primary.evaluations.map(row => `<div><h3>${row.split === 'test' ? '独立测试' : '验证'}</h3><span class="metric-number">${escape((row.metrics.metrics || row.metrics)[primary.metric] ?? '—')}</span><p>${escape(primary.metric)} · ${Number.isFinite(row.step) ? `第 ${int.format(row.step)} 步` : '评估步未记录'}</p></div>`).join('')}</div><div><p>${escape(primary.id)} · ${escape(primary.host || '')}${checkpoint}</p></div></div></section>`;
  }
  if (study.commonSteps) {
    const comparisons = study.commonSteps.map(([budget, step, difference]) =>
      `<span>${budget} 点档（${int.format(step)} 步）<strong>${valueLabel(difference)}</strong> 个百分点</span>`);
    return `<section class="section sheet result-brief" id="${section}"><h2>实验结论</h2><p>${study.conclusion}</p>
      <p class="comparison-note">各预算在最后共同评估步的指标平均差值</p>
      <div class="comparison-values">${comparisons.join('')}</div></section>`;
  }
  const evaluations = study.evaluations
    ? `<div class="eval-grid">${study.evaluations.map(([split, miou, accuracy]) => `<div><h3>${split}</h3><span class="metric-number">${miou}</span><p>mIoU · 像素准确率 ${accuracy}</p></div>`).join('')}</div>`
    : `<div>${metricSummary(study)}<p>${escape(study.delta)}</p></div>`;
  return `<section class="section" id="${section}"><div class="section-head"><h2>主要指标</h2></div><div class="sheet result-summary">${evaluations}<div><p>${escape(study.conclusion)}</p></div></div></section>`;
}

function renderLive() {
  const snapshot = liveSnapshot || {};
  const archivedCompleted = Boolean(studies?.[liveStudy]?.completed_at);
  const label = campaignView.status(snapshot, archivedCompleted);
  for (const node of view.querySelectorAll('[data-live-state]')) node.innerHTML = statusBadge(label === '失败' ? 'FAILED' : label === '已完成' ? 'COMPLETED' : snapshot.connected ? snapshot.status?.phase : 'UNCONFIRMED', label);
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
  const response = await demoSite.fetch(url, {signal: AbortSignal.timeout(5000), ...options});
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
  if (view.querySelector('#dashboard, #question-results, #roadmap') &&
      (phaseChanged || previous?.results_updated_at !== liveSnapshot.results_updated_at)) route(false);
  else renderLive();
}

function pathParts(path = demoSite.current().pathname) {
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
    // A heartbeat should not dismiss a search popover or reset a half-entered zoom value.
    if (view.querySelector('#overview .lg-popup:popover-open, #overview input:focus')) return;
    const changed = JSON.stringify(next.studies) !== JSON.stringify(studies) ||
      JSON.stringify(next.questions) !== JSON.stringify(questions);
    studies = next.studies;
    liveStudy = next.live_study;
    questions = next.questions;
    aliases = next.aliases;
    catalogError = '';
    if (changed && area === 'research') {
      route(false);
      const section = experimentSection();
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
    const section = experimentSection();
    if (section) document.getElementById(section)?.scrollIntoView();
  }
}

function experiment(key) {
  const detail = details.get(key);
  const study = distinctDescriptions({...detail,...currentStudy(key)});
  const question = studyQuestion(key);
  const data = detail?.comparison;
  for (const [i, group] of [...new Set((data || []).map(run => run.group))].entries()) {
    if (/^[A-Za-z0-9_-]+$/.test(group)) groups[group] = {label: escape(study.groups?.[group] || group),
      color: ['var(--accent)','var(--steel)','var(--sage)','var(--ochre)'][i % 4]};
  }
  const runs = data?.length ? data.filter(run => groups[run.group]) : null;
  if (runs?.length && !runs.some(run => run.group === selectedControl)) selectedControl = runs[0].group;
  const charts = graphs(study, runs, detail?.primary);
  const running = key === liveStudy;
  const registeredRuns = registeredResults(detail);
  const error = detailErrors.get(key);
  const notice = error ? `<p role="alert">运行数据暂时无法读取（${escape(error)}）。 <button class="button" data-action="retry-detail">重试</button></p>` : '';
  return `${crumbs(question,'experiments')}<div class="heading"><div><h1>${escape(study.name)}</h1><div class="summary-meta"><time datetime="${escape(study.date)}">${escape(study.date)}</time>${running ? '<span data-live-state></span>' : statusBadge(study.status)}${place(study.place)}<span>${escape(study.kind)}</span>${samples(study.samples)}</div></div></div>
  ${notice}
  <div class="detail-top">${resultSummary(study, detail?.primary, running?'summary':'results')}
    ${purposeBlock(study)}</div>
  ${changeBlock(study)}
  ${registeredRuns.length || runs?.length ? `<div id="${running?'results':'records'}"><div id="runs">${runTable(study,registeredRuns,runs)}</div></div>` : ''}
  ${running ? '<div id="full-ib-live"></div>' : charts || `<div data-measured>${detail?.measuredGraphs || ''}</div>`}
  ${lineage(key)}`;
}

function route(scroll = true, requestDetail = true) {
  if (area !== 'research') return;
  const [page = 'home', routeKey, section] = pathParts();
  if (!studies) {
    markNavigation(page, '实验观测台');
    view.innerHTML = `<h1>实验观测台</h1><p role="status">${escape(catalogError || '正在读取实验目录')}</p>${catalogError ? '<button class="button" data-action="retry-catalog">重试</button>' : ''}`;
    return;
  }
  const key = page === 'experiments' ? experimentKey(routeKey) : routeKey;
  const question = questions.find(item => item.id === key);
  if (page === 'questions' && question) mountResearch(questionPage(question));
  else if (page === 'experiments' && Object.hasOwn(studies, key)) {
    if (key !== routeKey) demoSite.replaceState(history.state, '', studyLink(key, section));
    view.innerHTML = experiment(key);
    const target = view.querySelector('[data-measured]');
    const detail = details.get(key);
    if (target && detail && detail.measuredGraphs===undefined) void loadMeasuredGraphs(detail,target);
    if (requestDetail) void loadDetail(key);
  } else if (page === 'experiments' || page === 'questions') {
    const recovery = '<a href="/roadmap">查看研究路线</a>';
    view.innerHTML = `<h1>记录不存在</h1><p>${escape(routeKey)}</p>${recovery}`;
  } else if (page === 'home') {
    view.innerHTML = dashboardPage();
    mountDashboard();
  } else if (page === 'roadmap') {
    mountResearch(roadmapPage());
  } else {
    view.innerHTML = lineagePage();
  }
  markNavigation(page, view.querySelector('h1')?.textContent || '实验观测台');
  overviewObserver?.disconnect();
  const graph = view.querySelector('.overview-graph');
  if (graph) startOverviewCanvas(graph);
  renderLive();
  if (scroll) {
    const target = document.getElementById((page==='experiments' ? experimentSection() : section) || '');
    if (target) target.scrollIntoView();
    else if (!view.querySelector('.rs-scroll') || window.innerWidth>900) window.scrollTo(0, 0);
  }
}

function markNavigation(page, title) {
  page = navigationSection(page);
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
      const archive = view.querySelector('.archive-view');
      const id = archive.querySelector('.archive-meta .mono').textContent;
      const info = data.names?.[id];
      const catalog=studies ? questions : (await fetchJSON('/api/experiments',{signal:controller.signal})).questions;
      if (controller.signal.aborted) return;
      const name=info ? dashboardName({...info,id}) : id;
      archive.querySelector('.workspace-heading').outerHTML=crumbs(studyQuestion(id,catalog),'history');
      const path=archive.querySelector('.crumbs');
      if (info) path.insertAdjacentHTML('beforeend',`<span aria-hidden="true">/</span><a href="${studyLink(id)}">${escape(name)}</a>`);
      path.insertAdjacentHTML('beforeend','<span aria-hidden="true">/</span>实验档案');
      markNavigation('history',name+' · 实验档案');
      const meta = archive.querySelector('.archive-meta');
      if (info) {
        meta.insertAdjacentHTML('beforebegin',`<h2>${escape(dashboardName({...info,id}))}</h2>`);
      } else if (!id) meta.textContent = '暂无可阅读的档案';
      if (typeof mountArchiveReader==='function') mountArchiveReader(archive,controller.signal);
      restoreResearchScroll();
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      view.innerHTML = `${crumbs(studyQuestion(study),'history')}<h1>实验档案</h1><p role="alert">无法读取指定档案。 ${escape(error.message)}</p>`;
    }
  }
}

function navigateRoute() {
  rememberResearchScroll();
  seriesRequest?.abort();
  stopRuntime?.();
  stopRuntime = undefined;
  archiveRequest?.abort();
  archiveRequest = undefined;
  overviewObserver?.disconnect();
  let [page = 'home', key] = pathParts();
  const query = new URLSearchParams(location.search);
  if (page==='history' && !key && query.get('study')) {
    key=query.get('study');
    query.delete('study');
    demoSite.replaceState(history.state,'','/history/'+encodeURIComponent(key)+(query.size?'?'+query:'')+location.hash);
  }
  if ((page==='roadmap' && query.get('view')==='all') || (page==='history' && !key)) {
    page='roadmap';
    demoSite.replaceState(history.state,'','/roadmap');
  }
  // Enter the full graph once. Subsequent filters and camera changes belong to this history entry.
  if (page === 'lineage' && query.get('view') === 'all') {
    demoSite.replaceState({lineage:{mode:'all'}}, '', '/lineage');
  }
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
  if (!['/', '/lineage'].includes(demoSite.current().pathname) || !location.hash.startsWith('#/')) return false;
  const [page, key, section] = pathParts(location.hash.slice(1));
  const chapter = ['summary','results','records','ancestry','runs','progress','curves'].includes(section) ? section : '';
  let path = '/lineage';
  if (page === 'experiment' && key) path = studyLink(experimentKey(key), chapter);
  else if (page === 'question' && key) path = questionLink(key);
  else if (page === 'recent' || (page === 'home' && (!key || key === 'recent'))) path = '/';
  else if (page === 'roadmap' || (page === 'home' && key === 'roadmap')) path = '/roadmap';
  demoSite.replaceState(null, '', path);
  return true;
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  let link = event.target.closest('a[href]');
  if (!link && window.getSelection()?.isCollapsed) {
    link = event.target.closest('.rs-row')?.querySelector('.experiment-name');
  }
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
  const url = demoSite.logical(link.href);
  if (url.origin !== location.origin || url.hash || url.pathname === '/history/file') return;
  if (url.pathname !== '/' && !/^\/(?:lineage|roadmap|runs|history|experiments|questions)(?:\/|$)/.test(url.pathname)) return;
  event.preventDefault();
  if (view.querySelector('#overview')) saveLineage(lineageState);
  if ((link.closest('.crumbs') && url.pathname==='/lineage') && history.state?.experimentFrom === 'lineage' && history.length > 1) {
    history.back();
    return;
  }
  if (url.href !== demoSite.current().href) {
    const [source='home',sourceKey] = pathParts();
    const [dest,key]=pathParts(url.pathname);
    let state = null;
    const previous=history.state;
    if (dest==='runs' && source==='experiments') {
      state={study:sourceKey,question:previous?.question,returnExperiment:demoSite.current().pathname};
    } else if (dest==='experiments' || dest==='history') {
      if (source==='runs' && previous?.study===key && previous.returnExperiment) {
        history.back();
        return;
      }
      const question=source==='lineage' ? lineageState.question :
        link.closest('[data-question]')?.dataset.question || (previous?.study===key ? previous.question : undefined);
      state={study:key,question,experimentFrom:source};
    }
    demoSite.pushState(state, '', url);
  }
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
  if (event.target.id === 'control') {
    selectedControl = event.target.value;
    route(false);
    document.getElementById('control')?.focus({preventScroll: true});
  }
});
view.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'retry-detail') void loadDetail(currentKey(), true);
  if (action === 'retry-catalog') void refreshCatalog();
});
initResearch(view);

function initBrandMotion(mark) {
  if (!mark) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'observatory.logo.played';
  let animation;
  let loading = false;

  // Keep the static fallback until the first play, then reuse the same SVG.
  async function play() {
    if (loading || reduced.matches) return;
    if (animation) return animation.beginElement();
    loading = true;
    try {
      const response = await fetch('./logo.svg');
      if (!response.ok) return;
      const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
      const motion = svg.querySelector('animate');
      if (!motion?.beginElement || reduced.matches) return;
      motion.setAttribute('begin', 'indefinite');
      svg.setAttribute('width', '26');
      svg.setAttribute('height', '26');
      mark.replaceChildren(svg);
      animation = motion;
      // Start once the newly mounted SVG has its own animation timeline.
      requestAnimationFrame(() => {
        if (!reduced.matches) motion.beginElement();
      });
    } catch {
      // Leave the static mark in place and retry on the next hover.
    } finally {
      loading = false;
    }
  }

  mark.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') void play();
  });
  reduced.addEventListener('change', () => {
    if (reduced.matches) animation?.endElement();
  });
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {}
  void play();
}

function initSidebar() {
  const toggle = document.getElementById('sidebar-toggle');
  if (!toggle) return;
  const workspace = toggle.closest('.workspace');
  initBrandMotion(workspace.querySelector('.brand-mark'));
  const preference = 'observatory.sidebar.compact';
  function apply(compact) {
    workspace.classList.toggle('is-compact', compact);
    toggle.setAttribute('aria-expanded', String(!compact));
    toggle.title = compact ? '展开侧栏' : '折叠侧栏';
    toggle.innerHTML = kubaiIcon(compact ? 'panel-left-open' : 'panel-left-close');
    toggle.setAttribute('aria-label', toggle.title);
  }
  let compact = false;
  try { compact = localStorage.getItem(preference) === '1'; } catch {}
  apply(compact);
  toggle.addEventListener('click', () => {
    compact = !compact;
    apply(compact);
    try { localStorage.setItem(preference, compact ? '1' : '0'); } catch {}
  });
}

window.addEventListener('popstate', () => {
  rewriteLegacyFragment();
  navigateRoute();
});
window.addEventListener('hashchange', () => {
  if (rewriteLegacyFragment()) navigateRoute();
});
initSidebar();
rewriteLegacyFragment();
navigateRoute();
setInterval(refreshLive, 4000);
setInterval(refreshDashboard, 4000);
setInterval(refreshCatalog, 12000);
