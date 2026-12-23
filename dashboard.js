'use strict';

// Use the catalogue's update time for results, the declared date for the calendar
// and the publication timestamp for archives. They can differ by months.
let dashboardWeeks = 0; // Fit the available space unless a fixed range was chosen.
let dashboardDay = '';
let dashboardOffset = 0;
const compactPageSize = 5; // Stacked layouts scroll with the page and allow multiline rows.
let dashboardPageSize = compactPageSize;
let dashboardSnapshot;

function dashboardName(study) {
  const name = String(study.name || study.id);
  const prefix = study.id + ' · ';
  if (!name.startsWith(prefix)) return name;
  const title = name.slice(prefix.length).trim();
  return title && !/^[（(].*[）)]$/.test(title) ? title : study.id;
}

function dashboardDate(date) {
  if (!date) return '—';
  const current = String(date).slice(0,4) === dateISO(Date.now()/1000).slice(0,4);
  return `<time datetime="${escape(date)}" title="${escape(date)}">${escape(current ? String(date).slice(5) : date)}</time>`;
}

function dashboardMetric(study) {
  const source = study.metric_source;
  const title = metricName(study.metric_label || '登记指标');
  const value = displayMetric(study.metric,study.metric_label,study.metric_format);
  if (!value) return '<span class="muted">暂无指标</span>';
  const note = source ? [source.group, states[source.state] || source.state, Number.isFinite(source.step) && `第 ${source.step} 步`].filter(Boolean).join(' · ') : '';
  const partial = source?.state && !['COMPLETED','PASS'].includes(source.state);
  const label = value.endsWith('%') ? title.replace(/\s*\([%％]\)$/, '') : title;
  const prefix = label.startsWith('验证 · ') ? '验证 · ' : '';
  return `<span title="${escape([label,note].filter(Boolean).join(' · '))}"><span class="dash-label"><span>${prefix}</span>${escape(label.slice(prefix.length))}</span> <strong>${value}</strong>${partial ? '<small>未完成采样</small>' : ''}</span>`;
}

function dashboardExperiments() {
  const ordered = Object.keys(studies).sort((a,b)=>updateTime(b)-updateTime(a));
  const active = new Set(dashboardSnapshot?.running?.map(r=>r.study_id));
  const ids = dashboardDay ? ordered.filter(id=>studies[id].date===dashboardDay)
    : ordered.filter(id=>!active.has(id));
  const pages = Math.ceil(ids.length/dashboardPageSize);
  // Keep the selected offset on screen when the number of rows per page changes.
  const page = Math.max(0,Math.min(Math.floor(dashboardOffset/dashboardPageSize),pages-1));
  const start = page*dashboardPageSize;
  const pager = pages>1 ? `<span class="dash-pager">
    <button aria-label="上一页" data-offset="${start-dashboardPageSize}" ${start===0?'disabled':''}>${kubaiIcon('chevron-left')}</button>
    ${page+1} / ${pages}
    <button aria-label="下一页" data-offset="${start+dashboardPageSize}" ${start+dashboardPageSize>=ids.length?'disabled':''}>${kubaiIcon('chevron-right')}</button>
  </span>` : '';
  const rows = ids.slice(start,start+dashboardPageSize).map(id=>{
    const study = studies[id];
    const date = dashboardDay || (updateTime(id) ? dateISO(updateTime(id)) : study.date);
    const name = dashboardName(study);
    const context = name===id ? (study.name || '').slice(id.length).replace(/^ · /,'') || study.dataset : id;
    return `<a class="dash-record" href="${studyLink(id)}">
      <span class="dash-name" title="${escape(study.name || id)}"><b>${escape(name)}</b>${context ? `<small>${escape(context)}</small>` : ''}</span>
      ${id===liveStudy ? '<span data-live-state></span>' : statusBadge(study.status)}
      <span class="dash-metric">${dashboardMetric(study)}</span>${dashboardDate(date)}</a>`;
  });
  return `<header><h2>${dashboardDay ? escape(dashboardDay)+' 的实验' : '近期实验'}</h2>
    ${pager}${dashboardDay ? '<button class="plain-button" data-reset-day>返回近期</button>' : ''}</header>
      ${rows.length ? `<div class="dash-record dash-columns" aria-hidden="true"><span>实验名称</span><span>状态</span><span>主要指标</span><span>${dashboardDay ? '日期' : '更新'}</span></div><div class="dash-rows">${rows.join('')}</div>`
      : ordered.length ? '<p class="dash-empty">暂无其他实验</p>' : '<p class="dash-empty">暂无实验，接入实验目录后可在这里查看结果。</p>'}`;
}

function dashboardResearch() {
  const latest = questions.map(q=>({q, id:q.studies.filter(id=>Object.hasOwn(studies,id))
    .sort((a,b)=>updateTime(b)-updateTime(a))[0]})).filter(item=>item.id)
    .sort((a,b)=>updateTime(b.id)-updateTime(a.id)).slice(0,3);
  return latest.map(({q,id})=>`<div class="dash-question">
    <a href="${questionLink(q.id)}" title="${escape(q.title)}">${/^Q\d{1,3}$/i.test(q.id) ? `<span class="dash-qid">${escape(q.id)}</span>` : ''}<b>${escape(q.title)}</b>${kubaiIcon('chevron-right')}</a>
    <small title="${escape(studies[id].name)}">${escape(dashboardName(studies[id]))} · ${escape(states[studies[id].status] || studies[id].status || '状态待确认')}</small>
  </div>`).join('') || '<p class="dash-empty">暂无研究问题，可在研究路线中查看未归类实验。</p>';
}

function dashboardWeekCount(width, height) {
  // Each week is one column of seven square cells, including their gaps.
  const pitch = Math.min(28, Math.max(1, height / 7));
  return Math.max(8, Math.min(80, Math.ceil(width / pitch)));
}

function dashboardCalendar(weeks, today = dateISO(Date.now()/1000)) {
  const counts = new Map();
  for (const {date} of Object.values(studies)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) counts.set(date,(counts.get(date)||0)+1);
  }
  const end = new Date(today+'T00:00:00Z');
  const day = new Date(end);
  day.setUTCDate(end.getUTCDate() - (end.getUTCDay()+6)%7 - (weeks-1)*7);
  const start = day.toISOString().slice(0,10);
  const range = start.replaceAll('-','.')+' – '+today.slice(start.slice(0,4)===today.slice(0,4)?5:0).replaceAll('-','.');
  const columns = [];
  let previousMonth = 0;
  for (let w=0; w<weeks; w++) {
    const cells = [];
    const month = day.getUTCMonth()+1;
    const mark = month!==previousMonth && w<weeks-1 && (w || day.getUTCDate()<25);
    previousMonth = mark ? month : previousMonth;
    for (let i=0;i<7;i++,day.setUTCDate(day.getUTCDate()+1)) {
      if (day>end) { cells.push('<i hidden></i>'); continue; }
      const iso = day.toISOString().slice(0,10);
      const n = counts.get(iso) || 0;
      const label = `${iso} · ${n} 项实验`;
      const aria = `aria-label="${label}"${iso===today?' aria-current="date"':''}`;
      cells.push(n ? `<button data-day="${iso}" aria-pressed="${dashboardDay===iso}" ${aria} data-level="${Math.min(4,n)}"></button>`
        : `<i role="img" ${aria}></i>`);
    }
    columns.push(`<div class="dash-week"><small>${mark?month+'月':''}</small>${cells.join('')}</div>`);
  }
  return `<div class="dash-heat" data-weeks="${weeks}" data-range="${range}" role="group" aria-label="每日登记的实验数">
      <div class="dash-week dash-axis" aria-hidden="true"><small></small><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span></div>
      ${columns.join('')}</div>`;
}

function dashboardCalendarPanel() {
  return `<div class="dash-period">
    ${kubaiIcon('calendar')}
    <span class="dash-date-readout"></span>
    <label class="icon-field"><select aria-label="热力图时间范围">${[0,8,16,26].map(n=>`<option value="${n}"${n===dashboardWeeks?' selected':''}>${n?'近 '+n+' 周':'自动'}</option>`).join('')}</select>
    ${kubaiIcon('chevron-down')}</label></div>
    <div class="dash-days"></div>`;
}

function bindDashboardCalendar(root) {
  const calendar = root.querySelector('#dash-calendar');
  const days = calendar.querySelector('.dash-days');
  const period = calendar.querySelector('select');
  const readout = calendar.querySelector('.dash-date-readout');
  const describe = element=>{
    const cell = element?.closest('.dash-week [aria-label]');
    const selected = calendar.querySelector('[aria-pressed="true"]');
    readout.textContent = (cell || selected)?.getAttribute('aria-label') || days.firstElementChild.dataset.range;
    readout.classList.toggle('is-reading',!!(cell || selected));
  };
  const fit = ()=>{
    const css = getComputedStyle(days);
    const weeks = dashboardWeeks || dashboardWeekCount(
      days.clientWidth - parseFloat(css.getPropertyValue('--weekday')),
      days.clientHeight - parseFloat(css.getPropertyValue('--month'))
    );
    period.options[0].textContent = dashboardWeeks ? '自动' : `自动 ${weeks} 周`;
    if (Number(days.firstElementChild?.dataset.weeks)===weeks) return;
    const focused = days.contains(document.activeElement) && document.activeElement.dataset.day;
    days.style.setProperty('--weeks',String(weeks));
    days.innerHTML = dashboardCalendar(weeks);
    if (focused) (days.querySelector(`[data-day="${focused}"]`) || period).focus({preventScroll:true});
    describe(document.activeElement);
  };
  fit();
  const observer = new ResizeObserver(()=>{
    if (!days.isConnected) return observer.disconnect();
    if (!dashboardWeeks) fit();
  });
  observer.observe(days);
  calendar.addEventListener('pointerover',e=>describe(e.target));
  calendar.addEventListener('pointerleave',()=>describe(document.activeElement));
  calendar.addEventListener('focusin',e=>describe(e.target));
  calendar.addEventListener('focusout',()=>describe());
  return ()=>{
    fit();
    for (const button of days.querySelectorAll('[data-day]')) {
      button.setAttribute('aria-pressed',String(button.dataset.day===dashboardDay));
    }
    describe();
  };
}

function dashboardPage() {
  const stats = [['累计实验', int.format(Object.keys(studies).length)],['运行次数','<span id="dash-count" title="可见运行，不含组合汇总">—</span>'],['研究问题',int.format(questions.length)]];
  return `<div id="dashboard">
    <header class="dash-heading"><h1 class="page-title">实验总览</h1>
      <span id="dash-sync"></span><button class="button" data-sync>${kubaiIcon('rotate-cw')}刷新</button>
    </header>
    <div class="dash-grid">
      <div class="dash-main">
        <section class="sheet dash-live" id="dash-live"><h2>正在运行</h2><p class="dash-empty">正在读取运行记录…</p></section>
        <section class="sheet dash-results" id="dash-results">${dashboardExperiments()}</section>
      </div>
      <div class="dash-context">
        <section class="sheet dash-stats" aria-label="实验数量与日期">
          <dl>${stats.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
          <div id="dash-calendar">${dashboardCalendarPanel()}</div>
        </section>
        <section class="sheet dash-research"><header><h2>研究进展</h2></header>${dashboardResearch()}</section>
      </div>
    </div></div>`;
}

function dashboardRuns(records) {
  const raw = records.filter(r=>r.kind!=='campaign');
  const running = raw.filter(r=>r.state==='RUNNING');
  const covered = new Set(running.map(r=>r.study_id));
  for (const r of records) {
    if (r.kind==='campaign' && r.state==='RUNNING' && !covered.has(r.study_id)) running.push(r);
  }
  const known = new Set(records.map(r=>r.study_id));
  for (const study of Object.values(studies)) {
    if (!known.has(study.id) && !study.inferred_status && ['RUNNING','TRAIN','EVALUATE','TEST'].includes(study.status)) {
      running.push({kind:'campaign', id:study.id, study_id:study.id, state:study.status, host:study.place});
    }
  }
  return {running, shown:running.slice(0,2), count:raw.length};
}

// Preserve each horizontal interval's high and low, including short-lived spikes.
function dashboardExtrema(points) {
  const buckets = 128;
  if (points.length <= 2*buckets) return points;
  const first = points[0][0], span = points.at(-1)[0]-first;
  const result = [points[0]];
  for (let i=1; i<points.length-1;) {
    const bucket = p=>Math.floor((p[0]-first)/span*buckets);
    const column = bucket(points[i]);
    let lo=i, hi=i;
    do {
      if (points[i][1]<points[lo][1]) lo=i;
      if (points[i][1]>points[hi][1]) hi=i;
      i++;
    } while (i<points.length-1 && bucket(points[i])===column);
    result.push(points[Math.min(lo,hi)]);
    if (lo!==hi) result.push(points[Math.max(lo,hi)]);
  }
  result.push(points.at(-1));
  return result;
}

const dashboardSeriesCache = new WeakMap();
function dashboardSeries(detail) {
  if (dashboardSeriesCache.has(detail)) return dashboardSeriesCache.get(detail);
  const card = detail?.summaries?.find(c=>c.source==='validation' && c.field && Number.isFinite(c.value));
  if (!card) return;
  const samples = (detail.val || []).filter(r=>!['test','train','train_diag'].includes(String(r.split).toLowerCase()) &&
    Number.isFinite(r.step) && Number.isFinite((r.metrics || r)[card.field]));
  if (!samples.length) return;
  const split = samples.at(-1).split;
  const unique = new Map();
  for (const row of samples) {
    if (row.split===split) unique.set(row.step,(row.metrics||row)[card.field]);
  }
  const points = [...unique].sort((a,b)=>a[0]-b[0]);
  const trace = dashboardExtrema(points);
  const values = trace.map(p=>p[1]);
  const low = Math.min(...values), span = Math.max(...values)-low;
  const start = points[0][0], distance = points.at(-1)[0]-start;
  const xy = ([step,value])=>[
    distance ? 3+94*(step-start)/distance : 97,
    span ? 88-77*(value-low)/span : 50
  ];
  const data = {card:{...card,title:summaryTitle(card,detail)}, points, xy, trace};
  dashboardSeriesCache.set(detail,data);
  return data;
}

function dashboardTrend(detail, slot=0) {
  const series = dashboardSeries(detail);
  if (!series) return '';
  const {card,points,trace,xy} = series;
  const last = points.at(-1);
  const [x,y] = xy(last);
  const coords = trace.map(p=>xy(p).map(n=>n.toFixed(3)).join(',')).join(' ');
  const id = 'dash-fill-'+slot;
  const label = escape(card.title);
  const value = escape(summaryValue(card,last[1]));
  return `<span class="dash-trend" data-slot="${slot}">
    <span class="dash-reading"><span class="dash-label">${label}</span> <strong>${value}</strong></span>
    <span class="dash-plot" aria-label="${label}，第 ${last[0]} 步，${value}。聚焦运行后用左右键读数">
      ${points.length>1 ? `<svg class="dash-trace" viewBox="0 0 100 100" aria-hidden="true" preserveAspectRatio="none">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#338bfa" stop-opacity=".07"/>
          <stop offset=".62" stop-color="#5aaafa" stop-opacity=".025"/>
          <stop offset="1" stop-color="#5aaafa" stop-opacity="0"/>
        </linearGradient></defs>
        <polygon points="3,100 ${coords} 97,100" fill="url(#${id})"/>
        <polyline points="${coords}" vector-effect="non-scaling-stroke"/>
      </svg>` : ''}
      <svg class="dash-markers" aria-hidden="true">
        <circle class="dash-end" cx="${x}%" cy="${y}%" r="4.5"/>
        <g class="dash-cursor"><line y1="4%" y2="100%"/><circle r="4"/></g>
      </svg>
    </span></span>`;
}

// The link remains the keyboard target. Read the nearest original observation,
// including points omitted from the small rendered trace.
function bindDashboardTrends(root) {
  let active, index;
  const clear = ()=>{
    if (!active) return;
    const {card,points} = dashboardSeries(dashboardSnapshot?.details?.[Number(active.dataset.slot)]) || {};
    if (card) {
      active.querySelector('.dash-label').textContent = card.title;
      active.querySelector('strong').textContent = summaryValue(card,points.at(-1)[1]);
    }
    active.classList.remove('is-reading');
    active = null;
  };
  const read = (target,event)=>{
    const data = dashboardSeries(dashboardSnapshot.details[Number(target.dataset.slot)]);
    if (!data) return;
    const {card,points,xy} = data;
    if (active!==target) { clear(); active=target; index=points.length-1; }
    if (event.key) {
      if (event.key==='Home') index=0;
      else if (event.key==='End') index=points.length-1;
      else index=Math.max(0,Math.min(points.length-1,index+(event.key==='ArrowLeft'?-1:1)));
    } else {
      const rect = target.querySelector('.dash-plot').getBoundingClientRect();
      const ratio = ((event.clientX-rect.left)/rect.width-.03)/.94;
      const step = points[0][0]+ratio*(points.at(-1)[0]-points[0][0]);
      let lo=0, hi=points.length-1;
      while (lo<hi) {
        const mid=(lo+hi)>>1;
        if (points[mid][0]<step) lo=mid+1;
        else hi=mid;
      }
      index = lo && step-points[lo-1][0]<points[lo][0]-step ? lo-1 : lo;
    }
    const [x,y] = xy(points[index]);
    const guide = target.querySelector('.dash-cursor line');
    guide.setAttribute('x1',x+'%');
    guide.setAttribute('x2',x+'%');
    const dot = target.querySelector('.dash-cursor circle');
    dot.setAttribute('cx',x+'%');
    dot.setAttribute('cy',y+'%');
    target.querySelector('.dash-label').textContent = `第 ${int.format(points[index][0])} 步`;
    target.querySelector('strong').textContent = summaryValue(card,points[index][1]);
    target.classList.add('is-reading');
  };
  root.addEventListener('pointermove',e=>{
    const target = e.target.closest('.dash-plot')?.closest('.dash-trend');
    if (target) read(target,e);
    else if (e.pointerType!=='touch') clear();
  });
  root.addEventListener('pointerleave',e=>{ if (e.pointerType!=='touch') clear(); });
  root.addEventListener('click',e=>{
    const target = e.target.closest('.dash-plot')?.closest('.dash-trend');
    if (target && e.pointerType==='touch') { e.preventDefault(); read(target,e); }
    else clear();
  });
  root.addEventListener('focusout',clear);
  root.addEventListener('keydown',e=>{
    if (e.key==='Escape') return clear();
    const target = e.target.closest('.dash-run')?.querySelector('.dash-trend');
    if (target && ['Home','End','ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();
      read(target,e);
    }
  });
}

function dashboardRun(record, detail, slot=0) {
  const {id,state,study_id:key,kind} = record;
  const study = studies[key];
  const name = study ? dashboardName(study) : record.name || id;
  const campaign = kind==='campaign';
  const monitor = detail?.monitor || {};
  const step = monitor.step ?? detail?.status?.step ?? detail?.train?.at(-1)?.step ?? detail?.val?.at(-1)?.step;
  const total = detail?.config?.steps;
  const pct = progressPercent(step,total);
  const beat = Number.isFinite(monitor.heartbeat) ? `心跳 ${updatedClock.format(monitor.heartbeat*1000)}` : record.host;
  const context = [pct===100 && state==='RUNNING' && '等待结束确认',id!==name && id,beat].filter(Boolean).join(' · ');
  const trend = dashboardTrend(detail,slot);
  const progress = Number.isFinite(step) ? `${int.format(step)}${pct!==null ? ' / '+int.format(total) : ''} 步` : '';
  return `<a class="dash-run" href="${campaign ? studyLink(key) : runLink(id)}">
    <span class="dash-run-info" title="${escape([study?.name || name,context].filter(Boolean).join(' · '))}">
      <span><b>${escape(name)}</b>${statusBadge(state)}</span>
      ${context ? `<small>${escape(context)}</small>` : ''}
      ${progress ? `<span class="dash-step">${progress}</span>` : ''}
      ${pct!==null ? `<span class="dash-progress"><progress aria-label="运行进度" value="${pct}" max="100"></progress>${pct}%</span>` : ''}
    </span>${trend || `<span class="dash-open">${campaign?'查看实验':'查看运行'} ${arrow}</span>`}</a>`;
}

function dashboardLive(data) {
  const {running,shown,details} = data;
  const rows = shown.map((r,i)=>dashboardRun(r,details[i],i)).join('');
  const link = running.length>shown.length ? '<a href="/runs">查看全部</a>' : '';
  const header = `<header><h2><i class="status-icon${running.length?' is-live':''}"></i>正在运行 <span>${running.length}</span></h2>${link}</header>`;
  return header+(rows || '<p class="dash-empty">无正在运行的实验</p>');
}

function paintDashboardResults(results) {
  const markup = dashboardExperiments();
  if (results.lastMarkup === markup) return;
  results.innerHTML = results.lastMarkup = markup;
  renderLive();
}

function bindDashboardPagination(root,results) {
  const main = root.querySelector('.dash-main');
  const fit = ()=>{
    const row = results.querySelector('a.dash-record');
    if (!row) return;
    let size = compactPageSize;
    if (main.clientHeight) {
      // Account for the live panel and table headings, even when the column is scrolled.
      const top = row.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const available = main.clientHeight - top - parseFloat(getComputedStyle(results).paddingBottom);
      size = Math.max(1,Math.floor(available / row.getBoundingClientRect().height));
    }
    if (size === dashboardPageSize) return;
    dashboardPageSize = size;
    paintDashboardResults(results);
  };
  const observer = new ResizeObserver(()=>{
    if (!root.isConnected) return observer.disconnect();
    fit();
  });
  observer.observe(main);
  observer.observe(root.querySelector('#dash-live'));
  fit();
  return fit;
}

function paintDashboard() {
  const panel = view.querySelector('#dash-live');
  if (!panel || !dashboardSnapshot) return;
  const data = dashboardSnapshot;
  panel.classList.toggle('is-idle', !data.error && !data.running.length);
  if (!dashboardDay) paintDashboardResults(view.querySelector('#dash-results'));
  const markup = data.error ? '<h2>正在运行</h2><p class="dash-empty">暂时无法读取运行列表，请刷新重试。</p>' : dashboardLive(data);
  if (panel.lastMarkup !== markup) panel.innerHTML = panel.lastMarkup = markup;
  view.querySelector('#dash-count').textContent = data.error ? '—' : int.format(data.count);
  view.querySelector('#dash-sync').textContent = data.error ? '同步失败' : catalogError ? '目录更新失败' : '模拟更新 ' + updatedClock.format(data.time);
}

async function refreshDashboard() {
  if (document.hidden || !view.querySelector('#dashboard') || refreshDashboard.pending) return;
  refreshDashboard.pending = true;
  try {
    const runtime = await fetchJSON('/api/runtime',{signal:AbortSignal.timeout(15000)});
    if (!view.querySelector('#dashboard')) return;
    const data = dashboardRuns(runtime.records);
    // Bound detailed reads to the two displayed rows, and reuse unchanged logs.
    data.details = await Promise.all(data.shown.map(async r=>{
      if (r.kind==='campaign') return null;
      const index = dashboardSnapshot?.shown?.findIndex(old=>old.id===r.id && old.state===r.state &&
        r.revision?.length && JSON.stringify(old.revision)===JSON.stringify(r.revision));
      if (index>=0 && dashboardSnapshot.details[index]) return dashboardSnapshot.details[index];
      try { return await fetchJSON('/api'+runLink(r.id)); } catch { return null; }
    }));
    dashboardSnapshot = {...data,time:Date.now()};
  } catch {
    dashboardSnapshot = {error:true};
  } finally {
    refreshDashboard.pending = false;
    paintDashboard();
  }
}

function mountDashboard() {
  const root = view.querySelector('#dashboard');
  bindDashboardTrends(root);
  const updateCalendar = bindDashboardCalendar(root);
  const results = root.querySelector('#dash-results');
  paintDashboard();
  const fit = bindDashboardPagination(root,results);
  const filter = (day, focus, offset=0)=>{
    dashboardDay = day;
    dashboardOffset = offset;
    updateCalendar();
    paintDashboardResults(results);
    fit();
    if (focus) (results.querySelector('button:not(:disabled)') || results.querySelector('a'))?.focus({preventScroll:window.innerWidth>900});
  };
  root.querySelector('#dash-calendar').addEventListener('change',e=>{
    dashboardWeeks = Number(e.target.value);
    filter('',false);
    root.querySelector('select').focus({preventScroll:true});
  });
  root.addEventListener('click',e=>{
    const pager = e.target.closest('[data-offset]');
    if (pager) return filter(dashboardDay,true,Number(pager.dataset.offset));
    const date = e.target.closest('[data-day]')?.dataset.day;
    if (date || e.target.closest('[data-reset-day]')) filter(date===dashboardDay ? '' : date || '',true);
    if (e.target.closest('[data-sync]')) {
      void refreshCatalog();
      void refreshLive();
      void refreshDashboard();
    }
  });
  void refreshDashboard();
}
