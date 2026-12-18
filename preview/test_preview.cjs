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
