'use strict';

function chartYScale(points, local=false, top=26, bottom=202, percent=false) {
  let min=Infinity, max=-Infinity;
  for (const {y} of points) {
    min=Math.min(min,y);
    max=Math.max(max,y);
  }
  const pad=(max-min || Math.abs(max) || 1)*.1;
  const ymin=local ? min-pad : Math.min(0,min)*1.08;
  const bounded=percent && min>=0 && max<=100;
  const ymax=local ? max+pad : bounded ? 100 : Math.max(0,max)*1.08;
  const range=ymax-ymin || 1;
  return {ymin, range, Y: value => bottom - (value - ymin) / range * (bottom-top)};
}

function runPriority(state) {
  if (['RUNNING','TRAIN','EVALUATE','TEST'].includes(state)) return 0;
  if (['FAILED','STALE','UNCONFIRMED','INTERRUPTED','TIME_LIMIT','PARTIAL'].includes(state)) return 1;
  return 2;
}

function singleRuns(records) {
  return records.filter(record=>record.kind!=='campaign');
}

function primaryFirst(cards,metric) {
  if (!metric) return cards;
  const i=cards.findIndex(card=>(card.type==='validation' && card.field===metric) ||
    (card.type==='line' && card.series?.some(s=>s.source==='val' && !['test','train_diag','train'].includes(s.split) && s.field===metric)));
  return i>0 ? [cards[i],...cards.slice(0,i),...cards.slice(i+1)] : cards;
}

function runtimeGroups(records, query='', state='') {
  const groups=new Map();
  const needle=query.trim().toLowerCase();
  for (const record of records) {
    const id=record.study_id;
    if (!groups.has(id)) groups.set(id,{id,records:[],total:0});
    const group=groups.get(id);
    group.total++;
    if (state==='attention' ? runPriority(record.state)!==1 : state && record.state!==state) continue;
    if (needle && ![record.id,record.name,id,record.study_name].some(s=>s?.toLowerCase().includes(needle))) continue;
    group.records.push(record);
  }
  const rank=(a,b)=>runPriority(a.state)-runPriority(b.state);
  const matches=[...groups.values()].filter(g=>g.records.length);
  for (const group of matches) group.records.sort(rank);
  return matches.sort((a,b)=>rank(a.records[0],b.records[0]));
}

function runVariant(record) {
  const prefix=record.study_id+'-';
  const id=record.id.replace(/^\d{8}-/,'');
  return id.startsWith(prefix) && id.length>prefix.length ? id.slice(prefix.length) : record.id;
}

function runTrend(d,card) {
  if (!['validation','train'].includes(card.source) || !Number.isFinite(card.value)) return;
  const train=card.source==='train';
  const read=row=>(row.metrics||row)[card.field];
  const rows=((train?d.train:d.val)||[]).filter(r=>Number.isFinite(r.step) && Number.isFinite(read(r)) &&
    (train || !['test','train_diag','train'].includes(r.split)) && (!card.split || card.split===r.split));
  const last=rows.at(-1);
  if (!last || read(last)!==card.value || (Number.isFinite(card.step) && last.step!==card.step)) return;
  const samples=rows.filter(r=>r.split===last.split);
  if (samples.length<2) return;
  const direction=/^(loss|error|mae|rmse|mse)$/.test(card.field)?-1:
    /^(accuracy|miou(_.*)?|ndcg(@?\d+)?|f1|recall(@?\d+)?)$/i.test(card.field)?1:0;
  const best=direction && samples.reduce((a,b)=>direction*(read(b)-read(a))>0?b:a);
  return {previous:read(samples.at(-2)), best:best && {step:best.step,value:read(best)}};
}

function summaryRows(count,capacity) {
  if (!count) return [];
  const rows=Math.ceil(count/Math.max(1,capacity));
  return Array.from({length:rows},(_,i)=>Math.floor(count/rows)+(i<count%rows?1:0));
}

function balanceCardRows(group,minWidth) {
  if (!group.clientWidth || !group.childElementCount) return;
  const gap=parseFloat(getComputedStyle(group).columnGap);
  const capacity=Math.floor((group.clientWidth+gap)/(minWidth+gap));
  let index=0;
  for (const size of summaryRows(group.childElementCount,capacity)) {
    for (let i=0;i<size;i++) group.children[index++].style.setProperty('--row-size',size);
  }
}

function runDataset(run) {
  const value=run.chart_dataset || run.config?.dataset || run.dataset;
  return typeof value==='string'?value:value?.name||value?.id||'';
}

function curveFields(card) {
  switch (card.type) {
    case 'loss': return [{source:'train',field:'loss',label:'训练损失'}];
    case 'validation': return [{source:'val',field:card.field,label:'验证'}];
    case 'test': return [{source:'val',field:card.field,label:'测试',split:'test'}];
    case 'line': return card.series||[];
    default: return [];
  }
}

// Align samples by their actual split, never by the displayed title or the series position.
function comparisonSeries(main,card,run,candidate) {
  if (!run || !candidate || runDataset(main)!==runDataset(run) ||
      candidate.type!==card.type || candidate.unit!==card.unit) return [];
  const fields=curveFields(candidate);
  const output=[];
  const pointsBySplit=(data,line)=>{
    const groups=new Map();
    const offset=data.continuation?.step_mode==='absolute'?data.continuation.step:0;
    const rows=data[line.source];
    if (!Array.isArray(rows)) return groups;
    for (const row of rows) {
      const split=row.split||'';
      if (line.split && split!==line.split) continue;
      if (line.source==='val' && !line.split && ['test','train','train_diag'].includes(split)) continue;
      const y=(row.metrics||row)[line.field];
      if (!Number.isFinite(y) || !Number.isFinite(row.step)) continue;
      if (!groups.has(split)) groups.set(split,[]);
      groups.get(split).push({x:row.step-offset,y:y*(card.unit==='fraction'?100:1)});
    }
    return groups;
  };
  for (const line of curveFields(card)) {
    if (!fields.some(f=>f.source===line.source && f.field===line.field && (f.split||'')===(line.split||''))) continue;
    const reference=pointsBySplit(main,line);
    const samples=main===run?reference:pointsBySplit(run,line);
    for (const [split] of reference) {
      const points=samples.get(split);
      if (!points) continue;
      const label=(line.label||line.field).replaceAll('{run}',line.field);
      output.push({name:reference.size>1?`${label} · ${split||'未注明'}`:label,points});
    }
  }
  return output;
}

function comparisonMetric(main,metric,other) {
  if (!metric?.field || metric.source!=='validation' || !other ||
      !runDataset(main) || runDataset(main)!==runDataset(other)) return;
  const candidate=other.summaries?.find(c=>c.source===metric.source && c.field===metric.field && c.unit===metric.unit);
  if (!candidate) return;
  // Older summary cards do not carry the validation split. Check the matching observation.
  const split=(run,card)=>{
    if (card.split) return card.split;
    const matches=(run.val||[]).filter(row=>!['test','train','train_diag'].includes(row.split) &&
      (card.step==null || card.step===row.step) && (row.metrics||row)[card.field]===card.value);
    const names=new Set(matches.map(row=>row.split||'validation'));
    return names.size>1?null:matches.at(-1)?.split||'validation';
  };
  const expected=split(main,metric);
  if (expected && expected===split(other,candidate)) return candidate;
}

function chartAxisLabel(value, step) {
  if (!value) return '0';
  const digits = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
  if (digits > 6 || Math.abs(value) >= 1e6) return value.toExponential(2).replace('e+', 'e');
  return String(Number(value.toFixed(digits)));
}

function chartSamples(series) {
  const byStep = new Map();
  series.forEach(({name, points}, index) => {
    for (const {x,y} of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (!byStep.has(x)) byStep.set(x, {x, values:[]});
      byStep.get(x).values.push({name, y, index});
    }
  });
  const rows = [...byStep.values()].sort((a,b) => a.x-b.x);
  function nearest(step) {
    let lo=0, hi=rows.length-1;
    while (lo<hi) {
      const mid = (lo+hi) >> 1;
      if (rows[mid].x < step) lo=mid+1;
      else hi=mid;
    }
    return lo && step-rows[lo-1].x <= rows[lo].x-step ? lo-1 : lo;
  }
  return {rows, nearest};
}

function plotRun(d, key, value) {
  const source = d.continuation;
  const offset = source && source.step_mode !== 'absolute' ? source.step : 0;
  const points = (rows, shift) => rows.filter(r=>Number.isFinite(r.step)).map(r=>({x:r.step+shift, y:value(r)}));
  const current = {name:d.id, points:points(d[key],offset)};
  return source ? [{name:source.run_id, points:points(source[key],0)},current] : [current];
}

// Estimate the plot area in one column after padding, the gutter and axis labels.
function denseCurve(distinctSteps, gridWidth) {
  return gridWidth>0 && distinctSteps > Math.max(160, gridWidth/2-96);
}

const runShortcuts={'':'全部',RUNNING:'运行中',attention:'异常'};
function otherStates(counts,active) {
  const choices=[...counts].filter(([key])=>!Object.hasOwn(runShortcuts,key));
  if (active && !Object.hasOwn(runShortcuts,active) && !counts.has(active)) choices.push([active,0]);
  return choices;
}

function mountRuntime(root, runId, studyId) {
  const $ = id => root.querySelector(`#${id}`);
  const colors=['#2079e6','#0b957e','#9a60ce','#d47a18','#cd485a'];
  let missingSummaries=[];
  const labels = states;
  const phases = {preparing:'准备数据',loading_model:'加载模型',forward:'前向检查',train:'训练',training:'训练',validation:'验证',final_evaluation:'最终评估',exporting:'保存预测',finished:'已结束',failed:'失败'};
  const recordClock = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  });
  let records = [];
  let runFilter = '';
  let lastList = '';
  let pendingDetail;
  let selected = runId || '';
  let requested = selected;
  let loading = false;
  let detailRequest = 0;
  let rendered;
  let mounted = true;
  const lifetime = new AbortController();
  const expandedStudies = new Set();
  const foldedSearchStudies = new Set();
  let previousQuery = '';
  const el = (tag, cls, text) => {const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const finite = n => typeof n==='number' && Number.isFinite(n);
  const pct = n => finite(n)?(100*n).toFixed(2)+'%':'—';
  async function api(url, options) {
    const timeout = url === '/api/runtime' ? 15000 : 5000;
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]);
    const response = await demoSite.fetch(url, {cache:'no-store', signal, ...options});
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || `HTTP ${response.status}`);
    return body;
  }

  function timestamp(record) {
    return finite(record.time) ? `${record.time_label} ${recordClock.format(record.time * 1000)}` : '';
  }

  function studyTitle(record) {
    if (record.study_id==='local') return record.name || record.id;
    return dashboardName({id:record.study_id,name:record.study_name||record.name});
  }

  function stateLabel(state) {
    const tag=el('span','run-state',labels[state]||state);
    tag.dataset.state=state;
    tag.dataset.rank=runPriority(state);
    return tag;
  }

  function runRow(record, single, variant) {
    const current=record.id===selected;
    const row=el('div','run'+(current?' selected':''));
    row.dataset.runId=record.id;
    const button=el('button','run-select');
    button.type='button';
    button.setAttribute('aria-pressed',String(current));
    button.title=[...new Set([record.id,record.name,timestamp(record)].filter(Boolean))].join(' · ');
    const name=single ? studyTitle(record) : variant;
    button.setAttribute('aria-label',`${name} · ${record.id} · ${labels[record.state]||record.state}`);
    button.append(el('span','run-name',name));
    if (!single && finite(record.time) && name.length<12) {
      button.append(el('span','run-date',recordClock.format(record.time*1000).slice(5,10)));
    }
    button.append(stateLabel(record.state));
    button.onclick=()=>select(record,true);
    row.append(button);
    return row;
  }

  function list() {
    const container = $('runs');
    const {scrollLeft, scrollTop} = container;
    const active = document.activeElement;
    const activeRun = container.contains(active) ? active.closest('.run')?.dataset.runId : null;
    const activeSummary = container.contains(active) && active.matches('summary')
      ? active.parentElement.dataset.studyId : null;
    const query = $('search').value.trim().toLowerCase();
    const selector = $('run-state-filter');
    const state = runFilter;
    const matches=runtimeGroups(records,query).flatMap(group=>group.records);
    const counts = new Map();
    for (const {state} of matches) counts.set(state,(counts.get(state)||0)+1);
    const issues=matches.filter(r=>runPriority(r.state)===1).length;
    const options=otherStates(counts,state);
    const signature=JSON.stringify(options);
    if (selector.dataset.signature!==signature) {
      selector.dataset.signature=signature;
      const placeholder=new Option('更多状态','');
      placeholder.disabled=placeholder.hidden=true;
      selector.replaceChildren(placeholder,...options.map(([k,n])=>new Option(`${labels[k]||k} · ${n}`,k)));
      selector.hidden=!options.length;
    }
    selector.value=Object.hasOwn(runShortcuts,state)?'':state;
    root.querySelectorAll('[data-filter]').forEach(button=>{
      const key=button.dataset.filter;
      button.setAttribute('aria-pressed',String(key===state));
      const count=key==='attention'?issues:key?counts.get(key) || 0:matches.length;
      button.textContent=runShortcuts[key]+' '+count;
    });
    $('exact-filter').hidden=!state && !query;
    $('locate-run').disabled = !records.some(r=>r.id===selected);
    const filter = state || query ? JSON.stringify([state,query]) : '';
    const remembered = previousQuery ? foldedSearchStudies : expandedStudies;
    for (const group of container.querySelectorAll('.run-group')) {
      const remember = previousQuery ? !group.open : group.open;
      if (remember) remembered.add(group.dataset.studyId);
      else remembered.delete(group.dataset.studyId);
    }
    const changed = filter !== previousQuery;
    if (changed) foldedSearchStudies.clear();
    previousQuery = filter;

    const groups=runtimeGroups(records,query,state);
    const hits=groups.flatMap(g=>g.records);
    $('count').textContent=filter?`${hits.length} / ${records.length}`:'';
    $('outside-filter').hidden=!filter || $('locate-run').disabled || hits.some(r=>r.id===selected);
    const rows=document.createDocumentFragment();
    let restoreFocus;
    for (const {id,records:items,total} of groups) {
      const single=total===1;
      const children=single?rows:el('div','run-group-records');
      const variants=items.map(runVariant);
      for (const [i,record] of items.entries()) {
        const variant=variants.indexOf(variants[i])===variants.lastIndexOf(variants[i])?variants[i]:record.id;
        const row=runRow(record,single,variant);
        if (activeRun===record.id) restoreFocus=row.querySelector('.run-select');
        children.append(row);
      }
      if (single) continue;
      const group=el('details',items.some(r=>r.id===selected)?'run-group current':'run-group');
      group.dataset.studyId=id;
      group.open=filter?!foldedSearchStudies.has(id):expandedStudies.has(id);
      const summary=el('summary','run-group-heading');
      summary.innerHTML=kubaiIcon('chevron-right','run-chevron');
      const first=items[0], name=id==='local'?'本地运行':studyTitle(first);
      summary.title=`${first.study_name||name} · ${id}`;
      summary.append(el('span','run-group-name',name));
      const attention=items.filter(r=>runPriority(r.state)===1).length;
      if (runPriority(first.state)===0) summary.append(stateLabel(first.state));
      if (attention) summary.append(el('span','group-issue',attention+' 异常'));
      summary.append(el('span','run-group-count',items.length===total?total:`${items.length}/${total}`));
      if (activeSummary===id) restoreFocus=summary;
      group.append(summary,children);
      rows.append(group);
    }
    if (!groups.length) rows.append(el('p','empty',filter?'没有匹配的运行记录':'暂无运行记录'));
    container.replaceChildren(rows);
    container.scrollTo(scrollLeft,changed?0:scrollTop);
    restoreFocus?.focus({preventScroll:true});
  }

  function svgElement(tag, attrs={}){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v]of Object.entries(attrs))e.setAttribute(k,v);return e;}
  const chartObserver=new ResizeObserver(entries=>{
    for (const {target,contentRect:{width,height}} of entries) {
      if (width>0 && height>0 && target.isConnected) target.draw(width,height);
    }
  });

  function inspectChart(box,svg,series,X,Y,percent,xmax,top,bottom) {
    const {rows, nearest} = chartSamples(series);
    const guide = svgElement('g', {class:'chart-guide'});
    const tip = el('div','chart-readout');
    tip.setAttribute('role','status');
    tip.hidden = true;
    box.append(tip);
    svg.append(guide);
    svg.setAttribute('tabindex', '0');
    let index = -1;
    function show(next) {
      if (index === next) return;
      index = next;
      const {x,values} = rows[next];
      box.dataset.readStep=x;
      const cx = X(x);
      guide.replaceChildren(svgElement('line',{x1:cx,x2:cx,y1:top,y2:bottom}));
      tip.classList.toggle('align-right',cx < svg.clientWidth/2);
      tip.replaceChildren(el('strong','',`第 ${x} 步`));
      for (const sample of values) {
        const color=series[sample.index].color||colors[sample.index%colors.length];
        guide.append(svgElement('circle',{cx,cy:Y(sample.y),r:4,fill:color}));
        const line = el('div');
        const value = percent ? Number(sample.y.toPrecision(12))+'%' : String(sample.y);
        line.append(el('span','',sample.name),el('b','',value));
        if (series[sample.index].color) line.firstChild.style.color=color;
        tip.append(line);
      }
      tip.hidden=false;
    }
    function hide() {
      tip.hidden=true;
      delete box.dataset.readStep;
      guide.replaceChildren();
      index=-1;
    }
    function pointer(event) {
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
      show(nearest((point.x-X(0))/(X(xmax)-X(0))*xmax));
    }
    box.restoreStep=step=>show(nearest(step));
    svg.onpointermove = svg.onpointerdown = pointer;
    svg.onpointerleave = event => { if (event.pointerType !== 'touch') hide(); };
    svg.onfocus = () => { if (index < 0) show(0); };
    svg.onblur = hide;
    svg.onkeydown = event => {
      if (event.key === 'Escape') return hide();
      const target = {ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:rows.length-1}[event.key];
      if (!finite(target)) return;
      event.preventDefault();
      show(Math.max(0,Math.min(rows.length-1,target)));
    };
  }
  function chart(box, series, percent=false, join=0){
    box.replaceChildren();
    const all=series.flatMap(s=>s.points).filter(p=>finite(p.x)&&finite(p.y));
    if(!all.length){box.append(el('div','empty','暂无数据'));return;}
    const title=box.parentElement.querySelector('h3').textContent;
    const svg=svgElement('svg',{role:'img','aria-label':title+'，左右方向键逐步查看，Esc 关闭读数'});
    const legend=el('div','legend');
    const xmax=all.reduce((m,p)=>Math.max(m,p.x),1);
    const samples=series.reduce((n,line)=>Math.max(n,line.points.length),0);
    const distinctSteps=new Set(all.map(p=>p.x)).size;
    svg.style.setProperty('--plot-cap',Math.min(350,Math.round(106+Math.sqrt(samples)*22))+'px');
    box.append(svg,legend);
    svg.draw=(width,height)=>{
      const panel=box.closest('.chart-panel');
      if (panel) panel.classList.toggle('chart-dense',denseCurve(distinctSteps,panel.parentElement.clientWidth));
      const step=box.dataset.readStep;
      const top=join?28:12, bottom=height-30, right=width-8;
      svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
      svg.replaceChildren();
      box.querySelector('.chart-readout')?.remove();
      const local=$('scale-range').getAttribute('aria-pressed')==='true' && !box.closest('.registered-charts');
      const {ymin,range,Y}=chartYScale(all,local,top,bottom,percent);
      const axisLabels=Array.from({length:5},(_,i)=>chartAxisLabel(ymin+i*range/4, range/4)+(percent?'%':''));
      const left=Math.max(34,10+7*Math.max(...axisLabels.map(t=>t.length)));
      const X=x=>left+x/xmax*(right-left);
      axisLabels.forEach((label,i)=>{
        const y=Y(ymin+i*range/4);
        svg.append(svgElement('line',{x1:left,y1:y,x2:right,y2:y,class:'grid'}));
        const t=svgElement('text',{x:left-8,y:y+3,'text-anchor':'end'});
        t.textContent=label;
        svg.append(t);
      });
      const ticks=Math.min(4,Math.max(1,Math.floor((right-left)/Math.max(60,xmax.toLocaleString().length*9))),Math.ceil(xmax));
      for (let i=0;i<=ticks;i++) {
        const x=Math.round(xmax*i/ticks),t=svgElement('text',{x:X(x),y:bottom+22,'text-anchor':i===ticks?'end':'middle'});
        t.textContent=x.toLocaleString()+(i===ticks?' 步':'');
        svg.append(t);
      }
      if(join){
        const axis=svgElement('text',{x:right,y:13,'text-anchor':'end'});
        axis.textContent='累计步数';
        svg.append(axis);
        svg.append(svgElement('line',{x1:X(join),y1:top,x2:X(join),y2:bottom,stroke:colors[0],'stroke-dasharray':'5 4'}));
        const label=svgElement('text',{x:Math.max(left,Math.min(right-200,X(join)+4)),y:13});label.textContent=`继承于第 ${join} 步`;svg.append(label);
      }
      legend.replaceChildren();
      series.forEach((s,i)=>{
        const points=s.points.filter(p=>finite(p.x)&&finite(p.y));
        if (!points.length) return;
        const color=s.color||colors[i%colors.length];
        const path=points.map(p=>`${X(p.x)},${Y(p.y)}`).join(' ');
        const last=points.at(-1);
        svg.append(svgElement('polyline',{points:path,stroke:color,class:'trace','stroke-dasharray':s.pattern||'none'}),
          svgElement('circle',{cx:X(last.x),cy:Y(last.y),r:4.7,fill:color,stroke:'#fff','stroke-width':2}));
        const item=el('span'), key=el('i');
        if (s.pattern) key.style.background=`repeating-linear-gradient(90deg,${color} 0 5px,transparent 5px 8px)`;
        else key.style.backgroundColor=color;
        item.append(key,document.createTextNode(s.name));
        const value=percent?last.y.toFixed(2)+'%':Math.abs(last.y)<.0001?String(last.y):String(Number(last.y.toFixed(4)));
        item.append(el('b','metric-last',`第 ${last.x.toLocaleString()} 步 · ${value}`));
        legend.append(item);
      });
      inspectChart(box,svg,series,X,Y,percent,xmax,top,bottom);
      if (step!=null) box.restoreStep(Number(step));
      if (box.restoreFocus) {
        svg.focus({preventScroll:true});
        box.restoreFocus=false;
      }
    };
    chartObserver.observe(svg);
  }
  function renderBars(box, card) {
    const scale=card.unit==='fraction'?100:1;
    const suffix=card.unit==='pp'?' 个百分点':card.unit?'%':'';
    const values=card.bars.map(([,v])=>v*scale);
    const min=Math.min(0,...values), max=Math.max(suffix==='%'?100:0,...values);
    const span=max-min||1;
    const list=el('div','metric-bars');
    card.bars.forEach(([name],i)=>{
      const value=values[i], row=el('div','metric-bar');
      const track=el('div','metric-track'), fill=el('i',value<0?'negative':'');
      fill.style.left=(Math.min(0,value)-min)/span*100+'%';
      fill.style.width=Math.abs(value)/span*100+'%';
      track.append(fill);
      row.append(el('span','',name),el('b','',value.toFixed(2)+suffix),track);
      row.title=`${name} · ${value.toFixed(4)}${suffix}`;
      list.append(row);
    });
    box.append(list);
  }

  function renderMatrix(box, matrix) {
    const wrap=el('div','matrix-wrap'), table=el('table','metric-matrix');
    table.append(el('caption','','行表示真实类别，列表示预测类别'));
    const header=table.createTHead().insertRow();
    header.append(el('th','','真 / 预测'));
    matrix.forEach((_,j)=>header.append(el('th','',j)));
    const peak=Math.max(1,...matrix.flat()), body=table.createTBody();
    matrix.forEach((row,i)=>{
      const tr=body.insertRow();
      tr.append(el('th','',i));
      row.forEach((value,j)=>{
        const cell=tr.insertCell(), alpha=Math.sqrt(value/peak);
        cell.textContent=value;
        cell.title=`真实 ${i} → 预测 ${j} · ${value}`;
        cell.style.backgroundColor=`rgba(47,75,110,${.04+alpha*.96})`;
        if(alpha>.62) cell.style.color='#fff';
      });
    });
    wrap.append(table);
    box.append(wrap);
  }

  // A short grid track lets the next card take the first free column.
  // Measure the natural border box so images, legends and expanded controls reflow too.
  const masonry=new ResizeObserver(entries=>{
    for (const entry of entries) {
      const panel=entry.target;
      if (!panel.isConnected || !panel.offsetWidth) continue;
      const grid=panel.parentElement;
      const style=getComputedStyle(grid);
      const height=entry.borderBoxSize[0].blockSize;
      const tracks=Math.ceil((height+parseFloat(style.columnGap))/parseFloat(style.gridAutoRows));
      panel.style.gridRowEnd='span '+tracks;
    }
  });

  function validationSeries(d, metric, unit) {
    const factor=unit==='fraction'?100:1;
    const inValidation=row=>row.split!=='test' && row.split!=='train_diag';
    const splits = [...new Set(d.val.filter(inValidation).map(row => row.split))];
    if (!d.continuation && splits.length > 1) {
      const labels = {dev:'开发区', development:'开发区', validation:'验证区', val:'验证区'};
      return splits.map(split => ({
        name: labels[split] || split || '未注明划分',
        points: d.val.filter(row => row.split===split && finite(row.step) && finite((row.metrics||row)[metric]))
          .map(row => ({x:row.step,y:(row.metrics||row)[metric]*factor}))
      }));
    }
    return plotRun(d,'val',row=>inValidation(row)&&finite((row.metrics||row)[metric])?(row.metrics||row)[metric]*factor:null);
  }

  function discoverCharts(d,context) {
    const cards=[], metric=context.metric;
    const hasLoss=[d.train,d.continuation?.train].some(rows=>rows?.some(r=>finite((r.metrics||r).loss)));
    const hasMemory=d.telemetry?.some(r=>finite(r.allocated_gib));
    if(hasLoss) cards.push({id:'loss',type:'loss',title:'训练损失'});
    const isIoU=['miou_fixed19_absent_zero','miou_present_union'].includes(metric);
    const validation=d.val.filter(r=>r.split!=='test' && r.split!=='train_diag');
    if(metric && (validation.length || d.continuation?.val?.length)) {
      cards.push({id:'validation',type:'validation',field:metric,title:metric,unit:isIoU?'fraction':''});
    }
    for(const [label,rows,skip] of [['训练',d.train,['loss']],['验证',validation,[metric]],
        ['测试',d.val.filter(r=>r.split==='test'),[]],['训练诊断',d.val.filter(r=>r.split==='train_diag'),[]],
        ['测量',d.telemetry,['allocated_gib']]]){
      const lines=new Map();
      for(const row of rows||[]) for(const [k,v] of Object.entries(row.metrics||row)){
        if(!finite(v)||!finite(row.step)||[...skip,'epoch','step','pid','started','finished','heartbeat'].includes(k)) continue;
        const key=[label,row.split,k].filter(Boolean).join(' / ');
        if(!lines.has(key)) lines.set(key,[]);
        lines.get(key).push({x:row.step,y:v});
      }
      for(const [title,points] of lines) cards.push({id:'extra-'+cards.length,title,points});
    }
    if(Array.isArray(context.classes)) cards.push({id:'classes',type:'class_iou',title:'每类 IoU',wide:true});
    if(hasMemory) cards.push({id:'memory',type:'line',title:'显存记录',note:'GiB · PyTorch 当前分配量',
      series:[{source:'telemetry',field:'allocated_gib',label:d.id}]});
    return cards;
  }

  const curveSelections=new Map();
  const peerCache=new Map();
  const linePatterns=['','7 4','2 3','8 3 2 3'];

  function peerKey(record) {
    return JSON.stringify([record.state,record.revision]);
  }

  // Fetch only on demand, sharing an in-flight read across charts for the same run.
  async function peerDetails(peers,selection) {
    const results=[];
    let next=0;
    async function worker() {
      while (next<peers.length && mounted && curveSelections.get(selection.id)===selection) {
        const index=next++, record=peers[index];
        const key=peerKey(record);
        let cached=peerCache.get(record.id);
        if (cached?.key!==key) {
          cached={key,task:api(record.data_url).catch(()=>null)};
          peerCache.set(record.id,cached);
        }
        results[index]=await cached.task;
        if (!results[index] && peerCache.get(record.id)===cached) peerCache.delete(record.id);
      }
    }
    await Promise.all(Array.from({length:Math.min(4,peers.length)},worker));
    return results;
  }

  function curveComparison(panel,card,main,record,peers) {
    const original=panel.querySelector('.chart');
    const svg=original.querySelector('svg');
    if (!svg || !peers.length || !curveFields(card).length || original.querySelector('.metric-bars')) return;
    const header=panel.querySelector('.chart-panel-head');
    const toggle=el('button','curve-toggle');
    toggle.innerHTML=kubaiIcon('arrow-left-right');
    const icon=toggle.firstElementChild;
    toggle.type='button';
    const picker=el('div','curve-picker');
    picker.setAttribute('role','group');
    picker.setAttribute('aria-label','选择对比运行');
    const overlay=el('div','chart curve-overlay');
    header.append(toggle);
    const setOpen=open=>{
      toggle.setAttribute('aria-expanded',String(open));
      toggle.replaceChildren(icon,document.createTextNode(open?'退出对比':'对比运行'));
      toggle.title=open?'返回当前运行曲线':'比较同一实验中的不同运行';
      panel.classList.toggle('comparing',open);
    };
    const note=header.querySelector('.chart-note');
    const styles=card.series?.length===2 && card.series[0].source==='train' && card.series[1].source==='val'
      ? el('span','curve-styles','实线训练 · 虚线验证') : null;
    const reset=()=>{
      curveSelections.delete(card.id);
      styles?.remove();
      if (note) note.hidden=false;
      picker.remove();
      if (overlay.isConnected) {
        const previous=overlay.querySelector('svg');
        if (previous) chartObserver.unobserve(previous);
        overlay.replaceWith(original);
        chartObserver.observe(svg);
      }
      setOpen(false);
      if (!curveSelections.size) peerCache.clear();
    };
    const open=async selection=>{
      setOpen(true);
      header.after(picker);
      picker.textContent='正在读取同组运行…';
      const details=await peerDetails(peers,selection);
      if (!mounted || !panel.isConnected || curveSelections.get(card.id)!==selection) return;
      const group=[record,...peers];
      const runs=[main,...details];
      const variants=group.map(runVariant);
      const base=comparisonSeries(main,card,main,card);
      if (styles && base.length===2) {
        if (note) note.hidden=true;
        toggle.before(styles);
      }
      overlay.classList.toggle('single-metric',base.length===1);
      const choices=group.map((r,index)=>{
        const data=runs[index];
        const cards=data?.charts||[];
        let candidate=cards.find(c=>c.id===card.id);
        if (!candidate && data && cards.some(c=>c.type==='auto')) {
          candidate=discoverCharts(data,{metric:data.primary_metric}).find(c=>c.id===card.id);
        }
        const lines=index?comparisonSeries(main,card,data,candidate):base;
        const name=variants.indexOf(variants[index])===variants.lastIndexOf(variants[index])?variants[index]:r.id;
        const color=colors[index]||`hsl(${(index*137.5)%360} 64% 39%)`;
        const reason=!data?'读取失败':runDataset(main)!==runDataset(data)?'数据集不同':
          !lines.length?'无可比数据':lines.length<base.length?'部分指标缺失':'';
        return {id:r.id,name,color,lines,reason};
      });
      const available=choices.filter(c=>c.lines.length);
      if (!available.length) {
        picker.textContent='没有可对齐的采样记录';
        return;
      }
      if (available.every(c=>selection.excluded.has(c.id))) selection.excluded.delete(available[0].id);
      picker.replaceChildren();
      const bulk=el('button','curve-bulk');
      bulk.type='button';
      const draw=()=>{
        const selected=available.filter(c=>!selection.excluded.has(c.id));
        const series=[];
        for (const c of choices) {
          const enabled=selected.includes(c);
          c.input.checked=enabled;
          c.input.disabled=!c.lines.length || (enabled && selected.length===1);
          if (!enabled) continue;
          for (const line of c.lines) {
            const i=base.findIndex(s=>s.name===line.name);
            series.push({...line,name:base.length>1?`${c.name} · ${line.name}`:c.name,
              color:c.color,pattern:linePatterns[i%linePatterns.length]});
          }
        }
        bulk.textContent=selected.length===available.length?'仅当前':'全选';
        bulk.hidden=available.length<2;
        const previous=overlay.querySelector('svg');
        if (previous) chartObserver.unobserve(previous);
        if (original.isConnected) {
          chartObserver.unobserve(svg);
          original.replaceWith(overlay);
          if (original.dataset.readStep!=null) overlay.dataset.readStep=original.dataset.readStep;
          overlay.restoreFocus=original.restoreFocus;
        }
        chart(overlay,series,['fraction','percent'].includes(card.unit));
      };
      for (const c of choices) {
        const label=el('label','curve-choice');
        label.title=[c.id,c.reason].filter(Boolean).join(' · ');
        const input=el('input');
        input.type='checkbox';
        input.setAttribute('aria-label',c.id);
        c.input=input;
        input.style.accentColor=c.color;
        input.onchange=()=>{
          if (input.checked) selection.excluded.delete(c.id);
          else selection.excluded.add(c.id);
          draw();
        };
        label.append(input,document.createTextNode(c.id===record.id?c.name+' (当前)':c.name));
        if (c.reason) label.append(el('small','',c.reason));
        picker.append(label);
      }
      bulk.onclick=()=>{
        const all=available.every(c=>!selection.excluded.has(c.id));
        selection.excluded=new Set(all?available.slice(1).map(c=>c.id):[]);
        draw();
      };
      picker.append(bulk);
      if (runs.some(r=>r?.continuation)) picker.append(el('small','','按本次运行步数对齐'));
      draw();
    };
    toggle.onclick=()=>{
      if (curveSelections.has(card.id)) return reset();
      const selection={id:card.id,excluded:new Set()};
      curveSelections.set(card.id,selection);
      open(selection);
    };
    if (curveSelections.has(card.id)) open(curveSelections.get(card.id));
    else setOpen(false);
  }

  function renderCards(d, grid, context={}) {
    const panels=[], missing=[...missingSummaries], readings=new Map();
    const baseline=grid.closest('#baseline');
    const sameRun=grid.dataset.run===d.id;
    const record=records.find(r=>r.id===selected);
    const peers=record?siblings(record):[];
    const spans=new Map();
    if (sameRun) for (const panel of grid.children) spans.set(panel.dataset.chart,panel.style.gridRowEnd);
    if (sameRun) for (const box of grid.querySelectorAll('.chart')) {
      if (box.dataset.readStep!=null || box.contains(document.activeElement)) {
        readings.set(box.parentElement.dataset.chart,{step:box.dataset.readStep,focus:box.contains(document.activeElement)});
      }
    }
    const cards=(d.charts||[]).flatMap(card=>card.type==='auto'?discoverCharts(d,context):[card]);
    for(const card of primaryFirst(cards,d.primary_metric)){
      const panel=el('article','sheet chart-panel');
      if (card.wide===true) panel.classList.add('chart-wide');
      panel.dataset.chart=card.id;
      const head=el('div','chart-panel-head');
      const note=card.note||[card.scope,finite(card.step)?`第 ${card.step} 步`:''].filter(Boolean).join(' · ');
      const title = card.type==='validation' && card.title===card.field ? metricName(card.field) : summaryTitle(card,d);
      head.append(el('h3','',title));
      if (note) head.append(el('span','chart-note',note));
      const box=el('div','chart');
      panel.append(head,box);
      if(card.points){
        chart(box,[{name:title,points:card.points}]);
      } else if(card.type==='loss'&&Array.isArray(d.train)){
        chart(box,plotRun(d,'train',row=>(row.metrics||row).loss),false,d.continuation?.step);
        if(context.sampling) panel.append(el('small','muted',context.sampling));
        if(context.evaluationOnly&&!d.train.length) panel.append(el('small','muted','本次为冻结评估，无训练损失记录'));
      } else if(card.type==='validation'&&card.field){
        chart(box,validationSeries(d,card.field,card.unit),['fraction','percent'].includes(card.unit),d.continuation?.step);
      } else if(card.type==='class_iou'&&Array.isArray(context.classes)&&context.classes.some(finite)){
        const classes=el('div','classes');
        context.classes.forEach((n,i)=>{
          const item=el('div','class-item');
          item.append(el('span','',`类别 ${i}`),el('b','',pct(n)));
          classes.append(item);
        });
        box.append(classes);
      } else if(card.image){
        const link=el('a'), img=el('img','metric-image');
        link.href=`./api/artifacts/${encodeURIComponent(d.id)}/${encodeURIComponent(card.image)}`;
        link.target='_blank';
        link.rel='noopener';
        img.alt=title;
        img.onerror=()=>box.replaceChildren(el('div','empty','暂无数据'));
        img.src=link.href;
        link.append(img);
        box.append(link);
      } else if(card.matrix) renderMatrix(box,card.matrix);
      else if(card.type==='test'){
        const points=Array.isArray(d.val)?d.val
          .filter(row=>row.split==='test'&&finite(row.step)&&finite((row.metrics||row)[card.field]))
          .map(row=>({x:row.step,y:(row.metrics||row)[card.field]*(card.unit==='fraction'?100:1)})):[];
        if (points.length>1 || (points.length===1 && !card.bars?.length)) chart(box,[{name:'测试集',points}],['fraction','percent'].includes(card.unit));
        if(card.bars?.length) renderBars(box,card);
        if(!box.childElementCount) box.append(el('div','empty','暂无数据'));
      } else if(card.bars?.length) renderBars(box,card);
      else if(card.type==='line'){
        const series=card.series.map(line=>({
          name:line.label.replaceAll('{run}',d.id),
          points:(Array.isArray(d[line.source])?d[line.source]:[]).filter(r=>(!line.split||line.split===r.split)&&finite((r.metrics||r)[line.field]))
            .map(r=>({x:r.step,y:(r.metrics||r)[line.field]*(card.unit==='fraction'?100:1)}))
        }));
        const used=series.map((s,i)=>s.points.some(p=>finite(p.x))?card.series[i]:null).filter(Boolean);
        const only=used[0];
        const duplicates=used.length===1 && card.series.length>1 && only.source==='val' && !d.continuation &&
          cards.some(c=>c.type==='validation' && c.field===only.field && c.unit===card.unit) &&
          d.val.filter(r=>finite((r.metrics||r)[only.field])).every(r=>r.split===only.split && !['test','train_diag'].includes(r.split));
        if (duplicates) {
          missing.push([head.firstChild.textContent,'仅有验证数据，已在验证曲线中展示']);
          continue;
        }
        chart(box,series,['fraction','percent'].includes(card.unit));
      } else box.append(el('div','empty','暂无数据'));
      if (box.querySelector(':scope > .empty')) {
        const reason=card.type==='test'?'未记录测试结果':
          card.type==='loss'&&context.evaluationOnly?'冻结评估无训练阶段':
          d.warnings?.some(w=>w.includes(card.id))?'请查看采集提示':'未采集';
        missing.push([head.firstChild.textContent,reason]);
      } else {
        if (peers.length) curveComparison(panel,card,d,record,peers);
        panels.push(panel);
      }
    }
    if (d.charts?.some(card=>card.type==='auto')) {
      for (const [id,title] of [['loss','训练损失'],['memory','显存曲线']]) {
        if (!cards.some(c=>c.id===id)) missing.push([title,'未采集']);
      }
    }
    if (panels.length===1) panels[0].classList.add('chart-wide');
    if (!panels.length) panels.push(el('div','sheet empty',d.charts?'暂无可展示的指标图表':'图表配置暂不可用'));
    if (missing.length) {
      const fold=el('details','run-missing-charts');
      fold.open=sameRun && !!grid.querySelector('.run-missing-charts[open]');
      fold.append(el('summary','',`未展示的图表与指标 · ${missing.length}`));
      fold.firstElementChild.insertAdjacentHTML('afterbegin',kubaiIcon('chevron-right'));
      for (const [name,reason] of missing) {
        const row=el('div');
        row.append(el('span','',name),el('span','',reason));
        fold.append(row);
      }
      panels.push(fold);
    }
    grid.dataset.run=d.id;
    for (const panel of panels) panel.style.gridRowEnd=spans.get(panel.dataset.chart)||'';
    grid.replaceChildren(...panels);
    for (const panel of panels) masonry.observe(panel);
    if (baseline) $('scale-range').hidden=$('metrics').hidden||!grid.querySelector('.chart svg');
    for (const panel of panels) {
      const saved=readings.get(panel.dataset.chart);
      if (!saved) continue;
      const box=panel.querySelector('.chart');
      if (!box) continue;
      box.restoreFocus=saved.focus;
      if (saved.step!=null) box.dataset.readStep=saved.step;
    }
  }

  function renderSummaries(d) {
    const panels=[];
    missingSummaries=[];
    const m=d.monitor||{};
    for (const card of d.summaries||[]) {
      if (card.source==='progress'||(card.source==='run'&&card.field==='seed')) continue;
      const title=summaryTitle(card,d);
      const value=summaryValue(card,card.source==='memory' ? m.allocated_gib??d.status?.peak_allocated_gib : card.value);
      if (!value) {
        missingSummaries.push([title,'未记录']);
        continue;
      }
      const trend=runTrend(d,card);
      const add=(id,label,text,delta)=>{
        const panel=el('article','sheet');
        panel.dataset.summary=id;
        const number=el('strong',text.length>10?'long-value':'',text);
        number.title=card.unit==='B' && finite(card.value)?card.value+' B':text;
        const line=el('div','run-number');
        line.append(number);
        if (finite(delta)) {
          const pp=['fraction','percent'].includes(card.unit);
          const change=delta*(card.unit==='fraction'?100:1);
          const difference=el('span','run-delta',deltaText(card,delta));
          difference.title=`较上次采样${pp?'（百分点）':''} · ${Number(change.toPrecision(8))}`;
          line.append(difference);
        }
        panel.append(el('h3','',label),line);
        panels.push(panel);
      };
      add(card.id,title,value,trend && card.value-trend.previous);
      if (card.source==='validation' && trend?.best && card.field===d.primary_metric) {
        const best=summaryValue(card,trend.best.value);
        if (best!==value) add(card.id+'-best',`最佳${title}`,best);
      }
    }
    $('run-summaries').replaceChildren(...panels);
  }

  function updateHeartbeat() {
    const beat=$('runtime-progress').querySelector('[data-time]');
    if (!beat) return;
    const seconds=Math.max(0,Math.floor(Date.now()/1000-Number(beat.dataset.time)));
    beat.textContent=seconds<3600?`心跳 ${seconds} 秒前`:'心跳 '+beat.title;
  }

  function progress(d) {
    const area=$('runtime-progress');
    area.replaceChildren();
    const m=d.monitor||{}, s=d.status||{}, c=d.config||{};
    const evaluation=c.mode==='evaluation';
    const step=evaluation?m.regions_done:m.step??s.steps??s.step??d.train?.at(-1)?.step??d.val?.at(-1)?.step;
    const total=evaluation?m.regions_total??c.evaluated_regions:c.steps;
    if (finite(step) && !['inspect','witness'].includes(c.mode)) {
      const phase=phases[m.phase]||m.phase||(evaluation?'评估':d.train?.length?'训练':'运行');
      const hasTotal=finite(total)&&total>0;
      const counts=step.toLocaleString()+(hasTotal?' / '+total.toLocaleString():'')+(evaluation?' 区':' 步');
      area.append(el('span','progress-phase',phase),el('span','progress-steps',counts));
      if (hasTotal) {
        const track=el('progress');
        track.max=total;
        track.value=step;
        track.setAttribute('aria-label',phase+'进度');
        area.append(track,el('b','',progressPercent(step,total)+'%'));
        if (step>=total && d.state==='RUNNING') area.append(el('span','','等待结束确认'));
      }
    } else if (m.phase) area.append(el('span','progress-phase',phases[m.phase]||m.phase));
    const times=el('div','run-times');
    const start=m.started??s.started, end=m.finished??s.finished??m.heartbeat;
    if (finite(start)&&finite(end)&&end>=start) {
      const seconds=Math.floor(end-start);
      const time=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
      times.append(el('span','',`耗时 ${time}`));
    }
    if (['RUNNING','STALE'].includes(d.state)&&finite(m.heartbeat)) {
      const beat=el('span','beat');
      beat.title=recordClock.format(m.heartbeat*1000);
      beat.dataset.time=m.heartbeat;
      times.append(beat);
    }
    if (times.childElementCount) area.append(times);
    if (!times.childElementCount && area.childElementCount===2 && !area.querySelector('progress')) {
      const item=el('div');
      item.append(el('dt','',area.firstChild.textContent),el('dd','',area.lastChild.textContent));
      $('record-meta').append(item);
      area.replaceChildren();
    }
    area.hidden=!area.childElementCount;
    updateHeartbeat();
  }

  function renderBaseline(d) {
    const s=d.status,m=d.monitor,c=d.config;
    const scope=s.scope||c.scope;
    metadata('subtitle',[
      ['mode','运行模式',c.mode||s.mode],
      ['gpu',/nvidia|cuda|geforce|radeon/i.test(c.device||'')?'GPU':'设备',c.device],
      ['tuning',scope==='full-finetune'?'微调方式':'运行范围',scope],
      ['session','进程',m.pid],
    ]);
    progress(d);
    const warning=d.state==='UNCONFIRMED'?'未记录有效心跳，无法确认任务是否仍在运行。':
      d.state==='STALE'?'超过 120 秒没有收到心跳，请检查运行进程和连接。':
      d.state==='FAILED' && !s.error && !m.error?'运行失败，未记录错误原因。请查看配置与记录。':'';
    const reason=s.error || m.error;
    const note=s.note || m.note || d.note;
    const message=[warning,reason && [s.error_type,reason].filter(Boolean).join(' · '),note!==reason && note].filter(Boolean).join(' ');
    const notice=$('notice');
    notice.dataset.state=d.state;
    if (message.length>125 || message.includes('\n')) {
      const error=el('details');
      const previous=notice.querySelector('details');
      error.open=previous && notice.dataset.run===d.id ? previous.open : d.state==='FAILED';
      const first=message.indexOf('\n');
      const split=first>0 && first<=125;
      const heading=split ? message.slice(0,first) : d.state==='FAILED' ? '失败原因' : '运行说明';
      error.append(el('summary','',heading),el('pre','',split ? message.slice(first+1) : message));
      error.firstElementChild.insertAdjacentHTML('afterbegin',kubaiIcon('chevron-right'));
      notice.replaceChildren(error);
    } else notice.textContent=message;
    notice.dataset.run=d.id;
    if(d.continuation){
      const source=d.continuation;
      const link=el('a','',source.run_id);
      link.href=`/runs/${encodeURIComponent(source.run_id)}`;
      $('notice').append(document.createTextNode(' 来源运行 '),link,
        document.createTextNode(` · 第 ${source.step} 步${source.checkpoint ? ' · '+source.checkpoint : ''}`));
    }
    const sampling = d.warnings.filter(note => note.startsWith('train.jsonl: 完整历史'));
    const hasLoss=d.charts?.some(card=>card.type==='loss'||card.type==='auto');
    $('warnings').textContent = d.warnings.filter(note => !hasLoss||!sampling.includes(note)).join('；');
    const evaluation=d.evaluations.find(row=>row.split==='validation');
    const val=evaluation?.metrics?.metrics || evaluation?.metrics || {};
    renderCards(d,root.querySelector('#metrics .chart-layout'),{
      title:d.primary_metric||'验证指标',metric:d.primary_metric,classes:val.class_iou,
      sampling:sampling.join('；'),evaluationOnly:c.mode==='evaluation'
    });
    const signature=d.id+':'+d.artifacts.join(',');
    const gallery = $('gallery');
    if (gallery.dataset.signature !== signature) {
      gallery.dataset.signature = signature;
      gallery.replaceChildren();
      for (const name of d.artifacts) {
        const figure = el('figure', 'sheet runtime-panel');
        const link = el('a');
        const image = el('img');
        link.href = `./api/artifacts/${encodeURIComponent(d.id)}/${encodeURIComponent(name)}`;
        link.target = '_blank';
        link.rel = 'noopener';
        image.src = link.href;
        image.alt = `${d.id} ${name}`;
        image.loading = 'lazy';
        link.append(image);
        const label=/(^|_)test_/.test(name)?'测试图件':/(^|_)val(?:idation)?_/.test(name)?'验证图件':/(^|_)train_/.test(name)?'训练图件':'运行图件';
        figure.append(el('h3', '', label), link, el('figcaption', '', name));
        gallery.append(figure);
      }
      if (!d.artifacts.length) gallery.append(el('div', 'sheet empty', '该运行尚未保存可视化图片'));
    }
    const table = $('config-table');
    const header = table.createTHead();
    const body = table.tBodies[0] || table.createTBody();
    const head = el('tr');
    for (const name of ['参数', '值']) {
      const cell = el('th', '', name);
      cell.scope = 'col';
      head.append(cell);
    }
    header.replaceChildren(head);
    const keys = Object.keys(c).sort();
    body.replaceChildren(...keys.map(key => {
      const row = el('tr');
      const label = el('th', '', key);
      label.scope = 'row';
      row.append(label, el('td', '', String(c[key] ?? '—')));
      return row;
    }));
    $('receipt').textContent=JSON.stringify(s,null,2);
  }
  function metadata(id,fields) {
    const entries=fields.filter(([, , value])=>value!=null && value!=='').map(([kind,label,value])=>{
      const item=el('div');
      item.dataset.kind=kind;
      item.append(el('dt','',label),el('dd','',value));
      return item;
    });
    $(id).replaceChildren(...entries);
    if (id==='subtitle') $('show-execution').hidden=!entries.length;
  }
  function siblings(record) {
    if (record.study_id==='local' || record.kind==='campaign') return [];
    return records.filter(r=>r.study_id===record.study_id && r.kind!=='campaign' && r.id!==record.id);
  }

  function heading(record,text=labels[record.state]||record.state,d={}) {
    $('title').textContent=record.kind==='campaign'?`${record.name} · 组合汇总`:studyTitle(record);
    const seed=d.summaries?.find(c=>c.source==='run'&&c.field==='seed')?.value??d.config?.seed;
    metadata('record-meta',[
      ['id',record.kind==='campaign'?'汇总 ID':'运行 ID',record.id],
      ['dataset','数据集',runDataset(d)|| (record.kind!=='campaign' && d.id?'未记录':null)],
      ['seed','种子',seed],
      ['host','主机',d.host||record.host],
      ['time',record.time_label||'记录',finite(record.time)?recordClock.format(record.time*1000):null],
    ]);
    const copy=el('button','copy-id');
    copy.type='button';
    copy.title='复制运行 ID';
    copy.setAttribute('aria-label',copy.title);
    copy.innerHTML=kubaiIcon('copy');
    const icon=copy.firstChild;
    copy.onclick=async()=>{
      try {
        await navigator.clipboard.writeText(record.id);
        copy.textContent='已复制';
        setTimeout(()=>{if(copy.isConnected) copy.replaceChildren(icon);},1600);
      } catch {
        copy.textContent='请手动复制';
      }
    };
    $('record-meta').querySelector('[data-kind=id]').append(copy);
    $('state').dataset.state=record.state;
    $('state').dataset.rank=runPriority(record.state);
    $('state').className='run-state';
    $('state').textContent=text;
    if (record.detail_url) $('title').href=record.detail_url;
    else $('title').removeAttribute('href');
    $('run-heading').hidden=false;
  }

  function clearDetail(message) {
    curveSelections.clear();
    peerCache.clear();
    $('runtime-progress').hidden=true;
    $('show-execution').hidden=true;
    $('run-summaries').replaceChildren();
    $('baseline').hidden = true;
    $('campaign').hidden = true;
    $('subtitle').textContent = '';
    $('campaign').liveMarkup = '';
    $('notice').textContent = '';
    $('warnings').textContent = '';
    $('empty-run').hidden = false;
    $('empty-run').className = 'muted';
    $('empty-run').textContent = message;
  }

  async function loadDetail(record) {
    const request = ++detailRequest;
    try {
      if (pendingDetail?.url !== record.data_url) {
        const url = record.data_url;
        const task = api(url).finally(()=>{
          if (pendingDetail?.task === task) pendingDetail = null;
        });
        pendingDetail = {url, task};
      }
      const data = await pendingDetail.task;
      if (!mounted || request !== detailRequest) return;
      $('empty-run').hidden = true;
      $('baseline').hidden = record.kind !== 'baseline';
      $('campaign').hidden = record.kind === 'baseline';
      chartObserver.disconnect();
      masonry.disconnect();
      renderSummaries(record.kind==='campaign'?{}:data);
      if (record.kind === 'campaign') {
        heading(record, campaignView.status(data));
        metadata('subtitle', [['mode', '汇总内容', '按组汇总训练进度与轮末评估']]);
        $('warnings').textContent = '';
        const markup = campaignView.details(data);
        if ($('campaign').liveMarkup !== markup) {
          $('campaign').liveMarkup = markup;
          $('campaign').innerHTML = markup;
        }
      } else if (record.kind === 'registered') {
        const run = data;
        heading({...record,state:run.state},undefined,run);
        progress(run);
        $('notice').dataset.state=run.state;
        $('notice').dataset.run=run.id;
        $('notice').textContent = run.error || run.note || (run.state==='FAILED'?'运行失败，未记录错误原因。':'');
        metadata('subtitle',[]);
        $('warnings').textContent = (run.warnings||[]).join('；');
        $('campaign').liveMarkup = '';
        $('campaign').innerHTML = campaignView.results([run], false);
        if(run.charts?.length){
          const grid=el('div','chart-layout registered-charts');
          renderCards(run,grid);
          $('campaign').append(el('h3','registered-heading','指标曲线'),grid);
        }
      } else {
        heading({...record,state:data.state},undefined,data);
        renderBaseline(data);
      }
      rendered = {id:record.id, revision:JSON.stringify(record.revision), state:record.state};
    } catch (error) {
      if (mounted && request === detailRequest) {
        rendered = null;
        if ($('empty-run').hidden) $('warnings').textContent = `运行详情更新失败，显示上次数据（${error.message}）`;
        else clearDetail(`运行详情暂时无法读取（${error.message}）`);
      }
    }
  }

  function select(record, updateURL = false) {
    expandedStudies.add(record.study_id);
    for (const group of $('runs').querySelectorAll('.run-group')) {
      if (group.dataset.studyId === record.study_id) group.open = true;
    }
    selected = record.id;
    requested = record.id;
    rendered = null;
    const path = `/runs/${encodeURIComponent(record.id)}`;
    if (updateURL && demoSite.current().pathname !== path) {
      const previous=history.state;
      const context=previous?.study===record.study_id ? {study:record.study_id,question:previous.question} : null;
      demoSite.pushState(context, '', path);
    }
    heading(record);
    clearDetail('正在读取运行详情');
    root.querySelector('.runtime-board').scrollTop=0;
    list();
    const directory = $('runs');
    const activeRow = directory.querySelector('.run.selected');
    if (activeRow && directory.clientHeight < directory.scrollHeight) {
      const offset = activeRow.getBoundingClientRect().top - directory.getBoundingClientRect().top;
      if (offset < 0 || offset + activeRow.offsetHeight > directory.clientHeight) directory.scrollTop += offset;
    }
    return loadDetail(record);
  }

  async function refresh(force = false) {
    if (!mounted || loading) return;
    loading = true;
    try {
      const result = await api('/api/runtime');
      if (!mounted) return;
      if (result.warnings?.length) $('connection').textContent = result.warnings.join('；');
      else $('connection').textContent = `列表已同步 ${new Date().toLocaleTimeString('zh-CN', {timeZone:'Asia/Shanghai'})}`;
      // File revisions matter for the active chart, not for the directory DOM.
      const signature = JSON.stringify(result, (key,value)=>key==='revision'?undefined:value);
      const changed = lastList !== signature;
      lastList = signature;
      records = singleRuns(result.records);
      const current = result.records.find(record=>record.id===selected);
      if (current?.kind==='campaign' && current.study_id && current.detail_url) {
        const catalog = await api('/api/experiments').catch(()=>null);
        if (!mounted || current.id!==selected) return;
        if (catalog?.studies && Object.hasOwn(catalog.studies,current.study_id)) {
          demoSite.replaceState(history.state,'',studyLink(current.study_id));
          navigateRoute();
          return;
        }
        current.detail_url = null;
      }
      const fallback=records.find(record=>record.study_id===studyId) || runtimeGroups(records)[0]?.records[0];
      if (current && !$('run-heading').hidden) {
        if (changed || force) list();
        if (force) peerCache.clear();
        const peerChanged=curveSelections.size && siblings(current).some(r=>peerCache.has(r.id) && peerCache.get(r.id).key!==peerKey(r));
        if (force || changed || peerChanged || !rendered || current.kind !== 'baseline' || rendered.state !== current.state ||
            rendered.revision !== JSON.stringify(current.revision)) await loadDetail(current);
      } else if (!current && requested) {
        detailRequest += 1;
        $('run-heading').hidden = true;
        clearDetail('');
        const back=el('a','button','返回运行列表');
        back.href='/runs';
        $('empty-run').className='sheet run-missing';
        $('empty-run').append(el('h2','','运行记录不存在'),
          el('p','muted',`找不到「${requested}」。记录可能已隐藏或尚未同步。`),back);
        list();
      } else if (current || fallback) {
        await select(current || fallback);
      } else {
        selected = '';
        detailRequest += 1;
        $('run-heading').hidden = true;
        clearDetail('暂无运行记录');
        list();
      }
    } catch (error) {
      if (mounted) $('connection').textContent = `运行列表连接中断（${error.message}）`;
    } finally {
      loading = false;
    }
  }

  $('refresh').onclick = () => refresh(true);
  $('search').oninput = list;
  $('run-state-filter').onchange=e=>{runFilter=e.target.value;list();};
  root.querySelectorAll('[data-filter]').forEach(button=>{
    button.onclick=()=>{
      runFilter=button.dataset.filter;
      list();
    };
  });
  $('exact-filter').onclick=()=>{
    $('search').value='';
    runFilter='';
    list();
  };
  $('outside-filter').querySelector('button').onclick=()=>{
    $('exact-filter').click();
    $('locate-run').click();
  };
  $('show-execution').onclick=()=>{
    $('subtitle').hidden=!$('subtitle').hidden;
    $('show-execution').setAttribute('aria-expanded',String(!$('subtitle').hidden));
  };
  $('scale-range').onclick=()=>{
    const button=$('scale-range');
    const local=button.getAttribute('aria-pressed')!=='true';
    button.setAttribute('aria-pressed',String(local));
    button.textContent=local?'全部曲线 · 纵轴局部':'全部曲线 · 纵轴全幅';
    for (const svg of $('metrics').querySelectorAll('.chart svg')) svg.draw(svg.clientWidth,svg.clientHeight);
  };
  $('locate-run').onclick = ()=>{
    const record = records.find(r=>r.id===selected);
    if (!record) return;
    const row = $('runs').querySelector('.run.selected');
    if (!row) return $('outside-filter').querySelector('button').focus();
    const group=row.closest('details');
    if (group) group.open=true;
    expandedStudies.add(record.study_id);
    const box = $('runs');
    box.scrollTop += row.getBoundingClientRect().top-box.getBoundingClientRect().top-(box.clientHeight-row.offsetHeight)/2;
    row.querySelector('.run-select').focus({preventScroll:true});
  };
  function showTab(tab) {
    root.querySelectorAll('[data-tab]').forEach(button => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    root.querySelectorAll('.tab-panel').forEach(panel => {panel.hidden = panel.id !== tab;});
    $('scale-range').hidden=tab!=='metrics'||!$('metrics').querySelector('.chart svg');
  }

  root.querySelectorAll('[data-tab]').forEach(button => {
    button.onclick = () => showTab(button.dataset.tab);
  });
  refresh();
  const timer = setInterval(() => {
    if (!document.hidden) {
      updateHeartbeat();
      if ($('auto').checked) refresh();
    }
  }, 3000);
  return () => {
    mounted = false;
    lifetime.abort();
    chartObserver.disconnect();
    masonry.disconnect();
    clearInterval(timer);
  };
}

// Generated Kubai icon motion
;(() => {
const O=Math.PI*2,$=(t,e=0,n=1)=>Math.min(n,Math.max(e,t)),k=t=>+t.toFixed(3);function X(t,e=1.8,n=.42){if(t<=0)return 0;const s=O*e,o=s*Math.sqrt(1-n*n),r=Math.atan(o/(n*s))/o,l=Math.exp(-n*s*r)*Math.sin(o*r);return Math.exp(-n*s*t)*Math.sin(o*t)/l}function J(t,e=2.2,n=.55){if(t<=0)return 1;const s=O*e,o=s*Math.sqrt(1-n*n);return Math.exp(-n*s*t)*(Math.cos(o*t)+n*s/o*Math.sin(o*t))}const G=t=>1-Math.pow(1-$(t),3),z=t=>(t=$(t),t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2);function rt(t,e=1,n=1,s=12,o=12){const r=t.match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)||[],l={m:2,l:2,h:1,v:1,c:6,s:4,q:4,t:2,a:7,z:0},i=(y,w)=>k(w?y*e:s+(y-s)*e),h=(y,w)=>k(w?y*n:o+(y-o)*n);let m="",M="",d=0;for(;d<r.length;){if(/[a-z]/i.test(r[d])&&(M=r[d++],m+=M,!l[M.toLowerCase()]))continue;const y=M.toLowerCase(),w=M!==M.toUpperCase(),p=r.slice(d,d+l[y]).map(Number);d+=l[y];let q;y==="h"?q=[i(p[0],w)]:y==="v"?q=[h(p[0],w)]:y==="a"?q=[k(Math.abs(p[0]*e)),k(Math.abs(p[1]*n)),p[2],p[3],e*n<0?1-p[4]:p[4],i(p[5],w),h(p[6],w)]:q=p.map((v,I)=>I%2?h(v,w):i(v,w)),m+=(/[a-z]$/i.test(m)?"":" ")+q.join(" ")}return m}const K={x:0,y:0,r:0,s:1,sx:1,sy:1,gx:1,gy:1,a:1,w:1},nt=150,Q=.42,at={bounce:{len:(t,e)=>720+(t.by?(e-1)*(t.stagger??90):0),pose(t,e,n){const s=(e-(t.by?n*(t.stagger??90):0))/1e3,o=t.amp??1.6,r=X(s-.07,1.9,.45),l=s>0&&s<.07?Math.sin(Math.PI*s/.07):0,i=X(s-.07,3.8,.5);return{y:t.dir==="down"?o*r:-o*Math.max(r,-.35),sy:1-.07*l+.03*Math.max(i,-.6),sx:1+.04*l}}},beat:{len:()=>760,pose(t,e){const n=o=>{const r=(e-o)/200;return r>0&&r<1?Math.sin(Math.PI*r)**2:0},s=X((e-420)/1e3,3,.5);return{s:1+(t.amp??.12)*n(0)+(t.amp??.12)*.7*n(240)+.015*Math.max(0,s)}}},wiggle:{len:t=>1e3+(t.delay??0),pose(t,e){const n=(e-(t.delay??0))/1e3;if(n<=0)return{};const s=t.hz??3,o=Math.exp(-n*3.6)*$(n/.05);return{r:(t.deg??10)*o*Math.sin(O*s*n)}}},shake:{len:t=>t.ms??520,pose(t,e){const n=t.ms??520,s=e/n;return{x:(t.x??.7)*Math.sin(O*7*s)*Math.sin(Math.PI*$(s))}}},rotate:{len:t=>Math.abs(t.deg??360)>=180?1050:820,pose(t,e){const n=e/1e3,s=t.deg??360,o=Math.abs(s)>=180,r=o?1050:820,l={r:s*(1-J(n,o?1.25:1.9,o?.62:.5))};return t.dip&&(l.s=1-t.dip*$(e/50)*$((r-e)/260)),l}},flip:{len:t=>820*(t.turns??1),pose(t,e){const n=820*(t.turns??1);return{sx:Math.cos(O*(t.turns??1)*z(e/n))}}},orbit:{len:t=>700*(t.turns??1),pose(t,e){const n=700*(t.turns??1),s=O*(t.turns??1)*z(e/n),o=t.R??.9;return{x:o*Math.sin(s),y:o*(Math.cos(s)-1)*.9}}},draw:{len:(t,e)=>380+(e-1)*(t.stagger??150)+40,pose(t,e,n){const s=(e-n*(t.stagger??150))/380;return{w:G(s)}}},variable:{loop:!0,len:(t,e)=>120+e*(t.step??160)+460,pose(t,e,n,s){const o=t.step??160,r=120+s*o+460,l=e%r,i=.25,h=y=>$(y/120);if(l<120)return{a:1-(1-i)*h(l)};const m=l-120-n*o;if(t.mode!=="iterative")return{a:m<0?i:i+(1-i)*h(m)};const M=m<0?0:m<o*1.5?h(m):1-h(m-o*1.5),d=r-140;return{a:i+(1-i)*Math.max(M,l>d?h(l-d):0)}}},from:{len:(t,e)=>760+(t.delay??0)+(t.by?(e-1)*(t.stagger??80):0),pose(t,e,n){const s=(e-(t.delay??0)-(t.by?n*(t.stagger??80):0))/1e3,o=J(Math.max(s,0),t.hz??2.2,t.z??.55),r={};for(const l of["x","y","r","s","sx","sy","gx","gy"])t[l]!=null&&(r[l]=K[l]+(t[l]-K[l])*o);return t.a!=null&&(r.a=t.a+(1-t.a)*G(s/.18)),r}},keys:{len(t){return t.ms?t.ms+Q*1e3:190+(Math.max(1,...["x","y","r","s","sx","sy","gx","gy","a"].map(n=>Array.isArray(t[n])?t[n].length:0))-1)*nt+Q*1e3+(t.by?70:0)},pose(t,e,n){const s=["x","y","r","s","sx","sy","gx","gy","a"].filter(i=>t[i]!=null),o=Math.max(1,...s.map(i=>[].concat(t[i]).length));e-=t.by?n*(t.stagger??70):0;const r={},l=t.ms?t.ms:190+(o-1)*nt;for(const i of s){const h=[].concat(t[i]),m=K[i],M=i==="a"&&t.ghost?0:m,d=[M,...h],y=h[h.length-1];if(e<=0){r[i]=M;continue}if(e<l){const w=l/h.length,p=Math.min(h.length-1,Math.floor(e/w)),q=(e-p*w)/w;r[i]=d[p]+(d[p+1]-d[p])*(p===0?G(q):z(q))}else r[i]=i==="a"?y+(M-y)*G((e-l)/(Q*600)):m+(y-m)*J((e-l)/1e3)}return r}},turn:{loop:!0,len:t=>t.ms??1100,pose(t,e,n){const s=t.ms??1100,o=Math.PI/180,r=t.at[n],l=r+t.step*(e%s/s),[i,h]=t.edge??[70,90],m=Math.abs((l+540)%360-180);return{gx:Math.sin(l*o)/Math.sin(r*o),a:1-$((m-i)/(h-i))}}},leaf:{len:(t,e)=>(t.ms??560)+(e-1)*(t.stagger??200),pose(t,e,n){const s=(e-n*(t.stagger??200))/(t.ms??560);return s<=0||s>=1?{a:0}:{[t.axis==="y"?"gy":"gx"]:Math.cos(Math.PI*z(s)),a:1}}},scan:{len:t=>2*(t.ms??460)+(t.hold??200)+120,pose(t,e,n){const s=t.ms??460,o=t.hold??200,r=90,l=t.axis==="y",i=(l?t.y0:t.x0)??3,h=(l?t.y1:t.x1)??21,m=e>=s+o,M=m?(e-s-o)/s:e/s,d=e<s?h+(i-h)*z(M):m?i+(h-i)*z(M):i;if(n>0)return l?{clipY:d}:{clip:d};const y=m?$((e-s-o)/r)*(1-$((e-2*s-o)/120)):$(e/60)*(1-$((e-s+r)/r));return{[l?"y":"x"]:d-12,a:y}}}},lt=(t,e)=>({x:(t.x??0)+(e.x??0),y:(t.y??0)+(e.y??0),r:(t.r??0)+(e.r??0),s:(t.s??1)*(e.s??1),sx:(t.sx??1)*(e.sx??1),sy:(t.sy??1)*(e.sy??1),a:t.a==null?e.a:e.a==null?t.a:t.a*e.a,w:t.w==null?e.w:e.w==null?t.w:Math.min(t.w,e.w),gx:t.gx==null?e.gx:e.gx==null?t.gx:t.gx*e.gx,gy:t.gy==null?e.gy:e.gy==null?t.gy:t.gy*e.gy,clip:t.clip==null?e.clip:e.clip==null?t.clip:Math.min(t.clip,e.clip),clipY:t.clipY==null?e.clipY:e.clipY==null?t.clipY:Math.min(t.clipY,e.clipY),o:e.o??t.o});function it(t){const[e,n]=t.o||[12,12],s=t.s??1,o=s*(t.sx??1),r=s*(t.sy??1);return`translate(${k((t.x??0)+e)} ${k((t.y??0)+n)}) rotate(${k(t.r??0)}) scale(${k(o)} ${k(r)}) translate(${-e} ${-n})`}function ct(t){if(t.on==="all"||!t.on)return[["all"]];const e=t.on.map(n=>[].concat(n));return t.by||["draw","variable","turn","leaf","scan"].includes(t.t)?e:[e.flat()]}function ut(t,e){const n=[].concat(e||[]),s=globalThis.requestAnimationFrame||(a=>setTimeout(()=>a(performance.now()),16)),o=globalThis.cancelAnimationFrame||clearTimeout,r=t.getAttribute("data-variant")==="fill";let l=!1;try{l=matchMedia("(prefers-reduced-motion: reduce)").matches}catch{}const i=a=>[...t.querySelectorAll(`[data-l="${a}"]`)],h=a=>a.tagName==="path"?[a]:[...a.querySelectorAll("path")],m=a=>{const f={m:2,l:2,h:1,v:1,c:6,s:4,q:4,t:2,a:7,z:0};let g=1/0,x=1/0,u=-1/0,c=-1/0;const A=(E,P)=>{E<g&&(g=E),E>u&&(u=E),P<x&&(x=P),P>c&&(c=P)};for(const E of h(a)){const P=(E.getAttribute("d")||"").match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)||[];let b="",L=0,Y=0,S=0,_=0,tt=0;for(;L<P.length;){if(/[a-z]/i.test(P[L])&&(b=P[L++],b.toLowerCase()==="z")){Y=_,S=tt;continue}const R=b.toLowerCase(),T=b!==b.toUpperCase(),U=f[R];if(!U)break;const C=P.slice(L,L+U).map(Number);if(L+=U,R==="h")Y=T?Y+C[0]:C[0],A(Y,S);else if(R==="v")S=T?S+C[0]:C[0],A(Y,S);else if(R==="a")Y=T?Y+C[5]:C[5],S=T?S+C[6]:C[6],A(Y,S);else{for(let B=0;B<U;B+=2){const et=T?Y+C[B]:C[B],st=T?S+C[B+1]:C[B+1];A(et,st),B===U-2&&(Y=et,S=st)}R==="m"&&(_=Y,tt=S,b=T?"l":"L")}}}return g<=u?[k((g+u)/2),k((x+c)/2)]:[12,12]},M=a=>{const f=i(a),g=f.find(c=>!c.closest("mask"));if(g&&g.getBBox)try{const c=g.getBBox();if(c.width||c.height)return[c.x+c.width/2,c.y+c.height/2]}catch{}const x=f.find(c=>c.closest("mask")),u=g||x;return u?m(u):[12,12]},d=n.map(a=>{const f=r&&a.fill?{...a,...a.fill}:a,g=ct(f),x=at[f.t];if(!x)throw new Error(`Unknown effect ${f.t}`);return{spec:f,gs:g,E:x,len:x.len(f,g.length),o:f.oBadge?M(g[0][0]):f.o}}),y=[...new Set(d.flatMap(a=>a.gs.flat()))],w=Object.fromEntries(y.map(a=>[a,i(a)])),p=Object.fromEntries(y.map(a=>[a,w[a].some(f=>f.getAttribute("opacity")==="0")])),q=d.some(a=>a.E.loop),v=Math.max(...d.map(a=>a.len)),I=new Map;let N=null;const ot=(a,f)=>{if(!N){const g="http://www.w3.org/2000/svg",x=t.ownerDocument,u=x.createElementNS(g,"clipPath");u.setAttribute("id",`kl-clip-${Math.random().toString(36).slice(2,10)}`),u.setAttribute("clipPathUnits","userSpaceOnUse"),N=x.createElementNS(g,"rect");for(const[A,E]of[["x",-6],["y",-6]])N.setAttribute(A,E);u.appendChild(N);let c=t.querySelector("defs");c||(c=x.createElementNS(g,"defs"),t.insertBefore(c,t.firstChild)),c.appendChild(u)}return N.setAttribute("width",a==null?36:k(Math.max(0,a+6))),N.setAttribute("height",f==null?36:k(Math.max(0,f+6))),N.parentNode.getAttribute("id")};function F(a,f){const g={};for(const x of d)x.gs.forEach((u,c)=>{let A=f?{}:x.E.pose(x.spec,a,c,x.gs.length)||{};A.w!=null&&r&&(A={a:A.w,s:.7+.3*A.w});for(const E of u)g[E]=lt(g[E]||{},{...A,o:x.o})});for(const x of y){const u=g[x]||{};for(const c of w[x]){c.setAttribute("transform",it(u)),u.a!=null||p[x]?c.setAttribute("opacity",k($(u.a??0))):c.removeAttribute("opacity"),u.w!=null&&!r?(c.setAttribute("stroke-dasharray",`${k($(u.w))} 2`),c.setAttribute("stroke-opacity",u.w<.01?0:1)):(c.removeAttribute("stroke-dasharray"),c.removeAttribute("stroke-opacity"));const A=u.gx??1,E=u.gy??1,P=Math.abs(A-1)>1e-6||Math.abs(E-1)>1e-6;if(P||I.size)for(const b of h(c)){if(!P&&!I.has(b))continue;I.has(b)||I.set(b,b.getAttribute("d"));const[L,Y]=u.o||[12,12],S=P?rt(I.get(b),A,E,L,Y):I.get(b);b.getAttribute("d")!==S&&b.setAttribute("d",S)}u.clip!=null||u.clipY!=null?c.setAttribute("clip-path",`url(#${ot(u.clip,u.clipY)})`):c.removeAttribute("clip-path")}}}let j=0,V=0,D=!1,H=!1;const W=()=>{o(j),D=!1,F(0,!0)},Z=a=>{const f=a-V;if(q){const g=v;if(!H&&f>=Math.ceil(Math.max(f,1)/g)*g-16){W();return}F(f,!1)}else{if(f>=v){W();return}F(f,!1)}j=s(Z)};return{play(){l||!d.length||D&&q||(o(j),D=!0,V=performance.now(),j=s(Z))},hover(a){H=!!a,H&&this.play()},at(a){a>=v&&!q?F(0,!0):F(a,!1)},get length(){return v},get loops(){return q}}}
function enableIconMotion(attach, effects) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const controllers = new WeakMap();
  const loops = new Set();
  let sequence = 0;

  // A route change can remove a hovered icon without a pointerout event.
  const removals = new MutationObserver(() => {
    for (const svg of loops) if (!svg.isConnected) stop(svg);
  });
  function stop(svg) {
    controllers.get(svg)?.hover(false);
    if (loops.delete(svg) && !loops.size) removals.disconnect();
  }
  reduced.addEventListener('change', () => {
    if (reduced.matches) for (const svg of loops) stop(svg);
  });

  function start(svg) {
    if (reduced.matches) return;
    // The sidebar and reader replace their SVG when toggled.
    let controller = controllers.get(svg);
    if (!controller) {
      const use = svg.querySelector('use[href^="#kubai-"]');
      if (!use) return;
      const id = use.getAttribute('href').slice(1);
      const symbol = document.getElementById(id);
      const effect = effects[id.slice('kubai-'.length)];
      if (!symbol || !effect) return;
      // Each instance needs its own paths and unique mask IDs.
      svg.setAttribute('viewBox', symbol.getAttribute('viewBox'));
      svg.innerHTML = symbol.innerHTML.replaceAll(id + '-', `motion-${++sequence}-`);
      controller = attach(svg, effect);
      controllers.set(svg, controller);
    }
    if (controller.loops) {
      if (!loops.size) removals.observe(document.body, { childList: true, subtree: true });
      loops.add(svg);
    }
    controller.hover(true);
  }

  // Delegate to support controls rendered after navigation or data refresh.
  for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      const control = event.target.closest?.('a, button:enabled, summary, .icon-field');
      if (!control || control.contains(event.relatedTarget)) return;
      const svg = control.querySelector(':scope > svg.kubai-icon');
      if (!svg) return;
      if (type === 'focusin' && event.target.matches(':focus-visible') ||
          type === 'pointerover' && event.pointerType !== 'touch' ||
          type === 'pointerdown' && event.pointerType === 'touch') {
        start(svg);
      } else if (type === 'pointerout' || type === 'focusout' || type === 'pointercancel' ||
                 type === 'pointerup' && event.pointerType === 'touch') {
        stop(svg);
      }
    });
  }
}

enableIconMotion(ut, {"layout-grid":{"t":"keys","on":[["t0"],["t1"],["t2"],["t3"]],"by":true,"stagger":70,"o":[12,12],"s":[0.86,1.03]},"network":{"t":"variable","on":["top","links",["left","right"]],"mode":"cumulative","step":180},"list":{"t":"draw","on":["l0","l1","l2"]},"square-activity":{"t":"draw","on":["pulse"]},"panel-left-close":[{"t":"keys","on":["v"],"x":[-3.5,0.3]},{"t":"keys","on":["chev"],"x":[-1.2,0.2]}],"panel-left-open":[{"t":"from","on":["v"],"x":-4},{"t":"keys","on":["chev"],"x":[1.2,-0.2]}],"rotate-cw":{"t":"rotate","on":"all","deg":360,"dip":0.07},"calendar":{"t":"variable","on":["d0","d1","d2","d3","d4","d5"],"mode":"cumulative","step":110},"search":{"t":"orbit","on":"all","R":0.9},"chevron-left":{"t":"keys","on":"all","x":[-1.6,0.3],"y":[0,0]},"chevron-right":{"t":"keys","on":"all","x":[1.6,-0.3],"y":[0,0]},"chevron-down":{"t":"keys","on":"all","x":[0,0],"y":[1.6,-0.3]},"arrow-left":{"t":"keys","on":"all","x":[-1.6,0.3],"y":[0,0]},"arrow-right":{"t":"keys","on":"all","x":[1.6,-0.3],"y":[0,0]},"arrow-up-right":{"t":"keys","on":"all","x":[1.2,-0.25],"y":[-1.2,0.25]},"arrow-left-right":[{"t":"keys","on":["a1"],"x":[-1.4,0.3]},{"t":"keys","on":["a2"],"x":[1.4,-0.3]}],"plus":{"t":"rotate","on":["plus"],"deg":90,"o":[12,12]},"minus":{"t":"keys","on":["minus"],"o":[12,12],"sx":[0.55],"ms":260},"route":{"t":"draw","on":["path"]},"more-horizontal":{"t":"variable","on":["d0","d1","d2"],"mode":"iterative"},"check":{"t":"draw","on":["check"]},"monitor":{"t":"wiggle","on":["screen"],"o":[12,16],"deg":6,"hz":2.2},"server":{"t":"variable","on":["d0","d1"],"mode":"iterative"},"locate":{"t":"keys","on":["ticks"],"o":[12,12],"s":[0.84,1.04],"ms":320},"copy":[{"t":"keys","on":["front"],"x":[1],"y":[1]},{"t":"keys","on":["back"],"x":[-0.9],"y":[-0.9]}],"table-of-contents":{"t":"draw","on":["titles","pages"]},"download":{"t":"draw","on":["shaft","head"]},"external-link":{"t":"keys","on":["arrow"],"x":[1.2,-0.2],"y":[-1.2,0.2]},"maximize":[{"t":"keys","on":["tl"],"x":[-0.9,0.2],"y":[-0.9,0.2]},{"t":"keys","on":["br"],"x":[0.9,-0.2],"y":[0.9,-0.2]}],"minimize":[{"t":"keys","on":["tl"],"x":[0.9,-0.2],"y":[0.9,-0.2]},{"t":"keys","on":["br"],"x":[-0.9,0.2],"y":[-0.9,0.2]}],"x":{"t":"rotate","on":["x"],"deg":90,"o":[12,12]}});
})();
