'use strict';

function readerStorage(key,value) {
  try {
    if (value===undefined) return sessionStorage.getItem('eo.reader.'+key);
    sessionStorage.setItem('eo.reader.'+key,String(value));
  } catch {}
}

function readerDialog(title,content,signal) {
  const box=document.createElement('dialog');
  box.className='reader-dialog';
  box.innerHTML=`<header><h2>${escape(title)}</h2><button aria-label="关闭" data-close>${kubaiIcon('x')}</button></header>${content}`;
  box.querySelector('[data-close]').onclick=()=>box.close();
  box.onclose=()=>box.remove();
  signal.addEventListener('abort',()=>box.remove(),{once:true});
  document.body.append(box);
  box.showModal();
  return box;
}

function mountArchiveReader(archive,signal) {
  const reading=archive.querySelector('.archive-reading');
  const {study,doc}=reading.dataset;
  const frame=reading.querySelector('.report-frame');
  const header=reading.querySelector('.archive-report');
  const files=reading.querySelector('.archive-attachments');
  const tabs=reading.querySelector('.archive-docs');
  const params=new URLSearchParams(location.search);
  const section=params.get('section') || location.hash.slice(1);
  const memory=JSON.stringify([study,doc]);
  const options={signal};
  let port,current='',timer;
  const buttons=document.createElement('div');
  buttons.className='reader-controls';
  const icons={toc:'table-of-contents',wide:'maximize',download:'download',standalone:'external-link'};
  const icon=key=>kubaiIcon(icons[key]);
  const action=(key,text,title=text)=>`<button type="button" data-reader="${key}" title="${title}" aria-label="${text}">${icons[key]?icon(key):text}</button>`;
  const fullscreen=action('wide','全屏','全屏阅读，Esc 退出');
  const standalone=`/history/${encodeURIComponent(study)}?${new URLSearchParams({doc,reader:'1',...(section?{section}:{})})}`;
  buttons.innerHTML=(frame?`${action('toc','目录')}
    ${action('scripts','启用脚本','仅对可信报告启用本地脚本')}
    <a title="下载 HTML" aria-label="下载 HTML" href="${escape(frame.dataset.src)}?download=1" download>${icon('download')}</a>
    <a title="独立阅读" aria-label="独立阅读" target="_blank" rel="noopener" href="${escape(standalone)}">${icon('standalone')}</a>`:'')+fullscreen;
  const control=key=>buttons.querySelector(`[data-reader="${key}"]`);
  (tabs || header).append(buttons);
  const toast=document.createElement('div');
  toast.className='reader-notice';
  toast.setAttribute('role','status');
  archive.append(toast);
  function notice(message) {
    clearTimeout(timer);
    toast.textContent=message;
    timer=setTimeout(()=>toast.textContent='',3500);
  }
  function wide(active) {
    archive.classList.toggle('reader-wide',active);
    control('wide').innerHTML=kubaiIcon(active?'minimize':'maximize');
    control('wide').title=active?'退出全屏':'全屏';
    control('wide').setAttribute('aria-label',control('wide').title);
    control('wide').setAttribute('aria-pressed',String(active));
  }
  function contents(hidden) {
    archive.classList.toggle('reader-no-toc',hidden);
    control('toc').setAttribute('aria-expanded',String(!hidden));
  }
  function showFiles(active) {
    reading.classList.toggle('reader-files',active);
    if (files) files.hidden=!active;
    tabs?.querySelector('[data-files]')?.setAttribute('aria-pressed',String(active));
    reading.scrollTop=0;
    if (!active) port?.postMessage({action:'restore',top:Number(readerStorage(memory)) || 0});
  }
  function zoom(src,title) {
    const box=readerDialog(title,`<div class="reader-image"><img alt="${escape(title)}"></div><footer>
      <button data-zoom>实际大小</button><a download href="${escape(src)}">下载图片</a></footer>`,signal);
    box.querySelector('img').src=src;
    box.querySelector('[data-zoom]').onclick=e=>{
      e.target.textContent=box.classList.toggle('natural')?'适应窗口':'实际大小';
    };
  }
  function follow(href) {
    let u;
    try {u=new URL(href);} catch {return;}
    if (u.origin!==location.origin || u.username || u.password) return notice('报告只允许跳转到本站页面和本地附件');
    const root='/report/'+encodeURIComponent(study)+'/';
    if (u.pathname.startsWith(root)) {
      let path;
      try { path=decodeURIComponent(u.pathname.slice(root.length)); }
      catch {return notice('文件地址格式错误');}
      if (/\.(html?|md)$/i.test(path)) {
        const query=new URLSearchParams({doc:path});
        if (u.hash) {
          try { query.set('section',decodeURIComponent(u.hash.slice(1))); }
          catch {return notice('章节地址格式错误');}
        }
        u=new URL('/history/'+encodeURIComponent(study)+'?'+query,location.origin);
      } else {
        const asset=[...(files?.querySelectorAll('a')||[])].find(a=>new URL(a.href).searchParams.get('doc')===path);
        if (!asset) return notice('该文件未收录在实验档案中');
        if (/\.(png|jpg|jpeg|gif|svg|webp|avif)$/i.test(path)) return zoom(asset.href,path);
        window.open(asset.href,'_blank','noopener');
        return;
      }
    }
    if (!/^\/(experiments|runs|questions|lineage|roadmap|history)(\/|$)/.test(u.pathname) || u.pathname==='/history/file') {
      return notice('不支持此报告链接');
    }
    const link=document.createElement('a');
    link.href=u;
    archive.append(link);
    link.click();
    link.remove();
  }

  wide(params.get('reader')==='1');
  if (tabs && files) {
    const button=document.createElement('button');
    button.dataset.files='';
    button.textContent='附件 '+files.querySelectorAll('a').length;
    tabs.insertBefore(button,buttons);
    button.onclick=()=>showFiles(true);
    showFiles(false);
    const selected=tabs.querySelector('[aria-current]');
    selected?.addEventListener('click',event=>{
      if (!reading.classList.contains('reader-files')) return;
      event.preventDefault();
      showFiles(false);
    });
  }
  if (files) {
    const grids = files.querySelectorAll('.file-grid');
    const balance = new ResizeObserver(entries=>{
      for (const {target,contentRect} of entries) {
        balanceCardRows(target,contentRect.width<=445?134:200);
      }
    });
    grids.forEach(grid=>balance.observe(grid));
    signal.addEventListener('abort',()=>balance.disconnect(),{once:true});
    files.addEventListener('click',event=>{
      const img=event.target.closest('.file-zoom')?.querySelector('img') || event.target.closest('img');
      if (img) zoom(img.src,img.alt);
    });
  }
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape' && !document.querySelector('dialog[open]')) wide(false);
  },options);
  buttons.addEventListener('click',e=>{
    const key=e.target.closest('button')?.dataset.reader;
    if (key==='wide') wide(!archive.classList.contains('reader-wide'));
    if (key==='toc') {
      contents(!archive.classList.contains('reader-no-toc'));
      readerStorage('toc',Number(archive.classList.contains('reader-no-toc')));
    }
    if (key==='scripts') {
      if (control('scripts').getAttribute('aria-pressed')==='true') {
        port?.close();
        port=null;
        control('scripts').hidden=true;
        frame.src=frame.dataset.src;
        control('scripts').textContent='启用脚本';
        control('scripts').setAttribute('aria-label','启用脚本');
        control('scripts').setAttribute('aria-pressed','false');
        return;
      }
      const box=readerDialog('启用报告脚本',`<p>仅在信任这份报告及其本地脚本时启用。脚本将在隔离窗口中运行，离开报告后自动关闭。</p>
        <footer><button data-cancel>取消</button><button class="rs-primary">仅本次启用</button></footer>`,signal);
      box.querySelector('[data-cancel]').onclick=()=>box.close();
      box.querySelector('.rs-primary').onclick=()=>{
        port.postMessage({action:'enable'});
        control('scripts').textContent='关闭脚本';
        control('scripts').setAttribute('aria-label','关闭脚本');
        control('scripts').setAttribute('aria-pressed','true');
        box.close();
      };
    }
  });
  if (!frame) return;
  reading.classList.add('has-report');
  const body=document.createElement('div');
  body.className='reader-stage';
  const toc=document.createElement('nav');
  toc.className='reader-toc';
  toc.setAttribute('aria-label','报告目录');
  header.after(body);
  body.append(frame,toc);
  control('scripts').hidden=true;
  contents(readerStorage('toc')==='1' || matchMedia('(max-width:1150px)').matches);
  let links=new Map();
  function onMessage({data}) {
    if (data.type==='position' && !reading.classList.contains('reader-files')) {
      if (Number.isFinite(data.top)) readerStorage(memory,data.top);
      if (current!==data.id) {
        links.get(current)?.removeAttribute('aria-current');
        links.get(data.id)?.setAttribute('aria-current','location');
        current=data.id;
      }
    }
    if (data.type==='escape') wide(false);
    if (data.type==='link') follow(data.href);
    if (data.type==='notice') notice(data.text);
    if (data.type==='image') {
      const u=new URL(data.src,location.origin);
      if (u.origin===location.origin && u.pathname.startsWith('/report/'+encodeURIComponent(study)+'/')) {
        zoom(u.href,data.label);
      }
    }
  }
  window.addEventListener('message',event=>{
    if (port || event.source!==frame.contentWindow || event.origin!=='null' || event.data?.type!=='eo-reader' || !event.ports[0] || !Array.isArray(event.data.targets)) return;
    port=event.ports[0];
    port.onmessage=onMessage;
    control('scripts').hidden=!event.data.scripted;
    links=new Map();
    current='';
    toc.innerHTML='<h3>报告目录</h3>';
    for (const {id,label,level} of event.data.targets) {
      if (!level) continue;
      const btn=document.createElement('button');
      btn.textContent=label;
      btn.dataset.level=level;
      btn.onclick=()=>{
        port.postMessage({action:'jump',id});
        if (matchMedia('(max-width:1150px)').matches) contents(true);
      };
      toc.append(btn);
      links.set(id,btn);
    }
    control('toc').hidden=!links.size;
    toc.hidden=!links.size;
    const restore={action:'restore',top:Number(readerStorage(memory)) || 0,id:section};
    port.postMessage(restore);
  },options);
  signal.addEventListener('abort',()=>{port?.close();clearTimeout(timer);},{once:true});
  frame.src=frame.dataset.src;
}
