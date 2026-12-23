'use strict';

// Runs only inside the opaque-origin report frame. Never share the host DOM or credentials.
(() => {
  const nonce = document.currentScript.nonce;
  const raw = document.querySelector('template').content.textContent;
  const bytes = Uint8Array.from(atob(raw), c=>c.charCodeAt(0));
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes),'text/html');
  const base = new URL(location.href);
  const root = base.pathname.split('/').slice(0,3).join('/')+'/';
  const local = href=>{
    try {
      const u=new URL(href,base);
      return u.origin===base.origin && u.pathname.startsWith(root) && !u.username && !u.password ? u.href : '';
    } catch { return ''; }
  };
  const channel = new MessageChannel();
  const send = data=>channel.port1.postMessage(data);
  const scripts=[];
  // Drop active contexts and browser-controlled navigation before importing a single node.
  doc.querySelectorAll('base,meta,iframe,frame,object,embed,portal,template,noscript,animate,set,animateTransform,animateMotion').forEach(el=>el.remove());
  for (const el of doc.querySelectorAll('*')) {
    const tag=el.localName;
    if (tag==='link' && el.rel!=='stylesheet') { el.remove(); continue; }
    for (const attr of [...el.attributes]) {
      const key=attr.localName.toLowerCase();
      if (/^on/.test(key) || ['srcset','ping','nonce','action','formaction','target','download','autofocus','srcdoc','autoplay','background'].includes(key)) {
        el.removeAttributeNode(attr);
      } else if ((key==='src'||key==='href') && tag!=='a' && !attr.value.startsWith('#')) {
        if (tag==='img' && /^data:image\//i.test(attr.value)) continue;
        const url=local(attr.value);
        if (url) attr.value=url;
        else el.removeAttributeNode(attr);
      }
    }
    if (tag==='a') {
      const href=el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      el.removeAttribute('xlink:href');
      el.setAttribute('data-reader-link',href);
      el.setAttribute('href','#');
    }
    if (tag==='script' && !/^application\/(json|ld\+json)$/i.test(el.type||'')) {
      const src=el.getAttribute('src');
      if (src || el.textContent.trim()) scripts.push({src,code:el.textContent,type:el.type,id:el.id});
      el.remove();
    }
  }
  const fallback=document.createElement('style');
  fallback.textContent=`
    :where(html) { color:#263f5b; background:#fff; font:15px/1.75 "Segoe UI","Microsoft YaHei",sans-serif; scroll-padding-top:20px; }
    :where(body) { margin:0; padding:clamp(16px,3vw,36px); overflow-wrap:anywhere; }
    :where(h1,h2,h3) { color:#152f52; line-height:1.4; margin:1em 0 .6em; }
    :where(h1:first-child,h2:first-child) { margin-top:0; }
    :where(a) { color:#1459a8; text-underline-offset:3px; }
    :where(table) { border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums; }
    :where(th,td) { padding:8px 12px; border-bottom:1px solid #e3eaf2; text-align:left; }
    :where(th) { background:#fff; font-weight:700; }
    :where(pre) { background:#f5f8fc; padding:16px; border-radius:10px; overflow:auto; }
    :where(img,svg,video) { max-width:100%; }
    :where(img) { height:auto; cursor:zoom-in; }
    :where(summary,button) { cursor:pointer; }
    .eo-table { max-width:100%; overflow:auto; }
    .eo-copy { display:block; margin:0 0 4px auto; color:#1459a8; border:0; background:white; }
    * { scrollbar-color:#c9d5e4 transparent; scrollbar-width:thin; }
  `;
  document.head.append(fallback,...doc.head.childNodes);
  for (const el of [doc.documentElement,doc.body]) {
    const target=el===doc.body?document.body:document.documentElement;
    for (const a of el.attributes) target.setAttribute(a.name,a.value);
  }
  document.body.replaceChildren(...doc.body.childNodes);
  for (const table of document.querySelectorAll('table')) {
    const box=document.createElement('div');
    box.className='eo-table';
    table.before(box);
    box.append(table);
  }
  for (const pre of document.querySelectorAll('pre')) {
    const copy=document.createElement('button');
    copy.type='button'; copy.className='eo-copy'; copy.textContent='复制代码';
    pre.before(copy);
    copy.onclick=()=>{
      const r=document.createRange();
      r.selectNodeContents(pre);
      getSelection().removeAllRanges(); getSelection().addRange(r);
      copy.textContent=document.execCommand('copy')?'已复制':'已选中，请按 Ctrl+C';
      setTimeout(()=>copy.textContent='复制代码',1800);
    };
  }

  const targets=[], headings=[];
  for (const el of document.querySelectorAll('h1,h2,h3,img,figure[id]')) {
    const heading=/^H[123]$/.test(el.tagName);
    const owner=heading && el.parentElement?.matches('section[id],article[id]') && !el.id && el.parentElement.querySelector('h1,h2,h3')===el ? el.parentElement : el;
    if (!owner.id) owner.id='eo-'+(heading?'section':'figure')+'-'+(targets.length+1);
    const label=heading ? el.textContent : el.alt || el.querySelector('figcaption')?.textContent || '图件 '+(targets.length+1);
    targets.push({id:owner.id,label:label.trim().slice(0,120),level:heading?Number(el.tagName[1]):0});
    if (heading) headings.push({el,id:owner.id});
  }
  function jump(id) {
    const el=document.getElementById(id);
    if (!el) return send({type:'notice',text:'未找到该章节或图件'});
    for (let parent=el.parentElement; parent; parent=parent.parentElement) {
      if (parent.localName==='details') parent.open=true;
    }
    el.scrollIntoView({block:'start'});
    reportPosition();
  }
  function reportPosition() {
    const active=headings.filter(h=>h.el.getBoundingClientRect().top<=65).at(-1) || headings[0];
    send({type:'position',top:scrollY,id:active?.id});
  }
  let pending=false;
  addEventListener('scroll',()=>{
    if (pending) return;
    pending=true;
    requestAnimationFrame(()=>{ pending=false; reportPosition(); });
  },{passive:true});
  document.addEventListener('click',event=>{
    const a=event.target.closest('a');
    if (a) {
      event.preventDefault();
      if (!event.isTrusted) return;
      const href=a.dataset.readerLink || a.getAttribute('href');
      if (!href) return;
      let u;
      try { u=new URL(href,base); } catch { return; }
      if (u.origin===base.origin && u.pathname===base.pathname && u.hash) {
        try { jump(decodeURIComponent(u.hash.slice(1))); } catch { send({type:'notice',text:'章节地址格式错误'}); }
      } else send({type:'link',href:u.href});
    } else if (event.isTrusted && event.target.matches('img')) {
      const img=event.target;
      const src=img.currentSrc || img.src;
      if (src.startsWith('data:image/')) {
        const box=document.createElement('dialog');
        const full=document.createElement('img');
        full.src=src;
        full.alt=img.alt;
        full.style.cssText='display:block;max-width:85vw;max-height:80vh;cursor:zoom-out';
        box.append(full);
        box.onclick=()=>box.close();
        box.onclose=()=>box.remove();
        document.body.append(box);
        box.showModal();
      } else send({type:'image',src,id:img.id,label:img.alt || '报告图件'});
    }
  },true);
  document.addEventListener('keydown',e=>{ if (e.key==='Escape') send({type:'escape'}); });
  document.addEventListener('submit',e=>e.preventDefault());
  let enabled=false;
  async function enable() {
    if (enabled) return;
    enabled=true;
    for (const item of scripts) {
      const script=document.createElement('script');
      script.nonce=nonce;
      if (item.type) script.type=item.type;
      if (item.id) script.id=item.id;
      if (item.src) {
        script.src=item.src;
        const loaded=new Promise(resolve=>{script.onload=resolve;script.onerror=()=>{send({type:'notice',text:'无法加载本地脚本'});resolve();};});
        document.body.append(script);
        await loaded;
      } else {
        script.textContent=item.code;
        document.body.append(script);
      }
    }
    document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
    window.dispatchEvent(new Event('load'));
  }
  channel.port1.onmessage=({data})=>{
    if (data.action==='jump') jump(data.id);
    if (data.action==='restore') {
      if (data.id) jump(data.id);
      else scrollTo(0,data.top);
      reportPosition();
    }
    if (data.action==='enable') void enable();
  };
  const connect=()=>window.parent.postMessage({type:'eo-reader',targets,scripted:!!scripts.length},base.origin,[channel.port2]);
  if (document.readyState==='complete') connect();
  else window.addEventListener('load',connect,{once:true});
})();
