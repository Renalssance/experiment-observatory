const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, 'preview.js'), 'utf8');
const id = 'example-20261125';

const catalog = Object.fromEntries(Object.entries({
  a: [], b: ['a'], c: ['b'], d: ['c', 'a'], e: ['b'], f: ['e'], g: ['e'], h: ['f','g'], z: [],
}).map(([id,parents]) => [id,{id, parents, date: id === 'd' ? '2026-12-15' : '2026-12-14'}]));
function project(state, records = catalog) {
  return vm.runInNewContext(script.slice(script.indexOf('function projectLineage('), script.indexOf('function overview()')) +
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

async function openDetail(changes) {
  const study = {
    id, name: '示例实验', parents: [], attachments: [], changes,
    status: 'COMPLETED', report: 'REPORT.md',
  };
  const view = {innerHTML: '', addEventListener() {}, querySelector() {}, querySelectorAll: () => []};
  const requests = [];
  const data = {
    '/api/experiments': {studies: {[id]: study}, questions: [], aliases: {}},
    [`/api/experiments/${id}`]: {...study, runs: []},
  };
  vm.runInNewContext(script, {
    document: {
      hidden: false, addEventListener() {}, querySelectorAll: () => [],
      getElementById: name => name === 'view' ? view : null,
    },
    window: {addEventListener() {}, scrollTo() {}},
    location: {pathname: `/experiments/${id}`, search: ''},
    setInterval() {},
    AbortSignal, URLSearchParams,
    campaignView: {status() {}},
    fetch: async url => {
      requests.push(url);
      return {ok: true, json: async () => data[url] || {}};
    },
  });
  await new Promise(setImmediate);
  assert.equal(requests.filter(url=>url===`/api/experiments/${id}`).length, 1);
  assert.equal(requests.some(url=>url.startsWith('/api/live/')),false);
  assert.match(view.innerHTML, /<h1>示例实验<\/h1>/);
  assert.match(view.innerHTML, /实验报告/);
  return view.innerHTML;
}

test('a direct experiment URL renders text changes and its report link', async () => {
  const page = await openDetail(['每源固定 128 个位置', '比较宽度 < 32']);
  assert.ok(page.indexOf('id="results"') > 0);
  assert.ok(page.indexOf('id="results"') < page.indexOf('实验目的'));
  assert.ok(page.indexOf('实验目的') < page.indexOf('关键改动'));
  assert.match(page, /<li>每源固定 128 个位置<\/li>/);
  assert.match(page, /<li>比较宽度 &lt; 32<\/li>/);
});

test('existing tabular experiment changes still render as a comparison', async () => {
  const page = await openDetail([['训练步数', '200', '600', '对齐预算']]);
  assert.match(page, /<summary>逐项对照<\/summary>/);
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

test('time mode falls back once and active strip links individual visible runs', () => {
  const ctx = vm.createContext({document:{getElementById:()=>({addEventListener(){}}),addEventListener(){}}});
  vm.runInContext(script.slice(0, script.indexOf("document.addEventListener('click'")), ctx);
  assert.equal(vm.runInContext("typeof defaultTimeWindow",ctx),'function');
  vm.runInContext("studies={a:{id:'a',date:'2026-12-05',status:'RUNNING'},b:{id:'b',date:''}}",ctx);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2026-12-21')/1000).days",ctx),30);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2026-12-06')/1000).days",ctx),7);
  assert.equal(vm.runInContext("defaultTimeWindow(Date.parse('2027-02-06')/1000).to",ctx),'2026-12-05');
  const html = vm.runInContext("activeContent([{id:'local-1',study_id:'local',state:'RUNNING'}, {id:'seed',study_id:'a',state:'RUNNING'}, {id:'done',state:'COMPLETED'}])",ctx);
  assert.match(html,/href="\/runs\/local-1"/);
  assert.match(html,/href="\/runs\/seed"/);
  assert.doesNotMatch(html,/\/runs\/done|\/experiments\/a/);
  assert.match(vm.runInContext("statusBadge('INTERRUPTED')",ctx),/已中断/);
});

test('percentage summaries and registered results keep two decimals', () => {
  const ctx = vm.createContext({document:{getElementById:()=>({addEventListener(){}}),addEventListener(){}}});
  vm.runInContext(readFileSync(join(__dirname,'campaign.js'),'utf8')+script.slice(0,script.indexOf("document.addEventListener('click'")),ctx);
  assert.match(vm.runInContext("metricSummary({metric_label:'验证 (%)',metric:90})",ctx),/90\.00%/);
  assert.match(vm.runInContext("campaignView.results([{id:'r',validation:{'验证 (%)':90}}])",ctx),/90\.00%/);
  assert.match(vm.runInContext("metricSummary({metric:.9,metric_label:'验证',metric_format:{unit:'fraction',precision:3}})",ctx),/90\.000%/);
  assert.match(vm.runInContext("metricSummary({metric_label:'验证 (%)',comparison:[{group:'a',points:[[1,90]]}]})",ctx),/90\.00%/);
  assert.match(vm.runInContext("runRows([{group:'no_ib',budget:1,seed:42,points:[[1,90]]}],1,{metric_label:'验证 (%)'})",ctx),/90\.00%/);
});
