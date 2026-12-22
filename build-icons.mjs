import { readFile, writeFile } from 'node:fs/promises';
import { lineIconMarkup } from 'kubai-icons/runtime';

// Embed only the icons used by the static observatory so it can run offline.
const names = [
  'layout-grid', 'network', 'list', 'square-activity', 'panel-left-close',
  'panel-left-open', 'rotate-cw', 'calendar', 'search', 'chevron-left',
  'chevron-right', 'chevron-down', 'arrow-left', 'arrow-right', 'arrow-up-right',
  'arrow-left-right', 'plus', 'minus', 'route', 'more-horizontal',
  'check', 'monitor', 'server', 'locate', 'copy',
  'table-of-contents', 'download', 'external-link', 'maximize', 'minimize',
  'x',
];
const symbols = [];
const effects = {};
for (const name of names) {
  const { default: icon } = await import(`kubai-icons/line/icons/${name}`);
  const id = `kubai-${name}`;
  effects[name] = icon.line.fx;
  const layers = lineIconMarkup(icon, { strokeWidth: 1.75 }).replaceAll('__K__', id);
  symbols.push(`<symbol id="${id}" viewBox="${icon.viewBox}">${layers}</symbol>`);
}
const template = new URL('./preview/index.html', import.meta.url);
const source = await readFile(template, 'utf8');
const region = /<!-- Kubai icons -->[\s\S]*?<!-- End Kubai icons -->/;
if (!region.test(source)) throw new Error('Missing icon sprite placeholder');
const license = await readFile(new URL('./node_modules/kubai-icons/LICENSE', import.meta.url), 'utf8');
// The pinned package ships its line animation engine as a standalone ES module.
const engine = await readFile(new URL('./node_modules/kubai-icons/dist/line-motion.js', import.meta.url), 'utf8');
const entry = await readFile(new URL('./icon-motion.mjs', import.meta.url), 'utf8');
const exports = engine.match(/export\s*\{([^}]+)\};?\s*$/);
const attach = exports?.[1].split(',').map(part => part.trim().split(/\s+as\s+/)).find(parts => parts.at(-1) === 'attach')?.[0];
if (!attach) throw new Error('Kubai line motion engine has no attach export');
// Serve the offline engine through the existing same-origin application script.
const app = new URL('./static/app.js', import.meta.url);
const marker = '// Generated Kubai icon motion';
const application = (await readFile(app, 'utf8')).split(marker)[0].trimEnd();
const runtime = [engine.slice(0, exports.index), entry, `enableIconMotion(${attach}, ${JSON.stringify(effects)});`].join('\n');
await writeFile(app, `${application}\n\n${marker}\n;(() => {\n${runtime}\n})();\n`);
const sprite = `<!-- Kubai icons -->\n<!-- ${license.trim()} -->\n<svg aria-hidden="true" width="0" height="0" class="kubai-sprite"><defs>\n${symbols.join('\n')}\n</defs></svg>\n<!-- End Kubai icons -->`;
await writeFile(template, source.replace(region, () => sprite));
