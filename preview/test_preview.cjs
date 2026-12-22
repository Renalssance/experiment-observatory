const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const script = ['research.js','preview.js'].map(file=>readFileSync(join(__dirname,file),'utf8')).join('\n');
const dashboardScript = readFileSync(join(__dirname, 'dashboard.js'), 'utf8');
const id = 'example-20261125';

function homeContext(records = {}) {
  const ctx = vm.createContext({document:{getElementById:()=>({addEventListener(){}}),addEventListener(){}}, records, URLSearchParams});
  vm.runInContext(script.slice(0, script.indexOf("document.addEventListener('click'")), ctx);
  vm.runInContext(dashboardScript+'\nstudies=records;',ctx);
  return ctx;
}

test('common controls share the offline Kubai sprite and native effects',()=>{
  const read=file=>readFileSync(join(__dirname,file),'utf8');
  const shell=read('index.html'),runtime=read('../static/index.html');
  const names=new Set(Array.from(shell.matchAll(/<symbol id="kubai-([^"]+)"/g),m=>m[1]));
  for (const name of ['layout-grid','panel-left-close','panel-left-open','rotate-cw','calendar','chevron-down','search','route','arrow-left-right','copy','locate','download','maximize','minimize','x']) assert.ok(names.has(name),name);
  const sprite=shell.slice(shell.indexOf('<!-- Kubai icons -->'),shell.indexOf('<!-- End Kubai icons -->'));
  // Kubai compensates strokes inside scaled paths. Masks are not visible strokes.
  const strokes=Array.from(sprite.matchAll(/<path [^>]*stroke="currentColor"[^>]*>/g),m=>m[0]);
  assert.ok(strokes.length>0);
  for (const path of strokes) {
    const scale=Number(path.match(/scale\(([\d.]+)\)/)?.[1] || 1);
    assert.equal(Number(path.match(/stroke-width="([\d.]+)"/)[1])*scale,1.75);
  }
  const ctx=homeContext();
  for (const html of [shell.split('<!-- End Kubai icons -->')[1].split('<nav')[1].split('</nav>')[0],runtime,ctx.dashboardPage(),ctx.place('本机'),ctx.place('服务器')]) {
    assert.doesNotMatch(html,/<(?:path|circle|rect)\b/);
    for (const [,name] of html.matchAll(/<use href="#kubai-([^"]+)"/g)) assert.ok(names.has(name),name);
  }
  assert.match(ctx.dashboardPage(),/#kubai-rotate-cw/);
  assert.match(runtime,/#kubai-rotate-cw/);
  assert.match(read('preview.css'),/prefers-reduced-motion: no-preference/);
  const app = read('../static/app.js');
  const effects = app.match(/^enableIconMotion\(\w+, (.+)\);$/m);
  assert.ok(effects, 'rebuild the offline icon motion bundle with npm run build');
  assert.deepEqual(new Set(Object.keys(JSON.parse(effects[1]))), names);
  assert.ok(app.replaceAll('\r\n','\n').includes(read('../icon-motion.mjs').replaceAll('\r\n','\n').trim()));
});

test('overview orders experiments and questions without a second archive entry', () => {
  const ctx = homeContext({
    a:{id:'a',name:'First',date:'2026-03-02',updated_at:40,metric:0,metric_label:'mIoU',archive_available:true,archive_updated_at:10},
    b:{id:'b',name:'<B>',date:'2026-03-02',updated_at:10,archive_available:true,archive_updated_at:50},
    c:{id:'c',name:'C',date:'',updated_at:15}
  });
  vm.runInContext("questions=[{id:'x',title:'X',studies:['b','c']},{id:'y',title:'Y',studies:['a']}]",ctx);
  const html = ctx.dashboardPage();
  assert.doesNotMatch(html,/href="\/(?:lineage\?view=all|roadmap|history|runs)"/);
  assert.equal((html.match(/href="\/experiments\/a"/g)||[]).length,1);
  assert.ok(html.includes('/experiments/a') && html.indexOf('/experiments/a') < html.indexOf('/experiments/c'));
  assert.ok(html.includes('/questions/y') && html.indexOf('/questions/y') < html.indexOf('/questions/x'));
  assert.doesNotMatch(html,/近期档案|\/history\//);
  assert.match(html,/&lt;B&gt;/);
  assert.match(html,/mIoU[\s\S]*?>0</);
  assert.doesNotMatch(html,/href="\/recent"|<B>/);
  const calendar = ctx.dashboardCalendar(16,'2026-03-04');
  assert.match(calendar,/2026-03-02 · 2 项实验/);
  assert.doesNotMatch(html, /实验统计|实验日历|个实验日|dash-legend/);
  assert.equal((calendar.match(/data-day=/g)||[]).length,1);
});

test('recent experiments exclude all active studies until completion, except for date browsing', () => {
  const ctx=homeContext(Object.fromEntries(Array.from('abcdefgh',(id,i)=>[id,{id,name:id,date:'2026-01-02',updated_at:10-i}])));
  const links=()=>Array.from(ctx.dashboardExperiments().matchAll(/href="\/experiments\/(.)"/g),m=>m[1]).join('');
  vm.runInContext("dashboardSnapshot=dashboardRuns(['a','a','b','c'].map((study_id,id)=>({id,study_id,state:'RUNNING',kind:id===3?'campaign':'run'})))",ctx);
  assert.equal(links(),'defgh');
  vm.runInContext("dashboardDay='2026-01-02'",ctx);
  assert.equal(links(),'abcde');
  vm.runInContext("dashboardDay='';dashboardSnapshot=dashboardRuns([])",ctx);
  assert.equal(links(),'abcde');
});
test('home counts visible runs, excludes campaign totals and separates stale runs', () => {
  const ctx = homeContext();
  const rows = [{id:'r',study_id:'x',state:'RUNNING'},{id:'x',study_id:'x',kind:'campaign',state:'RUNNING'},
    {id:'s',state:'STALE'},{id:'f',state:'FAILED'},{id:'d',state:'COMPLETED'}];
  const data = ctx.dashboardRuns(rows);
  assert.equal(data.count,4);
  assert.deepEqual(Array.from(data.running,r=>r.id),['r']);
  assert.deepEqual(Array.from(data.shown,r=>r.id),['r']);
  assert.equal(ctx.dashboardRuns(rows.slice(2)).running.length,0);
  assert.match(ctx.dashboardPage(),/暂无实验/);
});

test('idle dashboard shows only the empty message even with stale or failed records', () => {
  const ctx = homeContext();
  const inactive = ['STALE','FAILED','UNCONFIRMED','INTERRUPTED','COMPLETED'].map(state=>({id:state,state}));
  for (const rows of [[],inactive]) {
    const data = ctx.dashboardRuns(rows);
    assert.equal(data.count,rows.length);
    assert.equal(data.running.length,0);
    assert.equal(data.shown.length,0);
    const html = ctx.dashboardLive({...data,details:[]});
    assert.match(html,/<p class="dash-empty">无正在运行的实验<\/p>/);
    assert.doesNotMatch(html,/dash-run|需关注|dash-trend/);
  }
});

test('recent and date results paginate all records and keep the current record visible on resize', () => {
  const ctx = homeContext(Object.fromEntries(Array.from({length:12}, (_,i)=>[
    'r'+i,{id:'r'+i, name:'record '+i, date:'2026-12-03', updated_at:20-i}
  ])));
  const links = html=>Array.from(html.matchAll(/href="\/experiments\/(r\d+)"/g),m=>m[1]);
  for (const day of ['', '2026-12-03']) {
    vm.runInContext("dashboardDay='"+day+"';dashboardOffset=0;dashboardPageSize=7",ctx);
    const first = ctx.dashboardExperiments();
    assert.match(first,/1 \/ 2/);
    assert.deepEqual(links(first),['r0','r1','r2','r3','r4','r5','r6']);
    vm.runInContext("dashboardOffset=7",ctx);
    assert.deepEqual(links(ctx.dashboardExperiments()),['r7','r8','r9','r10','r11']);
    vm.runInContext("dashboardPageSize=4",ctx);
    const resized = ctx.dashboardExperiments();
    assert.match(resized,/2 \/ 3/);
    assert.match(resized,/data-offset="8"/);
    assert.deepEqual(links(resized),['r4','r5','r6','r7']);
    vm.runInContext("dashboardOffset=15",ctx);
    assert.deepEqual(links(ctx.dashboardExperiments()),['r8','r9','r10','r11']);
    vm.runInContext("dashboardPageSize=12",ctx);
    assert.doesNotMatch(ctx.dashboardExperiments(),/dash-pager/);
  }
});

test('live readings resolve labels and keep unfinished progress below 100%', () => {
  const ctx=homeContext();
  const detail={monitor:{step:23920},config:{steps:24000},
    summaries:[{source:'validation',field:'accuracy',title:'{metric}',raw:true,value:.9}],
    val:[{step:23920,metrics:{accuracy:.9}}]};
  const html=ctx.dashboardRun({id:'r',state:'RUNNING'},detail);
  assert.doesNotMatch(html,/\{metric\}/);
  assert.match(html,/验证 · 准确率/);
  assert.match(html,/0\.900/);
  assert.match(html,/99\.7%/);
  assert.equal(ctx.progressPercent(23999,24000),99.9);
  assert.equal(ctx.progressPercent(24000,24000),100);
  assert.equal(ctx.progressPercent(12,0),null);
  assert.equal(ctx.summaryTitle({title:'验证 · {metric}',source:'validation',field:'accuracy'},detail),'验证 · 准确率');
  assert.equal(ctx.summaryTitle({title:'自定义',field:'accuracy'},detail),'自定义');
  assert.match(vm.runInContext("statusBadge('PARTIAL')",ctx),/部分完成/);
});

test('summary precision and signed differences respect units and configured zero digits', () => {
  const ctx=homeContext();
  assert.equal(ctx.summaryValue({raw:true,precision:0},1.2),'1');
  assert.equal(ctx.summaryValue({raw:true},.000025),'0.000025');
  assert.equal(ctx.deltaText({raw:true,precision:5},.002710000000000101),'+0.00271');
  assert.equal(ctx.deltaText({unit:'ms'},-1.55),'−1.55 ms');
  assert.equal(ctx.deltaText({unit:'fraction'},-.0000001),'0.00 pp');
  assert.equal(ctx.deltaText({unit:'percent'},2.5),'+2.50 pp');
  assert.equal(ctx.summaryValue({unit:'B'},1e6),'1.00 MB');
});

test('empty sample filters disappear and stale selections stop excluding records', () => {
  const ctx=homeContext({a:{id:'a',scope:[]},b:{id:'b',scope:[' ']}});
  vm.runInContext("moreFilters=true; filters.scope='全量'",ctx);
  assert.doesNotMatch(ctx.researchTools(false),/data-rs-filter="scope"|更多筛选 · 1/);
  const q={id:'q',title:'Q',studies:['a','b']};
  assert.deepEqual(ctx.researchMatches(q),['a','b']);
  vm.runInContext("studies.a.scope=['子集']; studies.b.scope=['全量','子集']; filters.scope='全量'",ctx);
  assert.equal(ctx.researchTools(false).match(/value="子集"/g).length,1);
  assert.deepEqual(ctx.researchMatches(q),['b']);
});

test('overview progress uses actual steps and separates validation from test', () => {
  const ctx = homeContext();
  const html = ctx.dashboardRun({id:'train',state:'RUNNING',name:'Run'},{
    monitor:{step:8},config:{steps:20},
    summaries:[{source:'validation',unit:'fraction',field:'acc',title:'验证准确率',value:.2,precision:2}],
    val:[{step:1,metrics:{acc:.2}},{step:8,metrics:{acc:.7}},{step:8,split:'test',metrics:{acc:.99}}]
  });
  assert.match(html,/40%/);
  assert.match(html,/70\.00%/);
  assert.doesNotMatch(html,/99\.00%/);
});

test('home trend preserves brief peaks, troughs and both ends in chronological order', () => {
  const ctx = homeContext();
  const points = Array.from({length:10000},(_,i)=>[i, i===5011 ? 20 : i===5012 ? -20 : 0]);
  const out = ctx.dashboardExtrema(points);
  assert.equal(out[0][0],0);
  assert.equal(out.at(-1)[0],9999);
  assert.ok(out.length<400 && out.every((p,i)=>!i || p[0]>out[i-1][0]));
  assert.ok(out.some(p=>p[1]===20) && out.some(p=>p[1]===-20));
});

test('home trend marks the last actual value even for one point or a constant curve', () => {
  const ctx = homeContext();
  const data = {summaries:[{source:'validation',field:'m',title:'分数',value:0,precision:2}],val:[{step:0,m:0}]};
  const single = ctx.dashboardTrend(data,0);
  assert.match(single,/dash-end/);
  assert.doesNotMatch(single,/NaN|Infinity|polyline/);
  const flat = ctx.dashboardTrend({...data,val:[...data.val,{step:9,m:0},{step:12,m:.92,split:'test'}]},1);
  assert.match(flat,/linearGradient/);
  assert.match(flat,/dash-end/);
  assert.doesNotMatch(flat,/NaN|Infinity|0\.92/);
});

test('heatmap separates zero, active, selected and future dates at year change', () => {
  const ctx = homeContext({a:{date:'2025-12-31'},b:{date:'2025-12-31'},c:{date:'2026-01-02'}});
  vm.runInContext("dashboardDay='2025-12-31'",ctx);
  const html = ctx.dashboardCalendar(16,'2026-01-01');
  assert.match(html,/data-day="2025-12-31"[^>]+aria-pressed="true"[^>]+data-level="2"/);
  assert.match(html,/2026-01-01 · 0 项实验/);
  assert.doesNotMatch(html,/data-day="2026-01-02"/);
  assert.match(html,/aria-current="date"/);
});

test('automatic heatmap fits whole weeks to the space left after the axes', () => {
  const ctx = homeContext();
  const html = ctx.dashboardPage();
  assert.match(html,/<option value="0" selected>自动/);
  for (const weeks of [8,16,26]) assert.ok(html.includes(`近 ${weeks} 周`));
  assert.equal(ctx.dashboardWeekCount(400,140),20);
  assert.equal(ctx.dashboardWeekCount(401,140),21);
  assert.equal(ctx.dashboardWeekCount(320,140),16);
  assert.equal(ctx.dashboardWeekCount(480,140),24);
  assert.equal(ctx.dashboardWeekCount(400,175),16);
  assert.equal(ctx.dashboardWeekCount(210,280),8);
});

test('question detail includes ongoing and completed experiments even without completion timestamps', () => {
  const ctx = homeContext({
    a:{id:'a',name:'完成样例',status:'COMPLETED',date:'2026-12-01',attachments:[]},
    b:{id:'b',name:'未完成样例',status:'RUNNING',date:'2026-12-02',attachments:[]}
  });
  const html = ctx.questionPage({id:'q',title:'问题',studies:['a','b']});
  assert.match(html,/href="\/experiments\/a"/);
  assert.match(html,/登记日期[\s\S]*2026-12-01/);
  assert.match(html,/href="\/experiments\/b"/);
  assert.doesNotMatch(html,/1970-01-01/);
});

test('question lineage retains intermediate dependencies, never unrelated descendants', () => {
  const records = Object.fromEntries(Object.entries({a:[],b:['a'],c:['b'],d:['c'],e:['d'],f:['e'],g:['a']})
    .map(([id,parents])=>[id,{parents}]));
  const graph = project({mode:'question',members:['a','e']}, records);
  assert.deepEqual([...graph.core],['a','e']);
  assert.deepEqual([...graph.context].sort(),['b','c','d']);
  assert.equal(graph.bridges.size,0);
  assert.equal(project({mode:'question',members:[]},records).visible.size,0);
});

test('the viewer has no project write actions or repeated question text links', () => {
  const ctx=homeContext({a:{id:'a',name:'A',parents:[],date:'2026-12-03'}});
  vm.runInContext("questions=[{id:'Q1',title:'Example',studies:['a']}]",ctx);
  const page=ctx.researchResults(false);
  assert.equal((page.match(/href="\/questions\/Q1"/g)||[]).length,1);
  assert.doesNotMatch(page,/新建问题|问题详情|查看血缘|归类实验|编辑/);
  const client=[script,dashboardScript,...['reader.js','../static/app.js','../static/index.html'].map(path=>readFileSync(join(__dirname,path),'utf8'))].join('\n');
  assert.doesNotMatch(client,/method:\s*['"](?:PUT|POST|PATCH|DELETE)|关联证据|编辑实验说明|>归类实验<|隐藏运行记录|run-archive-link|run-detail-link/);
});

test('research questions share a deduplicated inventory and keep unassigned and partial work', () => {
  const ctx=homeContext(Object.fromEntries(['a','b','c'].map(id=>[id,{id,name:id,status:'PARTIAL',date:'2026-12-01'}])));
  vm.runInContext("questions=[{id:'Q1',title:'<Test>',studies:['a','b']},{id:'Q2',title:'B',studies:['b']}]",ctx);
  assert.equal(ctx.researchGroups().at(-1).studies.join(','),'c');
  const rows=ctx.researchResults();
  assert.equal(rows.match(/class="rs-row"/g).length,4);
  assert.equal(new Set(Array.from(rows.matchAll(/href="\/experiments\/([^"]+)"/g),m=>m[1])).size,3);
  assert.doesNotMatch(ctx.roadmapPage(),/view=all|>全部实验<|href="\/history"/);
  assert.match(ctx.researchResults(false),/&lt;Test&gt;/);
  vm.runInContext("filters.question='Q2';filters.status='PARTIAL'",ctx);
  const html=ctx.researchResults(true);
  assert.match(html,/href="\/experiments\/b"/);
  assert.doesNotMatch(html,/href="\/experiments\/[ac]"/);
});

test('comparisons require completed, compatible observations, retaining zero and percentage points', () => {
  const ctx=homeContext();
  const study={id:'a',status:'COMPLETED'};
  const ref={state:'COMPLETED',dataset:'a',field:'accuracy',split:'test',step:0,samples:[8,2],budget:30,
    value:0,format:{unit:'fraction'}};
  const compare=(changes, status='COMPLETED')=>ctx.compareReading({...study,status},{...ref,value:.025,...changes},study,ref);
  assert.equal(compare({}),'+2.50 pp');
  assert.equal(compare({value:0}),'0.00 pp');
  for (const change of [{step:1},{dataset:'b'},{split:'validation'},{field:'other'},{format:{unit:'percent'}},
    {budget:40},{statistic:'mean'},{samples:[8,3]},{state:'FAILED'}]) assert.doesNotMatch(compare(change),/pp/);
  assert.doesNotMatch(compare({},'PARTIAL'),/pp/);
});

test('report evidence carries a URL-encoded section and escapes its label', () => {
  const ctx=homeContext({a:{id:'a',documents:['REPORT.html']}});
  const link=ctx.evidenceLink({study:'a',file:'REPORT.html',anchor:'curve & detail',label:'<title>'});
  assert.match(link,/REPORT.html&amp;section=curve\+%26\+detail/);
  assert.match(link,/&lt;title&gt;/);
});

test('research list restores document scroll on mobile and panel scroll on desktop',()=>{
  const panel={dataset:{scrollKey:'/roadmap'},scrollTop:0,matches:()=>true};
  const ctx=vm.createContext({view:{querySelector:()=>panel},location:{pathname:'/roadmap',search:''},
    window:{innerWidth:390,scrollY:810,scrollTo(x,y){this.scrollY=y}}});
  vm.runInContext(readFileSync(join(__dirname,'research.js'),'utf8'),ctx);
  ctx.rememberResearchScroll();
  ctx.window.scrollY=0;
  ctx.restoreResearchScroll();
  assert.equal(ctx.window.scrollY,810);
  ctx.window.innerWidth=1366;
  panel.scrollTop=307;
  ctx.rememberResearchScroll();
  panel.scrollTop=0;
  ctx.restoreResearchScroll();
  assert.equal(panel.scrollTop,307);
});

test('archive is a research view and original document links remain usable', () => {
  const reader=readFileSync(join(__dirname,'reader.js'),'utf8');
  assert.doesNotMatch(reader,/收起列表|reader-no-index/);
  assert.doesNotMatch(script,/archiveDirectory|restoreArchiveScroll|查看实验档案列表/);
  assert.match(reader,/下载 HTML/);
  assert.match(reader,/全屏阅读/);
  const ctx=homeContext();
  const header=ctx.researchHeader('archive');
  assert.equal(ctx.navigationSection('history'),'roadmap');
  assert.doesNotMatch(header,/href="\/history"|view=all|<nav/);
  assert.match(ctx.archiveAccess({id:'a',archive_available:true,attachments:[{}]}),/href="\/history\/a"[^>]*>档案<\/a>.*1 个附件/);
  assert.match(ctx.archiveAccess({id:'b',report:'x y.md',attachments:[{}]}),/href="\/history\/b\?doc=x\+y.md"[^>]*>档案<\/a>.*报告/);
  assert.doesNotMatch(ctx.archiveAccess({id:'c'}),/href=/);
  assert.equal(ctx.reportURL({id:'a',report:'x y.md'}),'/history/a?doc=x+y.md');
  assert.doesNotMatch(readFileSync(join(__dirname,'index.html'),'utf8'),/data-nav="history"/);
});

const catalog = Object.fromEntries(Object.entries({
  a: [], b: ['a'], c: ['b'], d: ['c', 'a'], e: ['b'], f: ['e'], g: ['e'], h: ['f','g'], z: [],
}).map(([id,parents]) => [id,{id, parents, date: id === 'd' ? '2026-12-15' : '2026-12-14'}]));
function project(state, records = catalog) {
  return vm.runInNewContext(script.slice(script.indexOf('function projectLineage('), script.indexOf('function lineagePage()')) +
    '\nprojectLineage(catalog, state)', {catalog:records, state});
}
test('longest path, alternate parent and unreachable endpoint', () => {
  const state = {mode:'path', end:'d'};
  const graph = project(state);
  assert.deepEqual([...graph.core], ['a','b','c','d']);
  assert.deepEqual([...graph.context], ['e']);
  assert.deepEqual([...project({...state, via:{d:'a'}}).core], ['a','d']);
  assert.ok(project({...state,start:'z'}).error);
});
test('folds count unique descendants and retain the connecting experiment', () => {
  const state = {mode:'path',start:'b',end:'d'};
  assert.equal(project(state).folds.get('e:down').hidden.size,3);
  const branch = project({...state,branch:'e:down'});
  assert.deepEqual([...branch.core].sort(),['e','f','g','h']);
  assert.deepEqual([...branch.context],['b']);
});
test('date boundaries retain parents and stop at the original selection', () => {
  const graph = project({mode:'time',from:'2026-12-15',to:'2026-12-15'});
  assert.deepEqual([...graph.core],['d']);
  assert.deepEqual([...graph.context].sort(),['a','c']);
  assert.deepEqual([...graph.folds.get('c:up').hidden],['b']);
});

test('a folded detour is distinct from a direct edge and expands to both anchors', () => {
  const data = {...catalog, d:{...catalog.d, parents:['a','h']}};
  const state = {mode:'path',start:'a',end:'d',via:{d:'a'}};
  const graph = project(state,data);
  assert.deepEqual([...graph.bridges.get('h')],['b']);
  assert.equal(graph.up.get('h').includes('b'),false);
  const branch = project({...state,branch:'b:down'},data);
  assert.deepEqual([...branch.context].sort(),['a','d']);
  assert.equal(branch.bridges.size,0);
});
test('empty date range, unfiltered graph and a leaf with no hidden descendants', () => {
  assert.ok(project({mode:'time',from:'2027-01-01'}).error);
  assert.equal(project({mode:'all'}).visible.size,Object.keys(catalog).length);
  const g = project({mode:'path',end:'c'});
  assert.ok(g.context.has('d'));
  assert.equal(g.folds.has('d:down'),false);
});

test('experiment navigation belongs to research and keeps its actual source', () => {
  const template=readFileSync(join(__dirname,'index.html'),'utf8');
  const order=Array.from(template.matchAll(/data-nav="([^"]+)"/g),m=>m[1]);
  assert.deepEqual(order.slice(0,3),['home','lineage','roadmap']);
  const ctx=homeContext();
  ctx.window={history:{state:null}};
  assert.equal(ctx.navigationSection('experiments'),'roadmap');
  ctx.window.history.state={experimentFrom:'lineage'};
  assert.match(ctx.crumbs(null,'experiments'),/href="\/lineage"/);
  assert.equal(ctx.navigationSection('questions'),'roadmap');
  ctx.window.history.state={experimentFrom:'roadmap'};
  assert.equal(ctx.navigationSection('experiments'),'roadmap');
  assert.match(ctx.crumbs(null,'experiments'),/href="\/roadmap"/);
});

async function openDetail(changes, detail = {}) {
  const study = {
    id, name: '示例实验', parents: [], attachments: [], changes,
    status: 'COMPLETED', report: 'REPORT.md',
  };
  const view = {innerHTML: '', addEventListener() {}, querySelector() {}, querySelectorAll: () => []};
  const requests = [];
  const data = {
    '/api/experiments': {studies: {[id]: study}, questions: [], aliases: {}},
    [`/api/experiments/${id}`]: {...study, runs: [], ...detail},
  };
  vm.runInNewContext(readFileSync(join(__dirname,'campaign.js'),'utf8')+'\n'+dashboardScript+'\n'+script, {
    document: {
      hidden: false, addEventListener() {}, querySelectorAll: () => [],
      getElementById: name => name === 'view' ? view : null,
    },
    window: {addEventListener() {}, scrollTo() {}},
    location: {pathname: `/experiments/${id}`, search: ''},
    setInterval() {},
    AbortSignal, URLSearchParams,
    fetch: async url => {
      requests.push(url);
      return {ok: true, json: async () => data[url] || {}};
    },
  });
  await new Promise(setImmediate);
  assert.equal(requests.filter(url=>url===`/api/experiments/${id}`).length, 1);
  assert.equal(requests.some(url=>url.startsWith('/api/live/')),false);
  assert.match(view.innerHTML, /<h1>示例实验<\/h1>/);
  assert.match(view.innerHTML, /class="crumbs"[^>]*><a href="\/roadmap/);
  assert.doesNotMatch(view.innerHTML,/实验报告|\/history\/|lineage-grid/);
  assert.match(view.innerHTML,/href="\/lineage\?focus=/);
  assert.doesNotMatch(view.innerHTML,/jumpbar|rs-actions|编辑|edit-form/);
  return view.innerHTML;
}

test('experiment results show each run once and collapse only shared complete columns',async()=>{
  const run={id:'a',group:'control',host:'cpu',seed:0,state:'COMPLETED',evaluation_step:25,test_step:9,validation:{acc:0.5}};
  const page=await openDetail([],{metric_label:'acc',metric:0.5,metric_source:{group:'a',split:'validation',state:'COMPLETED',step:25},
    runs:[run,run,{...run,id:'b',host:null},{seed:1,group:'control'}]});
  assert.equal(page.split('href="/runs/a"').length-1,1);
  assert.equal(page.split('href="/runs/b"').length-1,1);
  assert.doesNotMatch(page,/\/runs\/undefined|<th[^>]*>组别|id="curves"/);
  assert.match(page,/<th[^>]*>执行主机/);
  assert.match(page,/验证 · a/);
  assert.match(page,/测试 9 步/);
  assert.ok(page.indexOf('id="runs"')<page.indexOf('id="ancestry"'));
});

test('a direct experiment URL renders text changes and a lineage link', async () => {
  const page = await openDetail(['每源固定 128 个位置', '比较宽度 < 32'],{purpose:'检查位置数量'});
  assert.ok(page.indexOf('id="results"') > 0);
  assert.ok(page.indexOf('id="results"') < page.indexOf('实验目的'));
  assert.ok(page.indexOf('实验目的') < page.indexOf('关键改动'));
  assert.match(page, /<li>每源固定 128 个位置<\/li>/);
  assert.match(page, /<li>比较宽度 &lt; 32<\/li>/);
});

test('the primary run stays accessible exactly once before and after evaluation', async () => {
  for (const evaluations of [[], [{split:'val',step:1,metrics:{acc:0.7}}]]) {
    const primary = {id:'run-1',metric:'acc',training:[],validation:[],evaluations};
    const page = await openDetail([], {primary, runs:[primary]});
    assert.equal(page.split('href="/runs/run-1"').length-1, 1);
  }
});

test('only exact repeated descriptions disappear, while prompts and distinct text stay',async()=>{
  const page=await openDetail(['说明甲','说明甲','说明乙'],{purpose:'示例实验',description:'说明甲',change:'说明甲',requirement:'约束丙',request:'示例实验'});
  assert.equal(page.split('说明甲').length-1,1);
  assert.equal(page.split('示例实验').length-1,2);
  assert.match(page,/原始提示词/);
  assert.match(page,/约束丙/);
  assert.match(page,/说明乙/);
});

test('existing tabular experiment changes still render as a comparison', async () => {
  const page = await openDetail([['训练步数', '200', '600', '对齐预算']]);
  assert.match(page, /<summary>.*?#kubai-chevron-right.*?逐项对照<\/summary>/);
  assert.match(page, /<td>训练步数<\/td><td>200<\/td><td>600<\/td><td>对齐预算<\/td>/);
});

test('comparison legends use the plotted group colors and statuses retain their meaning', () => {
  const helpers = script.slice(0, script.indexOf("document.addEventListener('click'"));
  const ctx = vm.createContext({document: {getElementById() {return {addEventListener() {}}}, addEventListener() {}}});
  vm.runInContext(helpers, ctx);
  const legend = vm.runInContext("legend(['no_ib','full_ib'])", ctx);
  assert.match(legend, /data-group="no_ib"[^<]*><svg[^>]*><path[^>]*stroke="var\(--steel\)"/);
  assert.match(legend, /data-group="full_ib"[^<]*><svg[^>]*><path[^>]*stroke="var\(--accent\)"/);
  assert.match(vm.runInContext("statusBadge('FAILED')", ctx), /data-state="FAILED".*失败/);
  const summary = vm.runInContext("metricSummary({metric:33.28,metric_label:'P95 (ms)',metric_source:{group:'batch',state:'FAILED',step:50}})", ctx);
  for (const expected of ['33.28','P95 (ms)','batch','失败','第 50 步']) assert.ok(summary.includes(expected));
});

test('a failed sample stays separate from the completed comparison run', () => {
  const helpers = script.slice(0, script.indexOf("document.addEventListener('click'"));
  const study = {metric_label: '延迟 (ms)', metric: 33.28, metric_source: {state: 'FAILED'},
    comparison: [
      {group: 'batch', state: 'FAILED', points: [[50, 33.28]]},
      {group: 'single', state: 'COMPLETED', points: [[100, 29.82]]},
    ]};
  const ctx = vm.createContext({document: {getElementById() {return {addEventListener() {}}}, addEventListener() {}}, study});
  vm.runInContext(helpers, ctx);
  const summary = vm.runInContext('metricSummary(study)', ctx);
  const [completed, partial] = summary.split('未完成运行的最近采样');
  assert.match(completed, /29\.82.*single.*第 100 步/);
  assert.doesNotMatch(completed, /33\.28/);
  assert.match(partial, /33\.28.*batch.*失败.*第 50 步/);
});


test('live progress needs a declared budget to infer group completion', () => {
  const source = readFileSync(join(__dirname, 'campaign.js'), 'utf8');
  const ctx = vm.createContext({statusBadge: (state, text) => text || state});
  const campaign = vm.runInContext(source + '\ncampaignView', ctx);
  const snapshot = {connected: true, running: true, status: {phase: 'TRAIN'},
    curves: {pilot: [{epoch: 1, train_loss: 0.2, val_miou: 0.8}]}};
  const live = campaign.details(snapshot);
  assert.match(live, /总轮数未登记/);
  assert.doesNotMatch(live, /已完成|<progress/);
  assert.match(campaign.details({...snapshot, epochs: 1}), /已完成/);
});

test('signed metrics fit the chart and higher values plot above lower values', () => {
  const source = readFileSync(join(__dirname, '..', 'static', 'app.js'), 'utf8');
  const scale = vm.runInNewContext(source.slice(0, source.indexOf('function mountRuntime')) + '\nchartYScale');
  for (const values of [[-2, 1], [-4, -1], [0, 0], [1, 2]]) {
    const {Y} = scale(values.map(y => ({y})));
    assert.ok(values.every(y => Y(y) >= 26 && Y(y) <= 202));
    if (values[0] !== values[1]) assert.ok(Y(values[0]) > Y(values[1]));
  }
});

const runtimeScript = readFileSync(join(__dirname, '..', 'static', 'app.js'), 'utf8');
function runtimeHelper(name) {
  return vm.runInNewContext(runtimeScript.slice(0, runtimeScript.indexOf('function mountRuntime')) +
    '\ntypeof '+name+' === "function" ? '+name+' : null');
}

test('monitor keeps only single runs, including local records, and moves only an explicit primary card',()=>{
  const list=runtimeHelper('singleRuns');
  assert.deepEqual(Array.from(list([{kind:'campaign',id:'group'},{id:'r',kind:'baseline'},{id:'local'}]),r=>r.id),['r','local']);
  const order=runtimeHelper('primaryFirst');
  const cards=[{type:'loss'},{type:'test',field:'a'},{type:'validation',field:'a'},{type:'validation',field:'b'}];
  assert.deepEqual(Array.from(order(cards,'a')),[cards[2],cards[0],cards[1],cards[3]]);
  assert.deepEqual(Array.from(order(cards)),cards);
  assert.deepEqual(Array.from(order(cards,'missing')),cards);
  assert.doesNotMatch(runtimeScript,/compare-runs|comparePage/);
  assert.match(runtimeScript,/function curveComparison/);
});

test('runtime exposes the range scope without default loss filler',()=>{
  assert.doesNotMatch(runtimeScript,/每步记录的优化目标/);
  assert.match(runtimeScript,/全部曲线 · 纵轴局部/);
  assert.match(runtimeScript,/全部曲线 · 纵轴全幅/);
});

test('short curves stay paired, only densely sampled horizontal axes use both columns', () => {
  const dense=runtimeHelper('denseCurve');
  assert.equal(dense(25,800),false);
  assert.equal(dense(350,800),true);
  assert.equal(dense(350,1200),false);
  assert.equal(dense(9000,1200),true);
});

test('the status menu excludes the three shortcuts but retains an active zero count', () => {
  const choices=runtimeHelper('otherStates');
  const options=choices(new Map([['RUNNING',2],['COMPLETED',10],['FAILED',1]]),'STALE');
  assert.equal(JSON.stringify(options),JSON.stringify([['COMPLETED',10],['FAILED',1],['STALE',0]]));
});

test('run groups keep active and problematic records visible without repeating study IDs', () => {
  const group = runtimeHelper('runtimeGroups');
  const records = [{study_id:'a',id:'a-s1',state:'COMPLETED'}, {study_id:'b',id:'b-1',state:'STALE'},
    {study_id:'c',id:'c-1',state:'COMPLETED'}, {study_id:'a',id:'a-s2',state:'RUNNING'}];
  assert.deepEqual(Array.from(group(records),g=>g.id),['a','b','c']);
  assert.deepEqual(Array.from(group(records)[0].records,r=>r.id),['a-s2','a-s1']);
  assert.equal(group(records,'','attention').length,1);
  assert.equal(group(records,'a-s1','COMPLETED')[0].total,2);
  assert.equal(group(records,'a-s1','RUNNING').length,0);
  assert.equal(runtimeHelper('runVariant')(records[0]),'s1');
  assert.equal(runtimeHelper('runVariant')({id:'20261202-seg-base-r0',study_id:'seg-base'}),'r0');
});

test('runtime trends use matching validation samples, keep zero and preserve test separation', () => {
  const trend = runtimeHelper('runTrend');
  const d={val:[{step:1,split:'val',accuracy:0},{step:2,split:'dev',accuracy:1},
    {step:3,split:'test',accuracy:.99},{step:4,split:'val',accuracy:.8}]};
  const card={source:'validation',field:'accuracy',step:4,value:.8};
  assert.equal(trend(d,card).previous,0);
  assert.equal(trend(d,card).best.step,4);
  assert.equal(trend(d,{...card,field:'score'}),undefined);
  assert.equal(trend(d,{...card,value:.9}),undefined);
});

test('comparison rejects a changed dataset, field, split or unit and never substitutes a test score', () => {
  const compare = runtimeHelper('comparisonMetric');
  const card={source:'validation',field:'accuracy',value:0,step:5,unit:'fraction'};
  const run={chart_dataset:'images',summaries:[card],val:[{step:5,split:'val',metrics:{accuracy:0}}]};
  assert.equal(compare(run,card,run).value,0);
  assert.equal(compare(run,card,{...run,chart_dataset:'other'}),undefined);
  assert.equal(compare(run,card,{...run,val:[{step:5,split:'dev',accuracy:0}]}),undefined);
  for(const change of [{source:'test'},{field:'iou'},{unit:'percent'}]) {
    assert.equal(compare(run,card,{...run,summaries:[{...card,...change}]}),undefined);
  }
});

test('summary rows fill available space and distribute remainders evenly', () => {
  const sizes=runtimeHelper('summaryRows');
  assert.deepEqual(Array.from(sizes(7,6)),[4,3]);
  assert.deepEqual(Array.from(sizes(10,4)),[4,3,3]);
  assert.deepEqual(Array.from(sizes(4,4)),[4]);
  for (let count=1;count<=35;count++) for (let capacity=1;capacity<=8;capacity++) {
    const rows=sizes(count,capacity);
    assert.equal(rows.reduce((a,b)=>a+b),count);
    assert.equal(rows.length,Math.ceil(count/capacity));
    assert.ok(Math.max(...rows)<=capacity && Math.max(...rows)-Math.min(...rows)<=1);
  }
});

test('run overlays separate training, validation and test and match the data contract', () => {
  const series=runtimeHelper('comparisonSeries');
  const card={id:'accuracy',type:'line',unit:'fraction',series:[
    {source:'train',field:'accuracy',label:'训练'},
    {source:'val',field:'accuracy',label:'验证',split:'val'}]};
  const run={chart_dataset:'images',train:[{step:0,accuracy:0}],
    val:[{step:1,split:'val',metrics:{accuracy:.75}},{step:2,split:'test',accuracy:1}]};
  const lines=series(run,card,run,card);
  assert.deepEqual(Array.from(lines,l=>l.points[0].y),[0,75]);
  assert.deepEqual(Array.from(lines,l=>l.points.length),[1,1]);
  assert.equal(series(run,card,{...run,chart_dataset:'other'},card).length,0);
  assert.equal(series(run,card,run,{...card,unit:'percent'}).length,0);
  assert.equal(series(run,card,run,{...card,series:[{source:'val',field:'error'}]}).length,0);
  const validation={id:'v',type:'validation',field:'accuracy',unit:'fraction'};
  assert.equal(series(run,validation,run,validation)[0].points.length,1);
  assert.equal(series(run,validation,{...run,val:[{step:2,split:'dev',accuracy:.8}]},validation).length,0);
  assert.equal(series(run,validation,{...run,val:[]},validation).length,0);
});

test('local chart range pads the observations and handles a flat series', () => {
  const scale=runtimeHelper('chartYScale');
  const local=scale([{y:84},{y:85}],true);
  assert.ok(local.range<2 && local.ymin<84 && local.ymin+local.range>85);
  const flat=scale([{y:0}],true);
  assert.ok(flat.range>0 && Number.isFinite(flat.Y(0)));
  const percent=scale([{y:21},{y:99}],false,12,210,true);
  assert.equal(percent.Y(100),12);
  assert.equal(percent.Y(0),210);
  const signed=scale([{y:-1},{y:110}],false,12,210,true);
  assert.ok(signed.Y(-1)<=210 && signed.Y(110)>=12);
});

test('axis labels distinguish small, signed and large samples', () => {
  const format = runtimeHelper('chartAxisLabel');
  assert.ok(format);
  for (const step of [.0025, .00054, 2.5e-10, 2.5e8]) {
    const labels = [0,1,2,3,4].map(i=>format((i-2)*step, step));
    assert.equal(new Set(labels).size,5);
    assert.ok(labels.every(label=>label.length<=9));
  }
});

test('nearest step returns every co-sampled value without interpolation', () => {
  const samples = runtimeHelper('chartSamples');
  assert.ok(samples);
  const points = samples([{name:'a',points:[{x:0,y:0},{x:10,y:1}]},
                          {name:'b',points:[{x:10,y:-2},{x:20,y:0.0025}]}]);
  assert.equal(points.nearest(8),1);
  assert.deepEqual(Array.from(points.rows[1].values, v=>v.y), [1,-2]);
  assert.equal(points.rows[points.nearest(200)].values.length,1);
  assert.equal(points.nearest(-1),0);
});

test('cumulative coordinates offset only relative logs', () => {
  const plot = runtimeHelper('plotRun');
  assert.ok(plot);
  for (const [step_mode,step] of [['relative',1],['absolute',11]]) {
    const d = {id:'b',train:[{step,loss:.4}],continuation:{run_id:'a',step:10,step_mode,train:[{step:10,loss:.5}]}};
    assert.deepEqual(Array.from(plot(d,'train',r=>r.loss),s=>s.points[0].x),[10,11]);
  }
});

test('resumed validation never joins test samples into the same trace', () => {
  const helpers = runtimeScript.slice(0, runtimeScript.indexOf('function mountRuntime')) +
    runtimeScript.slice(runtimeScript.indexOf('  function validationSeries'), runtimeScript.indexOf('  function renderCards'));
  const {validationSeries,discoverCharts} = vm.runInNewContext(helpers+' \n({validationSeries,discoverCharts})',
    {finite:Number.isFinite});
  const run = {id:'child',train:[],val:[{step:1,score:.7},{step:2,score:.9,split:'test'}],
    continuation:{run_id:'parent',step:10,val:[{step:10,score:.6},{step:10,score:.8,split:'test'}]}};
  const series = validationSeries(run,'score','');
  assert.deepEqual(Array.from(series,s=>Array.from(s.points,p=>p.y).filter(Number.isFinite)),[[.6],[.7]]);
  const charts = discoverCharts(run,{metric:'score'});
  assert.ok(charts.some(c=>c.title.includes('测试') && c.points?.[0].y===.9));
});

test('time mode falls back once', () => {
  const ctx = vm.createContext({document:{getElementById:()=>({addEventListener(){}}),addEventListener(){}}});
  vm.runInContext(script.slice(0, script.indexOf("document.addEventListener('click'")), ctx);
  assert.equal(vm.runInContext("typeof defaultTimeWindow",ctx),'function');
  vm.runInContext("studies={a:{id:'a',date:'2026-12-05',status:'RUNNING'},b:{id:'b',date:''}}",ctx);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2026-12-21')/1000).days",ctx),30);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2026-12-06')/1000).days",ctx),7);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2027-02-06')/1000).to",ctx),'2026-12-05');
  assert.match(vm.runInContext("statusBadge('INTERRUPTED')",ctx),/已中断/);
});

test('question scope survives time and trace mode, including the initial date window', () => {
  const ctx=homeContext(catalog);
  vm.runInContext("questions=[{id:'Q',title:'Scope',studies:['b','c']}]",ctx);
  const s={mode:'question',question:'Q'};
  const trace=ctx.pathChanges(s);
  assert.equal(trace.question,'Q');
  assert.deepEqual(Array.from(ctx.lineageCandidates(trace),s=>s.id).sort(),['b','c']);
  const time={...s,mode:'time',from:'2026-12-14',to:'2026-12-14'};
  const scoped=project({...time,members:['b','c']});
  assert.deepEqual([...scoped.core],['b','c']);
  assert.deepEqual([...scoped.visible].sort(),['a','b','c']);
  assert.deepEqual([...project({...trace,members:['b','c'],end:'c'}).visible].sort(),['a','b','c']);
  assert.equal(ctx.defaultTimeWindow(Date.parse('2027-02-01')/1000,ctx.lineageCandidates(s)).to,'2026-12-14');
  ctx.history={state:{lineage:time}};
  assert.match(ctx.lineagePage(),/退出时间筛选/);
  assert.doesNotMatch(ctx.lineagePage(),/返回问题血缘/);
});

test('collapsed filters name the effective selections and metric labels use readable units', () => {
  const ctx=homeContext({a:{id:'a',name:'A',kind:'分类',date:'2026-12-01'}});
  vm.runInContext("filters.kind='分类';filters.date='2026-12'",ctx);
  const html=ctx.researchTools(false);
  assert.match(html,/2026-12/);
  assert.match(html,/分类/);
  assert.equal(ctx.metricTitle('validation.pixel_accuracy'),'验证 · 像素准确率');
  assert.equal(ctx.metricTitle('validation.p95_ms'),'验证 · P95 延迟（ms）');
  assert.equal(ctx.metricTitle('validation.custom_field'),'验证 · custom_field');
});

test('lineage shows a single count and one set of zoom controls in the canvas footer', () => {
  const ctx=homeContext(catalog);
  ctx.history={state:{lineage:{mode:'all'}}};
  const html=ctx.lineagePage();
  const [before,footer]=html.split('<footer class="canvas-hint">');
  assert.doesNotMatch(before,/data-canvas=|canvas-count|canvas-scale|[0-9]+ 项实验/);
  assert.equal((footer.match(/class="canvas-count"/g)||[]).length,1);
  assert.match(footer,/显示 9 \/ 9 项/);
  assert.deepEqual(Array.from(footer.matchAll(/data-canvas="(\w+)"/g),m=>m[1]),['out','in','read','fit']);
  assert.match(before,/data-lg="time".*data-lg="path"/);
});

test('a pending trace keeps the question graph and exiting restores the original camera and filter', () => {
  const ctx=homeContext(catalog);
  vm.runInContext("questions=[{id:'Q',title:'One question',studies:['c']}]",ctx);
  const state={mode:'question',question:'Q',camera:{x:12,y:14,scale:1.25,fitted:false}};
  const trace=ctx.pathChanges(state);
  ctx.history={state:{lineage:trace}};
  const html=ctx.lineagePage();
  assert.match(html,/退出追溯[\s\S]*lg-endpoints[\s\S]*data-lg="start"[\s\S]*data-lg="swap"[\s\S]*data-lg="end"/);
  assert.doesNotMatch(html,/data-lg-question|data-lg="time"|lg-advanced|lg-path-tools/);
  assert.match(html,/显示 3 \/ 9 项（含 2 项关联）/);
  assert.deepEqual(trace.camera,state.camera);
  const selected={...trace,...ctx.pathChanges(trace,{start:'z',end:'c'})};
  ctx.history.state.lineage=selected;
  assert.match(ctx.lineagePage(),/退出追溯[\s\S]*重新选择路径/);
  vm.runInContext("view.querySelector=()=>null;changeLineage=changes=>{lineageState={...lineageState,...changes}};exitPath()",ctx);
  const restored=vm.runInContext('lineageState',ctx);
  assert.equal(restored.mode,'question');
  assert.equal(restored.question,'Q');
  assert.deepEqual(restored.camera,state.camera);
  assert.equal(restored.end,'');
});

test('traces started from a node retain date filters and do not reuse a stale endpoint', () => {
  const ctx=homeContext(catalog);
  const time={mode:'time',from:'2026-12-13',to:'2026-12-14',days:0,question:'Q',end:'z'};
  const trace=ctx.pathChanges(time,{start:'b'});
  assert.equal(trace.end,'');
  assert.equal(trace.beforePath.mode,'time');
  assert.equal(trace.beforePath.from,time.from);
  assert.equal(trace.beforePath.to,time.to);
  assert.equal(trace.beforePath.question,'Q');
  assert.equal(ctx.pathChanges(trace,{end:'c'}).beforePath,undefined);
});

test('lineage keeps running study nodes and leaves run links to the dashboard', () => {
  const ctx = homeContext({a:{id:'a',name:'Study A',date:'2026-12-05',status:'RUNNING',parents:[]}});
  ctx.history = {state:{lineage:{mode:'all'}}};
  const lineage = ctx.lineagePage();
  assert.match(lineage,/class="overview-node"[^>]*href="\/experiments\/a"/);
  assert.doesNotMatch(lineage,/正在运行|active-strip|href="\/runs\//);
  const runs = ctx.dashboardRuns([{id:'local-1',study_id:'local',state:'RUNNING'},
    {id:'seed',study_id:'a',state:'RUNNING'}, {id:'done',state:'COMPLETED'}]);
  const html = ctx.dashboardLive({...runs,details:[]});
  assert.match(html,/href="\/runs\/local-1"/);
  assert.match(html,/href="\/runs\/seed"/);
  assert.doesNotMatch(html,/\/runs\/done|\/experiments\/a/);
});

test('percentage summaries and registered results keep two decimals', () => {
  const ctx = vm.createContext({document:{getElementById:()=>({addEventListener(){}}),addEventListener(){}}});
  vm.runInContext(readFileSync(join(__dirname,'campaign.js'),'utf8')+script.slice(0,script.indexOf("document.addEventListener('click'")),ctx);
  assert.match(vm.runInContext("metricSummary({metric_label:'验证 (%)',metric:90})",ctx),/90\.00%/);
  assert.match(vm.runInContext("campaignView.results([{id:'r',validation:{'验证 (%)':90}}])",ctx),/90\.00%/);
  assert.match(vm.runInContext("metricSummary({metric:.9,metric_label:'验证',metric_format:{unit:'fraction',precision:3}})",ctx),/90\.000%/);
  assert.match(vm.runInContext("metricSummary({metric_label:'验证 (%)',comparison:[{group:'a',points:[[1,90]]}]})",ctx),/90\.00%/);
  assert.match(vm.runInContext("runTable({metric_label:'验证 (%)'},[],[{group:'no_ib',budget:1,seed:42,points:[[1,90]]}])",ctx),/90\.00%/);
  const merged=vm.runInContext("runTable({metric_label:'验证 (%)'},[{id:'no_ib',seed:42,test:{score:1}},{id:'other',seed:42}],[{group:'no_ib',budget:1,seed:42,points:[[1,90]]}])",ctx);
  assert.equal((merged.match(/<tr/g)||[]).length,3);
  assert.match(merged,/90\.00%/);
  assert.match(merged,/\/runs\/other/);
});
