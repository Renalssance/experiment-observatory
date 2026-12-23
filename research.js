'use strict';

// Studies can belong to multiple questions. Keep unassigned studies accessible too.
const unassignedKey = '~unassigned';
const questionGraph = id => '/lineage?question='+encodeURIComponent(id);
const questionTitle = q => (q.id===unassignedKey?'':q.id+' · ')+q.title;
const finished = status => ['COMPLETED','PASS'].includes(status);
const studyState = s => s.id===liveStudy && liveSnapshot?.status?.phase || s.status;
const filters = {text:'',date:'',kind:'',scope:'',lineage:'',question:'',status:'',archive:''};
const folded = new Set(), filteredFolds = new Set(), expanded = new Set(), scrollPositions = new Map();
const selectedMetrics = new Map(), previewBaselines = new Map();
let moreFilters = false;

function researchGroups() {
  const assigned = new Set(questions.flatMap(q=>q.studies));
  const missing = Object.keys(studies).filter(id=>!assigned.has(id));
  return [...questions,{id:unassignedKey,title:'未归类',studies:missing}];
}

function researchHeader() {
  return '<header class="rs-head"><h1 class="page-title">研究路线</h1></header>';
}

function archiveAccess(s) {
  if (!s.archive_available && !s.report) return '<span class="rs-muted">未归档</span>';
  const docs = s.documents || (s.report?[s.report]:[]), n = s.attachments?.length || 0;
  const report = /\.html?$/i.test(s.report)?'交互报告':s.report?'报告':docs.length?'文档':'';
  const info = [report,n && n+' 个附件'].filter(Boolean).join(' · ');
  const title = `${report || '无报告'} · ${docs.length} 份文档 · ${n} 个附件`;
  return `<a href="${escape(reportURL(s))}" title="${title}" aria-label="${escape(s.name || s.id)}的档案，${title}">档案</a>${info?`<small>${info}</small>`:''}`;
}

function rsOptions(items, selected) {
  return items.map(([value,title])=>`<option value="${escape(value)}"${selected===value?' selected':''}>${escape(title)}</option>`).join('');
}

function rsSelect(field,title,items) {
  if (!items.length) return '';
  const choices = [['',title],...items];
  return `<span class="icon-field"><select aria-label="${title}" data-rs-filter="${field}">${rsOptions(choices,filters[field])}</select>${kubaiIcon('chevron-down')}</span>`;
}

function sampleScopes(study) {
  return Array.isArray(study.scope) ? study.scope.filter(s=>typeof s==='string' && s.trim()).map(s=>s.trim()) : [];
}

function researchTools() {
  const records = Object.values(studies);
  const unique = values => [...new Set(values.filter(Boolean))].sort().map(x=>[x,x]);
  const groups = researchGroups().map(q=>[q.id,questionTitle(q)]);
  const dates = unique(records.map(s=>s.date?.slice(0,7))).reverse();
  const kinds = unique(records.map(s=>s.kind));
  const scopes = unique(records.flatMap(sampleScopes));
  const statuses = unique(records.map(studyState)).map(([k])=>[k,states[k]||k]);
  for (const [key,items] of Object.entries({date:dates,kind:kinds,scope:scopes,status:statuses,question:groups})) {
    if (filters[key] && !items.some(([value])=>value===filters[key])) filters[key]='';
  }
  if (!Object.hasOwn(studies,filters.lineage)) filters.lineage='';
  const archives=[['docs','有文档'],['attachments','有附件'],['none','未归档']];
  const related=records.map(s=>[s.id,s.name]);
  const extra = [filters.date,filters.kind,filters.scope,
    filters.lineage && '关联血缘 · '+dashboardName(studies[filters.lineage]),
    archives.find(([key])=>key===filters.archive)?.[1]].filter(Boolean);
  return `<div class="rs-tools">
    <span class="icon-field">${kubaiIcon('search')}<input type="search" data-rs-search aria-label="搜索问题或实验" placeholder="搜索研究问题、实验或 ID" value="${escape(filters.text)}">${kubaiIcon('x','native-indicator')}</span>
    ${rsSelect('question','全部问题',groups)}${rsSelect('status','全部状态',statuses)}
    <button data-rs-toggle="filters" aria-expanded="${moreFilters}">更多筛选${kubaiIcon('chevron-down')}</button>
    <button class="rs-text" data-rs-clear ${Object.values(filters).some(Boolean)?'':'hidden'}>清除筛选</button>
    <button class="rs-text" data-rs-toggle="fold"></button>
    ${moreFilters?`<div class="rs-more">
      ${rsSelect('date','登记月份',dates)}
      ${rsSelect('kind','实验类型',kinds)}
      ${rsSelect('scope','样本范围',scopes)}
      ${rsSelect('lineage','关联血缘',related)}
      ${rsSelect('archive','档案内容',archives)}
    </div>`:extra.length?`<span class="rs-applied">${escape(extra.join(' · '))}</span>`:''}
  </div>`;
}

function researchMatches(q) {
  const query = filters.text.trim().toLowerCase();
  const matches = value => String(value).toLowerCase().includes(query);
  const origin = filters.lineage;
  const matched = q.studies.filter(id=>{
    const s = studies[id];
    return (matches(questionTitle(q)) || matches([id,s.name,s.change,s.date,s.dataset,s.purpose]))
      && (!filters.date || s.date?.startsWith(filters.date))
      && (!filters.kind || s.kind===filters.kind)
      && (!filters.scope || sampleScopes(s).includes(filters.scope))
      && (!filters.status || studyState(s)===filters.status)
      && (!origin || origin===id || ancestors(id).has(origin) || (Object.hasOwn(studies,origin) && ancestors(origin).has(id)))
      && (!filters.archive || (filters.archive==='docs' ? s.documents?.length : filters.archive==='attachments' ? s.attachments?.length : !s.archive_available));
  });
  return matched.length || (!q.studies.length && q.id!==unassignedKey && matches(questionTitle(q))
    && !Object.entries(filters).some(([k,v])=>v && !['question','text'].includes(k))) ? matched : null;
}

const metricKey = item => item.split+'.'+item.field;
const comparisonNames = {pixel_accuracy:'像素准确率',p50_ms:'P50 延迟（ms）',p95_ms:'P95 延迟（ms）',
  mem_delta_mb:'内存变化（MB）',qps:'每秒查询数（QPS）',score_delta:'得分变化',
  index_bytes:'索引大小（字节）',errors:'错误数'};
function metricTitle(key) {
  const [prefix,...rest] = key.split('.');
  const field = rest.join('.') || key;
  const label = {validation:'验证',test:'测试'}[prefix];
  return (label?label+' · ':'') + (Object.hasOwn(comparisonNames,field)?comparisonNames[field]:metricName(field));
}
function availableMetrics(ids) {
  return [...new Set(ids.flatMap(id=>(studies[id].observations || []).map(metricKey)))];
}
function reading(s, metric) {
  if (metric) return s.observations?.find(o=>metricKey(o)===metric);
  if (s.metric==null || s.metric==='') return;
  return {value:s.metric,format:s.metric_format,label:s.metric_label || '登记指标',run:s.metric_source?.group,
    state:s.metric_source?.state,step:s.metric_source?.step};
}
function metricCell(item,metric) {
  if (!item) return '—';
  const label = metric ? metricTitle(metric) : metricName(item.label);
  const source = [item.run, item.step!=null && '第 '+item.step+' 步',states[item.state]].filter(Boolean).join(' · ');
  return `<span title="${escape(source)}"><b>${displayMetric(item.value,label,item.format)}</b>
    <small>${escape(label)}${item.state&&!finished(item.state)?' · 未完成':''}</small></span>`;
}

function compareReading(study,item,base,ref) {
  if (!base || !ref || !item) return '缺少指标';
  if (![studyState(study),studyState(base),item.state,ref.state].every(finished)) return '未全部完成';
  if (!item.dataset || !ref.dataset) return '缺少数据集';
  if (item.dataset!==ref.dataset) return '数据集不同';
  if (item.split!==ref.split || item.field!==ref.field) return '指标不同';
  if (item.format?.unit!==ref.format?.unit) return '单位不同';
  if (item.statistic!==ref.statistic) return '统计方式不同';
  if (JSON.stringify(item.samples)!==JSON.stringify(ref.samples)) return '样本不同';
  if (JSON.stringify(item.budget)!==JSON.stringify(ref.budget)) return '预算不同';
  if (item.step==null || ref.step==null) return '缺少步数';
  if (item.step!==ref.step) return '步数不同';
  return deltaText(item.format || {},item.value-ref.value);
}

function researchTable(ids,q,metric,detail=false) {
  if (!ids.length) return '<p class="rs-empty">尚未关联实验</p>';
  const base = q?.studies.includes(q.baseline) && studies[q.baseline];
  const ref = base && reading(base,metric);
  const delta = Boolean(base && metric);
  const head = ['实验名称','关键改动',metric?'核心指标':'主要指标',...(delta?['相较基线']:[]),'状态','登记日期','实验档案'];
  return `<div class="rs-table"><table><thead><tr>${head.map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${ids.map(id=>{
      const s = studies[id], value = reading(s,metric), state = studyState(s);
      const source = [s.kind,s.place,sampleScopes(s).join('、'),s.samples?.join?.(' / ')].filter(Boolean).join(' · ');
      const change = s.change || s.purpose || '—';
      const diff = delta && (base===s?'基线':compareReading(s,value,base,ref));
      return `<tr class="rs-row">
        <td title="${escape(source)}"><a class="experiment-name" href="${studyLink(id)}">${escape(dashboardName(s))}</a><small>${escape(id)}</small></td>
        <td class="rs-change">${escape(change)}${detail && s.conclusion?`<small>${escape(s.conclusion)}</small>`:''}</td>
        <td class="rs-value">${metricCell(value,metric)}</td>
        ${delta?`<td class="rs-delta" data-label="相较基线">${escape(diff)}</td>`:''}
        <td><span class="rs-state" data-state="${escape(state)}">${escape(states[state]||state||'待确认')}</span></td>
        <td class="rs-date">${s.date?`<time datetime="${escape(s.date)}">${escape(s.date)}</time>`:'—'}</td>
        <td>${archiveAccess(s)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function questionMeta(q) {
  const done = q.studies.filter(id=>finished(studyState(studies[id]))).length;
  const latest = Math.max(0,...q.studies.map(updateTime));
  return `<div class="rs-meta">${q.status?`<b>${escape(q.status)}</b>`:''}
    <span>${q.studies.length} 项实验</span><span>已完成 ${done}</span>
    <progress max="${q.studies.length||1}" value="${done}" aria-label="实验完成数"></progress>
    ${latest?`<span>更新于 ${dateISO(latest)}</span>`:''}</div>`;
}
function activeFolds() {
  return Object.values(filters).some(Boolean) ? filteredFolds : folded;
}
function questionCard(q,ids) {
  const real = q.id!==unassignedKey, open = !activeFolds().has(q.id), full = expanded.has(q.id) || Object.values(filters).some(Boolean);
  const metric = q.metrics?.[0] || (q.baseline ? availableMetrics(q.studies)[0] : undefined);
  const title = real ? `<a href="${questionLink(q.id)}"><span>${escape(q.id)}</span>${escape(q.title)}</a>` : q.title;
  return `<article class="rs-card" data-question="${escape(q.id)}">
    <header><button class="rs-fold" data-fold-group aria-expanded="${open}" aria-label="折叠或展开${escape(q.title)}">${kubaiIcon('chevron-down')}</button>
      <div><h2>${title}</h2>${questionMeta(q)}</div></header>
    ${open?researchTable(full?ids:ids.slice(0,3),q,metric):''}
    ${open && ids.length>3 && !Object.values(filters).some(Boolean)?`<button class="rs-text rs-expand" data-expand-group aria-expanded="${full}">${full?'仅显示最近 3 项':'展开本组实验'}</button>`:''}
  </article>`;
}

function researchResults() {
  const groups = researchGroups().filter(q=>!filters.question || q.id===filters.question)
    .map(q=>[q,researchMatches(q)]).filter(([,ids])=>ids);
  const sort = (a,b)=>updateTime(b)-updateTime(a) || (studies[b].date||'').localeCompare(studies[a].date||'');
  if (groups.length) return groups.map(([q,list])=>questionCard(q,list.sort(sort))).join('');
  return '<div class="rs-card rs-empty">没有符合条件的实验</div>';
}

function roadmapPage() {
  return `<section id="roadmap" class="rs-shell">${researchHeader()}
    ${researchTools()}<div class="rs-scroll">${researchResults()}</div></section>`;
}

function evidenceLink(item) {
  const s = studies[item.study];
  if (!s) return '';
  if (!item.file) return `<a href="${studyLink(s.id)}">${escape(dashboardName(s))} ${arrow}</a>`;
  const doc = s.documents?.includes(item.file);
  const section = item.anchor ? '&'+new URLSearchParams({section:item.anchor}) : '';
  const url = doc ? reportURL({...s,report:item.file})+section : s.attachments?.find(f=>f.name===item.file)?.url;
  const label = escape(s.id+' / '+item.file+(item.anchor?' · '+(item.label||item.anchor):''));
  return !url ? `<span>${label}（文件不可用）</span>` : doc ? `<a href="${escape(url)}">${label} ${arrow}</a>` : newLink(label,url);
}

function questionPage(q) {
  const ids = [...q.studies].sort((a,b)=>updateTime(b)-updateTime(a));
  const metrics = [...new Set([...(q.metrics||[]),...availableMetrics(q.studies)])];
  const selected = selectedMetrics.get(q.id);
  const metric = metrics.includes(selected) ? selected : metrics[0];
  const notes = [['阶段性结论',q.conclusion],['下一步',q.next_plan]].map(([label,value])=>
    value?`<p class="rs-note"><b>${label}</b>${escape(value)}</p>`:'').join('');
  const evidence = q.evidence?.map(evidenceLink).join('') || '';
  const options = metrics.map(key=>[key,(q.metrics?.includes(key)?'★ ':'')+metricTitle(key)]);
  const chosen = previewBaselines.get(q.id) ?? q.baseline;
  const baseline = ids.includes(chosen) ? chosen : '';
  const choices = [['','不设基线'],...ids.map(id=>[id,dashboardName(studies[id])])];
  const source = metric ? `<details class="rs-source"><summary>${kubaiIcon('chevron-right')}比较口径与来源</summary>
    <p>每项实验取最近一次记录该指标的运行，展示其末次登记值。仅对已完成且数据集、指标、单位、步数和登记的样本与预算一致的记录计算差值。pp 为百分点。</p>
    ${ids.map(id=>{
      const o = reading(studies[id],metric);
      if (!o) return '';
      const values = [o.dataset||'数据集未登记',o.step!=null?'第 '+o.step+' 步':'步数未登记',
        '预算 '+(o.budget??'未登记'),'样本 '+(o.samples??'未登记'),o.statistic || '末次登记值',states[o.state]||o.state];
      return `<div><a href="${runLink(o.run)}">${escape(o.run)}</a> · ${escape(values.join(' · '))}</div>`;
    }).join('')}</details>` : '';
  return `<section class="rs-shell" id="question-results" data-question="${escape(q.id)}">
    <div class="rs-back"><a href="/roadmap">${kubaiIcon('arrow-left')} 研究路线</a><a href="${questionGraph(q.id)}">查看血缘 ${arrow}</a></div>
    <div class="rs-scroll">
      <article class="rs-card rs-question"><h1><span>${escape(q.id)}</span> ${escape(q.title)}</h1>
        ${questionMeta(q)}${notes}${evidence?`<div class="rs-evidence"><b>相关证据</b>${evidence}</div>`:''}
      </article>
      <article class="rs-card"><div class="rs-compare"><h2>关联实验</h2>
        ${metrics.length?`<label>比较指标<span class="icon-field"><select data-compare>${rsOptions(options,metric)}</select>${kubaiIcon('chevron-down')}</span></label>
          <label title="仅本次查看生效">${baseline!==(q.baseline||'')?'临时基线':'基线实验'}<span class="icon-field"><select aria-label="比较基线" data-baseline>${rsOptions(choices,baseline)}</select>${kubaiIcon('chevron-down')}</span></label>`:''}</div>
        ${researchTable(ids,{...q,baseline},metric,true)}${source}</article>
    </div></section>`;
}

// Save scroll by route, including directory and reader independently.
function rememberResearchScroll() {
  const el = view.querySelector('.rs-scroll, .archive-reading');
  if (!el?.dataset.scrollKey) return;
  const pageScroll = el.matches('.rs-scroll') && window.innerWidth<=900;
  scrollPositions.set(el.dataset.scrollKey,pageScroll ? window.scrollY : el.scrollTop);
}
function restoreResearchScroll() {
  const el = view.querySelector('.rs-scroll, .archive-reading');
  if (!el) return;
  const key = demoSite.current().pathname+location.search;
  el.dataset.scrollKey=key;
  const top=scrollPositions.get(key)||0;
  if (el.matches('.rs-scroll') && window.innerWidth<=900) window.scrollTo(0,top);
  else el.scrollTop=top;
}
function mountResearch(html) {
  rememberResearchScroll();
  const active = document.activeElement;
  const search = active?.matches('[data-rs-search]') && [active.selectionStart,active.selectionEnd];
  const source = view.querySelector('.rs-source')?.open;
  view.innerHTML = html;
  if (source && view.querySelector('.rs-source')) view.querySelector('.rs-source').open=true;
  updateFoldLabel();
  restoreResearchScroll();
  if (search) {
    const input = view.querySelector('[data-rs-search]');
    input?.focus({preventScroll:true});
    input?.setSelectionRange(...search);
  }
}

function updateFoldLabel() {
  const btn = view.querySelector('[data-rs-toggle="fold"]');
  if (!btn) return;
  btn.hidden = !view.querySelector('[data-fold-group]');
  btn.textContent = view.querySelector('[data-fold-group][aria-expanded=true]')?'折叠全部问题':'展开全部问题';
}

function refreshResults(reset=false) {
  const main = view.querySelector('#roadmap .rs-scroll');
  const y = main.scrollTop;
  main.innerHTML=researchResults();
  main.scrollTop = reset ? 0 : y;
  view.querySelector('[data-rs-clear]').hidden = !Object.values(filters).some(Boolean);
  updateFoldLabel();
}

function initResearch(root) {
  root.addEventListener('input',e=>{
    if (!e.target.matches('[data-rs-search]')) return;
    filters.text=e.target.value;
    filteredFolds.clear();
    refreshResults(true);
  });
  root.addEventListener('change',e=>{
    const d = e.target.dataset;
    if (d.rsFilter) {
      filters[d.rsFilter]=e.target.value;
      filteredFolds.clear();
      route(false);
      root.querySelector('.rs-scroll').scrollTop=0;
      root.querySelector(`[data-rs-filter="${d.rsFilter}"]`)?.focus({preventScroll:true});
    } else if ('compare' in d || 'baseline' in d) {
      const metric='compare' in d;
      const selection=metric?selectedMetrics:previewBaselines;
      selection.set(root.querySelector('#question-results').dataset.question,e.target.value);
      route(false);
      root.querySelector(metric?'[data-compare]':'[data-baseline]')?.focus({preventScroll:true});
    }
  });
  root.addEventListener('click',e=>{
    const btn=e.target.closest('button');
    if (!btn) return;
    const d=btn.dataset, id=btn.closest('[data-question]')?.dataset.question;
    if (d.rsToggle==='filters') {
      moreFilters=!moreFilters;
      route(false);
    } else if ('rsClear' in d) {
      for (const key in filters) filters[key]='';
      filteredFolds.clear();
      route(false);
      root.querySelector('.rs-scroll').scrollTop=0;
    } else if (d.rsToggle==='fold') {
      const close = root.querySelector('[data-fold-group][aria-expanded=true]');
      const set = activeFolds();
      for (const card of root.querySelectorAll('.rs-card[data-question]')) {
        if (close) set.add(card.dataset.question);
        else set.delete(card.dataset.question);
      }
      refreshResults(true);
    } else if ('foldGroup' in d || 'expandGroup' in d) {
      const set='foldGroup' in d?activeFolds():expanded;
      const cards = ()=>[...root.querySelectorAll('.rs-card')];
      const index=cards().indexOf(btn.closest('.rs-card'));
      const before=cards()[index].getBoundingClientRect().top;
      if (!set.delete(id)) set.add(id);
      refreshResults();
      const card=cards()[index];
      root.querySelector('.rs-scroll').scrollTop+=card.getBoundingClientRect().top-before;
      card.querySelector(set===expanded?'[data-expand-group]':'[data-fold-group]')?.focus({preventScroll:true});
    }
  });
}
