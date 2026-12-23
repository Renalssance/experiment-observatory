'use strict';
// Keep shareable routes inside the GitHub Pages project, including reloads.
const demoSite = (() => {
  const base = new URL('./', location.href);
  const logical = href => {
    const u = new URL(href, base);
    if (u.origin === base.origin && u.pathname === base.pathname) {
      u.pathname = u.searchParams.get('page') || '/';
      u.searchParams.delete('page');
    }
    return u;
  };
  const physical = route => {
    const u = new URL(route, location.origin);
    const target = new URL(base);
    if (u.pathname !== '/') target.search = '?page=' + u.pathname;
    for (const [k,v] of u.searchParams) if (k !== 'page') target.searchParams.append(k,v);
    target.hash = u.hash;
    return target.href;
  };
  function mountLinks(el) {
    if (!(el instanceof Element)) return;
    const fix = a => {
      const href = a.getAttribute('href');
      if (href && /^\/(?:$|lineage|roadmap|runs|questions|experiments|history)/.test(href)) a.href = physical(href);
    };
    if (el.matches('a')) fix(el);
    el.querySelectorAll('a[href^="/"]').forEach(fix);
  }
  mountLinks(document.body);
  new MutationObserver(changes => {
    for (const change of changes) {
      if (change.type === 'attributes') mountLinks(change.target);
      else change.addedNodes.forEach(mountLinks);
    }
  }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});

  const start = Date.now();
  const ready = fetch('./mock.json').then(async response => {
    if (!response.ok) throw Error('模拟数据加载失败，请刷新页面');
    const {data,assets,today} = await response.json();
    const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(start);
    const shift = Date.parse(day) - Date.parse(today);
    const output = JSON.parse(JSON.stringify(data), (k,v) => {
      if (typeof v === 'number' && /^(time|modified|started|finished|heartbeat|\w+_at)$/.test(k) && v>1e9) return v+shift/1000;
      if (typeof v !== 'string') return v;
      if (/^\d{4}-\d\d-\d\d$/.test(v)) return new Date(Date.parse(v)+shift).toISOString().slice(0,10);
      if (assets[v]) return './'+assets[v];
      if (k==='html') return v.replace(/\/history\/file\?[^"]+/g,raw=>'./'+assets[raw.replaceAll('&amp;','&')]);
      return v;
    });
    for (const rec of output['/api/runtime'].records) {
      if (rec.state==='RUNNING') rec.time=start/1000-output[rec.data_url].monitor.step*.6;
    }
    return output;
  });
  // Replay synthetic training locally. No telemetry or experiment data is sent.
  function update(data) {
    const tick = Math.floor((Date.now()-start)/4000);
    for (const rec of data['/api/runtime'].records) {
      if (rec.state!=='RUNNING') continue;
      const run = data[rec.data_url];
      const field = run.summaries[0].field;
      run.monitor.heartbeat = Date.now()/1000;
      run.monitor.started = rec.time;
      const n = tick%400;
      const offset = rec.study_id==='cosine' ? 3700 : 5600;
      while (run.val.at(-1).step>offset+10*n) {run.val.pop();run.train.pop();}
      while (run.val.at(-1).step<offset+10*n) {
        const step=run.val.at(-1).step+10;
        const end=rec.study_id==='cosine' ? 94.2 : 90.4;
        const score=end-30*(Math.exp(-step/2000)-Math.exp(-5))+.23*Math.sin(step*.37);
        run.val.push({step,metrics:{[field]:+score.toFixed(2)}});
        run.train.push({step,loss:+(1.75*Math.exp(-step/2500)+.14+.02*Math.sin(step)).toFixed(4)});
      }
      const {step,metrics}=run.val.at(-1);
      const value=metrics[field];
      rec.revision=['mock-'+tick];
      run.monitor.step=step;
      Object.assign(run.status,{step,validation:metrics});
      Object.assign(run.evaluations[0],{step,metrics});
      for (const s of run.summaries) {
        if (s.source==='validation') Object.assign(s,{value,step});
        if (s.source==='train') s.value=run.train.at(-1).loss;
      }
      const detail=data['/api/experiments/'+rec.study_id];
      Object.assign(detail.runs[0],{validation:metrics,evaluation_step:step});
      for (const item of [detail,data['/api/experiments'].studies[rec.study_id]]) {
        item.metric=value;
        if (item.metric_source) item.metric_source.step=step;
        if (item.observations?.length) Object.assign(item.observations[0],{step,value});
      }
    }
  }
  return {
    current:()=>logical(location.href),logical,
    pushState:(s,t,u)=>history.pushState(s,t,physical(u)),
    replaceState:(s,t,u)=>history.replaceState(s,t,physical(u)),
    async fetch(url,options) {
      const data=await ready;
      options?.signal?.throwIfAborted();
      const u=new URL(url,base);
      const key=u.pathname==='/api/history' ? u.pathname+'?study='+u.searchParams.get('study') : u.pathname;
      update(data);
      if (!Object.hasOwn(data,key)) return Response.json({error:{message:'未找到该演示记录'}},{status:404});
      return Response.json(data[key]);
    }
  };
})();
