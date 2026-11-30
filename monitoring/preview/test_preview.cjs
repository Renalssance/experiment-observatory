const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, 'preview.js'), 'utf8');
const id = 'example-20261125';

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
  assert.ok(requests.includes(`/api/experiments/${id}`), 'direct navigation must request run details');
  assert.match(view.innerHTML, /<h1>示例实验<\/h1>/);
  assert.match(view.innerHTML, /实验报告/);
  return view.innerHTML;
}

test('a direct experiment URL renders text changes and its report link', async () => {
  const page = await openDetail(['每源固定 128 个位置', '比较宽度 < 32']);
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
  const ctx = vm.createContext({document: {getElementById() {}}});
  vm.runInContext(helpers, ctx);
  assert.match(vm.runInContext("legend(['no_ib','full_ib'])", ctx), /stroke="var\(--orange\)"/);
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
  const ctx = vm.createContext({document: {getElementById() {}}, study});
  vm.runInContext(helpers, ctx);
  const summary = vm.runInContext('metricSummary(study)', ctx);
  const [completed, partial] = summary.split('未完成运行的最近采样');
  assert.match(completed, /29\.82.*single.*第 100 步/);
  assert.doesNotMatch(completed, /33\.28/);
  assert.match(partial, /33\.28.*batch.*失败.*第 50 步/);
});
