'use strict';

function chartYScale(points) {
  const ymin = Math.min(0, ...points.map(point => point.y)) * 1.08;
  const ymax = Math.max(0, ...points.map(point => point.y)) * 1.08;
  const range = ymax - ymin || 1;
  return {ymin, range, Y: value => 202 - (value - ymin) / range * 176};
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

function mountRuntime(root, runId, studyId) {
  const $ = id => root.querySelector(`#${id}`);
  const colors = ['var(--accent)', 'var(--steel)', 'var(--sage)'];
  const labels = states;
  const phases = {preparing:'准备数据',loading_model:'加载模型',forward:'前向检查',train:'训练',training:'训练',validation:'验证',final_evaluation:'最终评估',exporting:'保存预测',finished:'已结束'};
  const recordClock = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  });
  let records = [];
  let lastList = '';
  let pendingDetail;
  let selected = runId || '';
  let requested = selected;
  let lastDeleted = null;
  let loading = false;
  let mutating = false;
  let detailRequest = 0;
  let visibilityRevision = 0;
  let pendingRefresh = false;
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
    const response = await fetch(url, {cache:'no-store', signal, ...options});
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || `HTTP ${response.status}`);
    return body;
  }

  function timestamp(record) {
    return finite(record.time) ? `${record.time_label} ${recordClock.format(record.time * 1000)}` : '';
  }

  function recordCounts(items) {
    const summaries = items.filter(item => item.kind === 'campaign').length;
    return [`${items.length - summaries} 次运行`, summaries && `${summaries} 个汇总`].filter(Boolean).join(' · ');
  }

  function runRow(record) {
    const isSelected = record.id === selected;
    const row = el('div', 'run' + (isSelected ? ' selected' : ''));
    row.dataset.runId = record.id;
    const button = el('button', 'run-select');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(isSelected));
    button.append(el('span', 'run-name', record.kind === 'campaign' ? '组合汇总' : record.name), el('span', 'run-id', record.id),
      el('span', 'run-meta', [timestamp(record), labels[record.state] || record.state].filter(Boolean).join(' · ')));
    button.onclick = () => select(record, true);
    const remove = el('button', 'run-delete', '删除');
    remove.type = 'button';
    remove.setAttribute('aria-label', `删除运行记录 ${record.name}`);
    remove.disabled = mutating;
    remove.onclick = () => setVisibility(record, false);
    row.append(button, remove);
    return row;
  }

  function list() {
    $('count').textContent = recordCounts(records);
    const container = $('runs');
    const {scrollLeft, scrollTop} = container;
    const active = document.activeElement;
    const activeRun = container.contains(active) ? active.closest('.run')?.dataset.runId : null;
    const activeSummary = container.contains(active) && active.matches('summary')
      ? active.parentElement.dataset.studyId : null;
    const query = $('search').value.trim().toLowerCase();
    const selector = $('run-state-filter');
    const counts = new Map();
    for (const {state} of records) counts.set(state,(counts.get(state)||0)+1);
    const state = selector.value;
    if (state && !counts.has(state)) counts.set(state,0);
    const options = [...counts].sort(([a],[b])=>Number(b==='RUNNING')-Number(a==='RUNNING'));
    const signature = JSON.stringify(options);
    if (selector.dataset.signature !== signature) {
      selector.dataset.signature = signature;
      selector.replaceChildren(new Option('全部状态',''),...options.map(([key,n])=>new Option((labels[key]||key)+' · '+n,key)));
      selector.value = state;
    }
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

    const groups = new Map();
    for (const record of records) {
      if (state && record.state !== state) continue;
      const name = record.study_name || record.study_id;
      if (query && ![record.name, record.id, record.study_id, name].some(value => value.toLowerCase().includes(query))) continue;
      if (!groups.has(record.study_id)) groups.set(record.study_id, {name, records: []});
      groups.get(record.study_id).records.push(record);
    }
    const rows = document.createDocumentFragment();
    let restoreFocus;
    for (const [id, study] of groups) {
      const isSelected = study.records.some(record => record.id === selected);
      const group = el('details', isSelected ? 'run-group current' : 'run-group');
      group.dataset.studyId = id;
      group.open = filter ? !foldedSearchStudies.has(id) : expandedStudies.has(id);
      const summary = el('summary', 'run-group-heading');
      summary.insertAdjacentHTML('afterbegin', '<svg class="run-chevron" aria-hidden="true"><use href="#kubai-chevron-right"/></svg>');
      summary.append(el('span', 'run-group-name', study.name), el('span', 'run-group-count', recordCounts(study.records)));
      if (activeSummary === id) restoreFocus = summary;
      const children = el('div', 'run-group-records');
      for (const record of study.records) {
        const row = runRow(record);
        if (activeRun === record.id) restoreFocus = row.querySelector(active.classList.contains('run-delete') ? '.run-delete' : '.run-select');
        children.append(row);
      }
      group.append(summary, children);
      rows.append(group);
    }
    if (!groups.size) rows.append(el('p', 'empty', filter ? '没有匹配的运行记录' : '暂无运行记录'));
    container.replaceChildren(rows);
    container.scrollTo(scrollLeft, changed?0:scrollTop);
    restoreFocus?.focus({preventScroll:true});
    $('runtime-undo').hidden = !lastDeleted;
    $('deleted-record').textContent = lastDeleted ? `已删除 ${lastDeleted.name}` : '';
    $('undo-delete').disabled = mutating;
  }

  function svgElement(tag, attrs={}){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v]of Object.entries(attrs))e.setAttribute(k,v);return e;}
  function inspectChart(box, svg, series, X, Y, percent, xmax) {
    const {rows, nearest} = chartSamples(series);
    const guide = svgElement('g', {class:'chart-guide'});
    const tip = el('div','chart-readout');
    tip.setAttribute('role','status');
    tip.hidden = true;
    box.append(tip);
    svg.append(guide);
    svg.setAttribute('tabindex', '0');
    svg.setAttribute('aria-label', svg.getAttribute('aria-label')+'，左右方向键逐步查看，Esc 关闭读数');
    let index = -1;
    function show(next) {
      if (index === next) return;
      index = next;
      const {x,values} = rows[next];
      const cx = X(x);
      guide.replaceChildren(svgElement('line',{x1:cx,x2:cx,y1:26,y2:202}));
      tip.classList.toggle('align-right',cx < 290);
      tip.replaceChildren(el('strong','',`第 ${x} 步`));
      for (const sample of values) {
        const color = colors[sample.index%colors.length];
        guide.append(svgElement('circle',{cx,cy:Y(sample.y),r:4,fill:color}));
        const line = el('div');
        const value = percent ? Number(sample.y.toPrecision(12))+'%' : String(sample.y);
        line.append(el('span','',sample.name),el('b','',value));
        tip.append(line);
      }
      tip.hidden=false;
    }
    function hide() {
      tip.hidden=true;
      guide.replaceChildren();
      index=-1;
    }
    function pointer(event) {
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
      show(nearest((point.x-X(0))/(X(xmax)-X(0))*xmax));
    }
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
    const svg=svgElement('svg',{viewBox:'0 0 560 240',role:'img','aria-label':box.parentElement.querySelector('h3').textContent});
    const xmax=all.reduce((m,p)=>Math.max(m,p.x),1);
    const {ymin, range, Y} = chartYScale(all);
    const axisLabels=Array.from({length:5},(_,i)=>chartAxisLabel(ymin+i*range/4, range/4)+(percent?'%':''));
    const left=Math.max(48,12+8*Math.max(...axisLabels.map(t=>t.length)));
    const X=x=>left+x/xmax*(542-left);
    axisLabels.forEach((label,i)=>{
      const y=Y(ymin+i*range/4);
      svg.append(svgElement('line',{x1:left,y1:y,x2:542,y2:y,class:'grid'}));
      const t=svgElement('text',{x:left-8,y:y+3,'text-anchor':'end'});
      t.textContent=label;
      svg.append(t);
    });
    const ticks=Math.min(4,Math.ceil(xmax));
    for(let i=0;i<=ticks;i++){
      const x=xmax*i/ticks,t=svgElement('text',{x:X(x),y:224,'text-anchor':i===ticks?'end':'middle'});
      t.textContent=Math.round(x);
      svg.append(t);
    }
    const axis=svgElement('text',{x:542,y:238,'text-anchor':'end'});axis.textContent=join?'累计训练步数':'本次运行步数';svg.append(axis);
    if(join){
      svg.append(svgElement('line',{x1:X(join),y1:26,x2:X(join),y2:202,stroke:colors[0],'stroke-dasharray':'5 4'}));
      const label=svgElement('text',{x:Math.min(432,X(join)+4),y:22});label.textContent=`继承于第 ${join} 步`;svg.append(label);
    }
    const legend=el('div','legend');
    series.forEach((s,i)=>{const points=s.points.filter(p=>finite(p.x)&&finite(p.y));if(!points.length)return;svg.append(svgElement('polyline',{points:points.map(p=>`${X(p.x)},${Y(p.y)}`).join(' '),stroke:colors[i%3],class:'trace'}));
      const stride=Math.max(1,Math.ceil(points.length/400));
      points.forEach((p,j)=>{
        if(j%stride===0 || j===points.length-1) svg.append(svgElement('circle',{cx:X(p.x),cy:Y(p.y),r:3,fill:colors[i%3],'fill-opacity':points.length>20?'.12':'.8'}));
      });
      const item=el('span');item.append(el('i','color-'+i),document.createTextNode(s.name));
      const last=points.at(-1);
      item.append(el('b','metric-last',`第 ${last.x} 步 · ${last.y.toFixed(percent?2:4)}${percent?'%':''}`));
      legend.append(item);
    });box.append(svg,legend);
    inspectChart(box,svg,series,X,Y,percent,xmax);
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
    if(hasLoss) cards.push({id:'loss',type:'loss',title:'训练损失',note:'每步记录的优化目标'});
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
    if(hasMemory) cards.push({id:'memory',type:'line',title:'显存记录',wide:true,note:'GiB · PyTorch 当前分配量',
      series:[{source:'telemetry',field:'allocated_gib',label:d.id}]});
    return cards;
  }

  function renderCards(d, grid, context={}) {
    const panels=[];
    const cards=(d.charts||[]).flatMap(card=>card.type==='auto'?discoverCharts(d,context):[card]);
    for(const card of cards){
      const panel=el('article','sheet chart-panel');
      panel.classList.toggle('chart-wide',card.wide);
      panel.dataset.chart=card.id;
      const head=el('div','chart-panel-head');
      const note=card.note||[card.scope||'本次运行',finite(card.step)?`第 ${card.step} 步`:'',d.chart_dataset].filter(Boolean).join(' · ');
      head.append(el('h3','',card.title.replaceAll('{metric}',context.title||'主指标')),el('span','',note));
      const box=el('div','chart');
      panel.append(head,box);
      if(card.points){
        chart(box,[{name:card.title,points:card.points}]);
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
        link.href=`/api/artifacts/${encodeURIComponent(d.id)}/${encodeURIComponent(card.image)}`;
        link.target='_blank';
        link.rel='noopener';
        img.alt=card.title;
        img.onerror=()=>box.replaceChildren(el('div','empty','暂无数据'));
        img.src=link.href;
        link.append(img);
        box.append(link);
      } else if(card.matrix) renderMatrix(box,card.matrix);
      else if(card.type==='test'){
        const points=Array.isArray(d.val)?d.val
          .filter(row=>row.split==='test'&&finite(row.step)&&finite((row.metrics||row)[card.field]))
          .map(row=>({x:row.step,y:(row.metrics||row)[card.field]*(card.unit==='fraction'?100:1)})):[];
        if(points.length>1) chart(box,[{name:'测试集',points}],['fraction','percent'].includes(card.unit));
        if(card.bars?.length) renderBars(box,card);
        if(!box.childElementCount) box.append(el('div','empty','暂无数据'));
      } else if(card.bars?.length) renderBars(box,card);
      else if(card.type==='line'){
        const series=card.series.map(line=>({
          name:line.label.replaceAll('{run}',d.id),
          points:(Array.isArray(d[line.source])?d[line.source]:[]).filter(r=>(!line.split||line.split===r.split)&&finite((r.metrics||r)[line.field]))
            .map(r=>({x:r.step,y:(r.metrics||r)[line.field]*(card.unit==='fraction'?100:1)}))
        }));
        chart(box,series,['fraction','percent'].includes(card.unit));
      } else box.append(el('div','empty','暂无数据'));
      panels.push(panel);
    }
    if(d.charts?.some(card=>card.type==='auto')){
      const missing=['loss','memory'].filter(id=>!cards.some(c=>c.id===id));
      if(missing.length) panels.push(el('small','muted','未采集：'+missing.map(id=>id==='loss'?'训练损失':'显存曲线').join('、')));
    }
    if(!panels.length) panels.push(el('div','empty',d.charts?'暂无已注册图表':'图表配置暂不可用'));
    grid.replaceChildren(...panels);
  }

  function renderSummaries(d) {
    const c=d.config||{}, m=d.monitor||{}, s=d.status||{};
    const evaluationOnly=c.mode==='evaluation';
    const panels=(d.summaries||[]).map(card=>{
      const scope=card.field==='miou_fixed19_absent_zero'?'固定 19 类':card.field==='miou_present_union'?'出现类别的交并比均值':'';
      const title=card.title.replaceAll('{metric}',d.primary_metric||'验证指标')
        .replaceAll('{phase}',evaluationOnly?'评估':d.train?.length?'训练':'采样');
      let note=card.note.replaceAll('{scope}',finite(card.value)?scope:'');
      let value=summaryValue(card,card.value);
      if(card.source==='progress'){
        if(evaluationOnly){
          const total=m.regions_total??c.evaluated_regions;
          if(finite(total)) value=`${m.regions_done??0} / ${total} 区`;
        }else{
          const step=m.step??s.steps??s.step??d.train?.at(-1)?.step??d.val?.at(-1)?.step;
          if(['inspect','witness'].includes(c.mode)) value='不适用';
          else if(finite(step)) value=c.steps?`${step} / ${c.steps}`:`${step} 步`;
        }
        note=note||(m.phase?(phases[m.phase]||labels[String(m.phase).toUpperCase()]||m.phase):'未记录运行阶段');
      }else if(card.source==='memory'){
        value=summaryValue(card,m.allocated_gib??s.peak_allocated_gib);
        const peak=summaryValue(card,m.peak_allocated_gib);
        if(value&&!note) note=finite(m.allocated_gib)?(peak?'最近采样 · 峰值 '+peak:'最近采样'):'历史峰值 · 不代表当前占用';
      }else if(value){
        note=[note,finite(card.epoch)?`第 ${card.epoch} 轮`:'',finite(card.step)?`${card.step} 步`:''].filter(Boolean).join(' · ');
      }
      const panel=el('article','sheet');
      panel.dataset.summary=card.id;
      const number = el('strong',value?'':'missing-value',value||'暂无数据');
      if(value) {
        number.title=card.unit==='B' && finite(card.value) ? card.value+' B' : value;
        if(value.length>8) number.classList.add('long-value');
      }
      panel.append(el('h3','',title),number);
      if(note) panel.append(el('small','',note));
      return panel;
    });
    $('run-summaries').replaceChildren(...panels);
  }

  function updateHeartbeat() {
    const pill = $('subtitle').querySelector('[data-kind=heartbeat] dd');
    if (!pill) return;
    const seconds = Math.max(0,Math.floor(Date.now()/1000-Number(pill.dataset.time)));
    pill.textContent=seconds<3600 ? `${seconds} 秒前` : pill.title;
  }

  function renderBaseline(d) {
    const s=d.status,m=d.monitor,c=d.config;
    const scope = s.scope || c.scope;
    metadata('subtitle', [
      ['mode', '运行模式', c.mode || s.mode || '实验'],
      ['gpu', /nvidia|cuda|geforce|radeon/i.test(c.device || '') ? 'GPU' : '设备', c.device || '设备未记录'],
      ['host', '主机', d.host],
      ['tuning', scope === 'full-finetune' ? '微调方式' : '运行范围', scope || '运行记录'],
      ['heartbeat', '最近心跳', ['RUNNING','STALE'].includes(d.state) && finite(m.heartbeat) ? recordClock.format(m.heartbeat*1000) : null],
    ]);
    const beat = $('subtitle').querySelector('[data-kind=heartbeat] dd');
    if(beat) {
      beat.title=beat.textContent;
      beat.dataset.time=m.heartbeat;
      updateHeartbeat();
    }
    const warning = d.state==='UNCONFIRMED'?'未记录有效心跳，无法确认任务是否仍在运行。':
      d.state==='STALE'?'超过 120 秒没有收到心跳。请检查运行进程和连接。':'';
    $('notice').textContent=[warning, s.error ? `${s.error_type||'错误'} · ${s.error}` : m.error, s.note || m.note || d.note].filter(Boolean).join(' ');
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
        link.href = `/api/artifacts/${encodeURIComponent(d.id)}/${encodeURIComponent(name)}`;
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
  function metadata(id, fields) {
    const pills = fields.filter(([, , value]) => value != null && value !== '').map(([kind, label, value]) => {
      const pill = el('div', 'run-pill');
      pill.dataset.kind = kind;
      pill.append(el('dt', '', label), el('dd', '', value));
      return pill;
    });
    $(id).replaceChildren(...pills);
  }

  function heading(record, text = labels[record.state] || record.state) {
    $('title').textContent = record.kind === 'campaign' ? `${record.name} · 组合汇总` : record.name;
    metadata('record-meta', [
      ['id', record.kind === 'campaign' ? '组合汇总 ID' : '运行 ID', record.id],
      ['study', '所属实验', record.study_id !== record.id ? record.study_name || record.study_id : null],
      ['time', (record.time_label || '记录') + '时间', finite(record.time) ? recordClock.format(record.time * 1000) : null],
    ]);
    $('state').dataset.state = record.state;
    $('state').textContent = text;
    $('state').className = 'badge' + (record.state === 'FAILED' ? ' fail' :
      ['STALE','UNCONFIRMED','TIME_LIMIT','INTERRUPTED','CANCELLED','CANCELED','STOPPED'].includes(record.state) ? ' warn' : '');
    $('run-detail-link').hidden = !record.detail_url;
    if(record.detail_url) $('run-detail-link').href = record.detail_url;
    $('run-archive-link').hidden = !record.archive_url;
    if (record.archive_url) $('run-archive-link').href = record.archive_url;
    $('run-heading').hidden = false;
  }

  function clearDetail(message) {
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
        heading({...record, state:run.state});
        $('notice').textContent = run.error || run.note || '';
        metadata('subtitle', [['host', '主机', run.host || '执行主机未记录']]);
        $('warnings').textContent = (run.warnings||[]).join('；');
        $('campaign').liveMarkup = '';
        $('campaign').innerHTML = campaignView.results([run], false);
        if(run.charts?.length){
          const grid=el('div','chart-layout registered-charts');
          renderCards(run,grid);
          $('campaign').append(el('h3','registered-heading','指标曲线'),grid);
        }
      } else {
        heading({...record, state:data.state});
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
    if (updateURL && location.pathname !== path) history.pushState(null, '', path);
    heading(record);
    clearDetail('正在读取运行详情');
    showTab('metrics');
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
    if (!mounted || loading || mutating) return;
    loading = true;
    const revision = visibilityRevision;
    try {
      const result = await api('/api/runtime');
      if (!mounted || revision !== visibilityRevision) return;
      if (result.warnings?.length) $('connection').textContent = result.warnings.join('；');
      else $('connection').textContent = `列表已同步 ${new Date().toLocaleTimeString('zh-CN', {timeZone:'Asia/Shanghai'})}`;
      // File revisions matter for the active chart, not for the directory DOM.
      const signature = JSON.stringify(result, (key,value)=>key==='revision'?undefined:value);
      const changed = lastList !== signature;
      lastList = signature;
      records = result.records;
      lastDeleted = result.last_deleted;
      const current = records.find(record => record.id === selected);
      const fallback = records.find(record => record.study_id === studyId) || records[0];
      if (current && !$('run-heading').hidden) {
        if (changed || force) list();
        if (force || !rendered || current.kind !== 'baseline' || rendered.state !== current.state ||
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
      if (pendingRefresh) {
        pendingRefresh = false;
        void refresh();
      }
    }
  }

  async function setVisibility(record, visible) {
    if (mutating) return;
    mutating = true;
    visibilityRevision += 1;
    $('undo-delete').disabled = true;
    let saved = false;
    try {
      await api(`/api/runtime/${encodeURIComponent(record.id)}/visibility`, {
        method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({visible}),
      });
      if (!mounted) return;
      saved = true;
      if (visible) {
        selected = record.id;
        requested = selected;
        history.replaceState(null, '', `/runs/${encodeURIComponent(record.id)}`);
        $('run-heading').hidden = true;
      } else if (record.id === selected) {
        selected = '';
        requested = '';
        history.replaceState(null, '', '/runs');
      }
    } catch (error) {
      if (mounted) $('connection').textContent = `无法${visible ? '撤销删除' : '删除记录'}（${error.message}）`;
    } finally {
      mutating = false;
      $('undo-delete').disabled = false;
    }
    if (saved) {
      if (loading) {
        // Allow the next refresh to run only after the in-flight list request settles.
        pendingRefresh = true;
      } else {
        await refresh();
      }
    }
  }

  $('refresh').onclick = () => refresh(true);
  $('search').oninput = list;
  $('run-state-filter').onchange = list;
  $('locate-run').onclick = ()=>{
    const record = records.find(r=>r.id===selected);
    if (!record) return;
    $('search').value = '';
    $('run-state-filter').value = '';
    list();
    const row = $('runs').querySelector('.run.selected');
    if (!row) return;
    row.closest('details').open = true;
    expandedStudies.add(record.study_id);
    const box = $('runs');
    box.scrollTop += row.getBoundingClientRect().top-box.getBoundingClientRect().top-(box.clientHeight-row.offsetHeight)/2;
    row.querySelector('.run-select').focus({preventScroll:true});
  };
  $('undo-delete').onclick = () => lastDeleted && setVisibility(lastDeleted, true);
  function showTab(tab) {
    root.querySelectorAll('[data-tab]').forEach(button => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    root.querySelectorAll('.tab-panel').forEach(panel => {panel.hidden = panel.id !== tab;});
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
    clearInterval(timer);
  };
}

// Generated Kubai icon motion
;(() => {
const O=Math.PI*2,$=(t,e=0,n=1)=>Math.min(n,Math.max(e,t)),k=t=>+t.toFixed(3);function X(t,e=1.8,n=.42){if(t<=0)return 0;const s=O*e,o=s*Math.sqrt(1-n*n),r=Math.atan(o/(n*s))/o,l=Math.exp(-n*s*r)*Math.sin(o*r);return Math.exp(-n*s*t)*Math.sin(o*t)/l}function J(t,e=2.2,n=.55){if(t<=0)return 1;const s=O*e,o=s*Math.sqrt(1-n*n);return Math.exp(-n*s*t)*(Math.cos(o*t)+n*s/o*Math.sin(o*t))}const G=t=>1-Math.pow(1-$(t),3),z=t=>(t=$(t),t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2);function rt(t,e=1,n=1,s=12,o=12){const r=t.match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)||[],l={m:2,l:2,h:1,v:1,c:6,s:4,q:4,t:2,a:7,z:0},i=(y,w)=>k(w?y*e:s+(y-s)*e),h=(y,w)=>k(w?y*n:o+(y-o)*n);let m="",M="",d=0;for(;d<r.length;){if(/[a-z]/i.test(r[d])&&(M=r[d++],m+=M,!l[M.toLowerCase()]))continue;const y=M.toLowerCase(),w=M!==M.toUpperCase(),p=r.slice(d,d+l[y]).map(Number);d+=l[y];let q;y==="h"?q=[i(p[0],w)]:y==="v"?q=[h(p[0],w)]:y==="a"?q=[k(Math.abs(p[0]*e)),k(Math.abs(p[1]*n)),p[2],p[3],e*n<0?1-p[4]:p[4],i(p[5],w),h(p[6],w)]:q=p.map((v,I)=>I%2?h(v,w):i(v,w)),m+=(/[a-z]$/i.test(m)?"":" ")+q.join(" ")}return m}const K={x:0,y:0,r:0,s:1,sx:1,sy:1,gx:1,gy:1,a:1,w:1},nt=150,Q=.42,at={bounce:{len:(t,e)=>720+(t.by?(e-1)*(t.stagger??90):0),pose(t,e,n){const s=(e-(t.by?n*(t.stagger??90):0))/1e3,o=t.amp??1.6,r=X(s-.07,1.9,.45),l=s>0&&s<.07?Math.sin(Math.PI*s/.07):0,i=X(s-.07,3.8,.5);return{y:t.dir==="down"?o*r:-o*Math.max(r,-.35),sy:1-.07*l+.03*Math.max(i,-.6),sx:1+.04*l}}},beat:{len:()=>760,pose(t,e){const n=o=>{const r=(e-o)/200;return r>0&&r<1?Math.sin(Math.PI*r)**2:0},s=X((e-420)/1e3,3,.5);return{s:1+(t.amp??.12)*n(0)+(t.amp??.12)*.7*n(240)+.015*Math.max(0,s)}}},wiggle:{len:t=>1e3+(t.delay??0),pose(t,e){const n=(e-(t.delay??0))/1e3;if(n<=0)return{};const s=t.hz??3,o=Math.exp(-n*3.6)*$(n/.05);return{r:(t.deg??10)*o*Math.sin(O*s*n)}}},shake:{len:t=>t.ms??520,pose(t,e){const n=t.ms??520,s=e/n;return{x:(t.x??.7)*Math.sin(O*7*s)*Math.sin(Math.PI*$(s))}}},rotate:{len:t=>Math.abs(t.deg??360)>=180?1050:820,pose(t,e){const n=e/1e3,s=t.deg??360,o=Math.abs(s)>=180,r=o?1050:820,l={r:s*(1-J(n,o?1.25:1.9,o?.62:.5))};return t.dip&&(l.s=1-t.dip*$(e/50)*$((r-e)/260)),l}},flip:{len:t=>820*(t.turns??1),pose(t,e){const n=820*(t.turns??1);return{sx:Math.cos(O*(t.turns??1)*z(e/n))}}},orbit:{len:t=>700*(t.turns??1),pose(t,e){const n=700*(t.turns??1),s=O*(t.turns??1)*z(e/n),o=t.R??.9;return{x:o*Math.sin(s),y:o*(Math.cos(s)-1)*.9}}},draw:{len:(t,e)=>380+(e-1)*(t.stagger??150)+40,pose(t,e,n){const s=(e-n*(t.stagger??150))/380;return{w:G(s)}}},variable:{loop:!0,len:(t,e)=>120+e*(t.step??160)+460,pose(t,e,n,s){const o=t.step??160,r=120+s*o+460,l=e%r,i=.25,h=y=>$(y/120);if(l<120)return{a:1-(1-i)*h(l)};const m=l-120-n*o;if(t.mode!=="iterative")return{a:m<0?i:i+(1-i)*h(m)};const M=m<0?0:m<o*1.5?h(m):1-h(m-o*1.5),d=r-140;return{a:i+(1-i)*Math.max(M,l>d?h(l-d):0)}}},from:{len:(t,e)=>760+(t.delay??0)+(t.by?(e-1)*(t.stagger??80):0),pose(t,e,n){const s=(e-(t.delay??0)-(t.by?n*(t.stagger??80):0))/1e3,o=J(Math.max(s,0),t.hz??2.2,t.z??.55),r={};for(const l of["x","y","r","s","sx","sy","gx","gy"])t[l]!=null&&(r[l]=K[l]+(t[l]-K[l])*o);return t.a!=null&&(r.a=t.a+(1-t.a)*G(s/.18)),r}},keys:{len(t){return t.ms?t.ms+Q*1e3:190+(Math.max(1,...["x","y","r","s","sx","sy","gx","gy","a"].map(n=>Array.isArray(t[n])?t[n].length:0))-1)*nt+Q*1e3+(t.by?70:0)},pose(t,e,n){const s=["x","y","r","s","sx","sy","gx","gy","a"].filter(i=>t[i]!=null),o=Math.max(1,...s.map(i=>[].concat(t[i]).length));e-=t.by?n*(t.stagger??70):0;const r={},l=t.ms?t.ms:190+(o-1)*nt;for(const i of s){const h=[].concat(t[i]),m=K[i],M=i==="a"&&t.ghost?0:m,d=[M,...h],y=h[h.length-1];if(e<=0){r[i]=M;continue}if(e<l){const w=l/h.length,p=Math.min(h.length-1,Math.floor(e/w)),q=(e-p*w)/w;r[i]=d[p]+(d[p+1]-d[p])*(p===0?G(q):z(q))}else r[i]=i==="a"?y+(M-y)*G((e-l)/(Q*600)):m+(y-m)*J((e-l)/1e3)}return r}},turn:{loop:!0,len:t=>t.ms??1100,pose(t,e,n){const s=t.ms??1100,o=Math.PI/180,r=t.at[n],l=r+t.step*(e%s/s),[i,h]=t.edge??[70,90],m=Math.abs((l+540)%360-180);return{gx:Math.sin(l*o)/Math.sin(r*o),a:1-$((m-i)/(h-i))}}},leaf:{len:(t,e)=>(t.ms??560)+(e-1)*(t.stagger??200),pose(t,e,n){const s=(e-n*(t.stagger??200))/(t.ms??560);return s<=0||s>=1?{a:0}:{[t.axis==="y"?"gy":"gx"]:Math.cos(Math.PI*z(s)),a:1}}},scan:{len:t=>2*(t.ms??460)+(t.hold??200)+120,pose(t,e,n){const s=t.ms??460,o=t.hold??200,r=90,l=t.axis==="y",i=(l?t.y0:t.x0)??3,h=(l?t.y1:t.x1)??21,m=e>=s+o,M=m?(e-s-o)/s:e/s,d=e<s?h+(i-h)*z(M):m?i+(h-i)*z(M):i;if(n>0)return l?{clipY:d}:{clip:d};const y=m?$((e-s-o)/r)*(1-$((e-2*s-o)/120)):$(e/60)*(1-$((e-s+r)/r));return{[l?"y":"x"]:d-12,a:y}}}},lt=(t,e)=>({x:(t.x??0)+(e.x??0),y:(t.y??0)+(e.y??0),r:(t.r??0)+(e.r??0),s:(t.s??1)*(e.s??1),sx:(t.sx??1)*(e.sx??1),sy:(t.sy??1)*(e.sy??1),a:t.a==null?e.a:e.a==null?t.a:t.a*e.a,w:t.w==null?e.w:e.w==null?t.w:Math.min(t.w,e.w),gx:t.gx==null?e.gx:e.gx==null?t.gx:t.gx*e.gx,gy:t.gy==null?e.gy:e.gy==null?t.gy:t.gy*e.gy,clip:t.clip==null?e.clip:e.clip==null?t.clip:Math.min(t.clip,e.clip),clipY:t.clipY==null?e.clipY:e.clipY==null?t.clipY:Math.min(t.clipY,e.clipY),o:e.o??t.o});function it(t){const[e,n]=t.o||[12,12],s=t.s??1,o=s*(t.sx??1),r=s*(t.sy??1);return`translate(${k((t.x??0)+e)} ${k((t.y??0)+n)}) rotate(${k(t.r??0)}) scale(${k(o)} ${k(r)}) translate(${-e} ${-n})`}function ct(t){if(t.on==="all"||!t.on)return[["all"]];const e=t.on.map(n=>[].concat(n));return t.by||["draw","variable","turn","leaf","scan"].includes(t.t)?e:[e.flat()]}function ut(t,e){const n=[].concat(e||[]),s=globalThis.requestAnimationFrame||(a=>setTimeout(()=>a(performance.now()),16)),o=globalThis.cancelAnimationFrame||clearTimeout,r=t.getAttribute("data-variant")==="fill";let l=!1;try{l=matchMedia("(prefers-reduced-motion: reduce)").matches}catch{}const i=a=>[...t.querySelectorAll(`[data-l="${a}"]`)],h=a=>a.tagName==="path"?[a]:[...a.querySelectorAll("path")],m=a=>{const f={m:2,l:2,h:1,v:1,c:6,s:4,q:4,t:2,a:7,z:0};let g=1/0,x=1/0,u=-1/0,c=-1/0;const A=(E,P)=>{E<g&&(g=E),E>u&&(u=E),P<x&&(x=P),P>c&&(c=P)};for(const E of h(a)){const P=(E.getAttribute("d")||"").match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)||[];let b="",L=0,Y=0,S=0,_=0,tt=0;for(;L<P.length;){if(/[a-z]/i.test(P[L])&&(b=P[L++],b.toLowerCase()==="z")){Y=_,S=tt;continue}const R=b.toLowerCase(),T=b!==b.toUpperCase(),U=f[R];if(!U)break;const C=P.slice(L,L+U).map(Number);if(L+=U,R==="h")Y=T?Y+C[0]:C[0],A(Y,S);else if(R==="v")S=T?S+C[0]:C[0],A(Y,S);else if(R==="a")Y=T?Y+C[5]:C[5],S=T?S+C[6]:C[6],A(Y,S);else{for(let B=0;B<U;B+=2){const et=T?Y+C[B]:C[B],st=T?S+C[B+1]:C[B+1];A(et,st),B===U-2&&(Y=et,S=st)}R==="m"&&(_=Y,tt=S,b=T?"l":"L")}}}return g<=u?[k((g+u)/2),k((x+c)/2)]:[12,12]},M=a=>{const f=i(a),g=f.find(c=>!c.closest("mask"));if(g&&g.getBBox)try{const c=g.getBBox();if(c.width||c.height)return[c.x+c.width/2,c.y+c.height/2]}catch{}const x=f.find(c=>c.closest("mask")),u=g||x;return u?m(u):[12,12]},d=n.map(a=>{const f=r&&a.fill?{...a,...a.fill}:a,g=ct(f),x=at[f.t];if(!x)throw new Error(`Unknown effect ${f.t}`);return{spec:f,gs:g,E:x,len:x.len(f,g.length),o:f.oBadge?M(g[0][0]):f.o}}),y=[...new Set(d.flatMap(a=>a.gs.flat()))],w=Object.fromEntries(y.map(a=>[a,i(a)])),p=Object.fromEntries(y.map(a=>[a,w[a].some(f=>f.getAttribute("opacity")==="0")])),q=d.some(a=>a.E.loop),v=Math.max(...d.map(a=>a.len)),I=new Map;let N=null;const ot=(a,f)=>{if(!N){const g="http://www.w3.org/2000/svg",x=t.ownerDocument,u=x.createElementNS(g,"clipPath");u.setAttribute("id",`kl-clip-${Math.random().toString(36).slice(2,10)}`),u.setAttribute("clipPathUnits","userSpaceOnUse"),N=x.createElementNS(g,"rect");for(const[A,E]of[["x",-6],["y",-6]])N.setAttribute(A,E);u.appendChild(N);let c=t.querySelector("defs");c||(c=x.createElementNS(g,"defs"),t.insertBefore(c,t.firstChild)),c.appendChild(u)}return N.setAttribute("width",a==null?36:k(Math.max(0,a+6))),N.setAttribute("height",f==null?36:k(Math.max(0,f+6))),N.parentNode.getAttribute("id")};function F(a,f){const g={};for(const x of d)x.gs.forEach((u,c)=>{let A=f?{}:x.E.pose(x.spec,a,c,x.gs.length)||{};A.w!=null&&r&&(A={a:A.w,s:.7+.3*A.w});for(const E of u)g[E]=lt(g[E]||{},{...A,o:x.o})});for(const x of y){const u=g[x]||{};for(const c of w[x]){c.setAttribute("transform",it(u)),u.a!=null||p[x]?c.setAttribute("opacity",k($(u.a??0))):c.removeAttribute("opacity"),u.w!=null&&!r?(c.setAttribute("stroke-dasharray",`${k($(u.w))} 2`),c.setAttribute("stroke-opacity",u.w<.01?0:1)):(c.removeAttribute("stroke-dasharray"),c.removeAttribute("stroke-opacity"));const A=u.gx??1,E=u.gy??1,P=Math.abs(A-1)>1e-6||Math.abs(E-1)>1e-6;if(P||I.size)for(const b of h(c)){if(!P&&!I.has(b))continue;I.has(b)||I.set(b,b.getAttribute("d"));const[L,Y]=u.o||[12,12],S=P?rt(I.get(b),A,E,L,Y):I.get(b);b.getAttribute("d")!==S&&b.setAttribute("d",S)}u.clip!=null||u.clipY!=null?c.setAttribute("clip-path",`url(#${ot(u.clip,u.clipY)})`):c.removeAttribute("clip-path")}}}let j=0,V=0,D=!1,H=!1;const W=()=>{o(j),D=!1,F(0,!0)},Z=a=>{const f=a-V;if(q){const g=v;if(!H&&f>=Math.ceil(Math.max(f,1)/g)*g-16){W();return}F(f,!1)}else{if(f>=v){W();return}F(f,!1)}j=s(Z)};return{play(){l||!d.length||D&&q||(o(j),D=!0,V=performance.now(),j=s(Z))},hover(a){H=!!a,H&&this.play()},at(a){a>=v&&!q?F(0,!0):F(a,!1)},get length(){return v},get loops(){return q}}}
function enableIconMotion(attach, effects) {
  const controls = new WeakMap();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let sequence = 0;

  function start(control) {
    if (reduced.matches) return;
    let controller = controls.get(control);
    if (!controller) {
      const use = control.querySelector('use[href^="#kubai-"]');
      if (!use) return;
      const id = use.getAttribute('href').slice(1);
      const symbol = document.getElementById(id);
      const effect = effects[id.slice('kubai-'.length)];
      if (!symbol || !effect) return;
      const svg = use.ownerSVGElement;
      svg.setAttribute('viewBox', symbol.getAttribute('viewBox'));
      svg.innerHTML = symbol.innerHTML.replaceAll(id + '-', `motion-${++sequence}-`);
      controller = attach(svg, effect);
      controls.set(control, controller);
    }
    controller.hover(true);
  }

  // Delegate so controls rendered after a route change work on first interaction.
  for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      const control = event.target.closest?.('a, button, summary');
      if (!control || control.contains(event.relatedTarget)) return;
      if (type === 'focusin' && control.matches(':focus-visible') ||
          type === 'pointerover' && event.pointerType !== 'touch' ||
          type === 'pointerdown' && event.pointerType === 'touch') {
        start(control);
      } else if (type === 'pointerout' || type === 'focusout' || type === 'pointercancel' ||
                 type === 'pointerup' && event.pointerType === 'touch') {
        controls.get(control)?.hover(false);
      }
    });
  }
}

enableIconMotion(ut, {"network":{"t":"variable","on":["top","links",["left","right"]],"mode":"cumulative","step":180},"square-activity":{"t":"draw","on":["pulse"]},"clock":{"t":"rotate","on":["min"],"deg":360,"o":[12,12]},"list":{"t":"draw","on":["l0","l1","l2"]},"archive":{"t":"keys","on":["lid"],"y":[-1.6,0.3],"ms":300},"plus":{"t":"rotate","on":["plus"],"deg":90,"o":[12,12]},"minus":{"t":"keys","on":["minus"],"o":[12,12],"sx":[0.55],"ms":260},"arrow-right":{"t":"keys","on":"all","x":[1.6,-0.3],"y":[0,0]},"arrow-up-right":{"t":"keys","on":"all","x":[1.2,-0.25],"y":[-1.2,0.25]},"arrow-down":{"t":"keys","on":"all","x":[0,0],"y":[1.6,-0.3]},"chevron-right":{"t":"keys","on":"all","x":[1.6,-0.3],"y":[0,0]}});
})();
