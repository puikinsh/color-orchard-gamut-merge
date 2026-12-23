import { addFallbacks, mergeCss } from '../src/index.js';
import type { Choice, Conflict, MergeOptions, MergeResult, Side, Token, Value } from '../src/types.js';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const area = (id: string) => el<HTMLTextAreaElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const button = (id: string) => el<HTMLButtonElement>(id);
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const part = document.createElement(tag);
  part.textContent = text;
  part.className = className;
  return part;
}
const fields = ['fallback', 'original'] as const;
type Field = typeof fields[number];
type Row = Partial<Record<Field, Side>>;
const sides = ['local', 'incoming'] as const;
const samples: Record<string, [string, string]> = {
  brand: [
    `:root {
  --brand: #156448;
  --mist: #4863bd80;
}
@supports (color: oklch(0% 0 0)) {
  :root {
    --brand: oklch(45% 0.09 163);
    --mist: oklch(54% 0.14 268 / 50%);
  }
}`,
    `:root {
  --brand: #057c5e;
  --mist: #7c54c499;
  --sun: #f9ae3a;
}
@supports (color: oklch(0% 0 0)) {
  :root {
    --brand: oklch(52% 0.18 162);
    --mist: oklch(58% 0.21 298 / 60%);
  }
}`,
  ],
  themes: [
    `:root { --ink: #12345680; }
[data-theme="dark"] { --ink: #ffdda6; }

@supports (color: oklch(0% 0 0)) {
  :root { --ink: oklch(32% 0.07 250 / 50%); }
  [data-theme="dark"] {
    --ink: oklch(91% 0.08 80);
  }
}`,
    `:root { --ink: #213568cc; }
[data-theme="dark"] { --ink: #fcbab5; }

@supports (color: oklch(0% 0 0)) {
  :root { --ink: oklch(35% 0.13 260 / 80%); }
  [data-theme="dark"] {
    --ink: oklch(85% 0.1 24);
  }
}`,
  ],
  wide: [
    `:root {
  --leaf: oklch(69% 0.28 144);
  --plum: oklab(0.52 0.21 -0.14 / 75%);
  --petal: color(display-p3 1 0.2 0.25);
}
.card { color: var(--leaf); }`, '',
  ],
};
const choices = new Map<string, Row>();
// Textareas normalize CRLF on assignment. Preserve unedited UTF-8 bytes for downloads.
const uploaded: Partial<Record<Side, string>> = {};
const hexOnly = (row: Conflict) => !row.local.original && !row.incoming.original;
let report: MergeResult | null = null;
let conflicts: Conflict[] = [];
let page = 0;
const pageSize = 8;
const single = () => input('convert').checked;
const displayScope = (token: Token) => [token.scope, token.selector].filter(Boolean).join(' → ');
const nameFor = (field: Field) => field === 'fallback' ? 'HEX fallback' : 'Original';
const sideName = (side: Side) => side === 'local' ? 'Local' : 'Incoming';
const key = (i: number, field: Field) => 'pick-' + i + '-' + field;
function resolved() {
  const complete: Record<string, Choice> = Object.create(null);
  for (const conflict of conflicts) {
    const { fallback, original } = choices.get(conflict.id) ?? {};
    if (fallback && hexOnly(conflict)) complete[conflict.id] = fallback;
    else if (fallback && original) complete[conflict.id] = { fallback, original };
  }
  return complete;
}

// Only draw validated literal colors into detached swatches. User rules, URL
// values, selectors and declarations never become HTML or document styles.
function swatch(color: string) {
  const canvas = node('canvas');
  canvas.width = canvas.height = 36;
  canvas.setAttribute('aria-hidden', 'true');
  if (/^(?:#[a-f0-9]{3,8}|(?:oklab|oklch|color)\([a-z0-9./% +\-\s]+\))$/i.test(color)) {
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

function option(i: number, field: Field, side: Side, value: Value) {
  const label = node('label', '', 'option');
  const radio = node('input');
  radio.type = 'radio';
  radio.name = key(i, field);
  radio.value = side;
  const color = value[field];
  const info = node('span');
  info.append(node('span', sideName(side) + ' · base on line ' + value.line, 'sub'),
    node('code', color ?? 'No original · HEX only'));
  if (field === 'original' && color) {
    if (value.outside) info.append(node('span', 'Outside sRGB', 'outside'));
    if (value.guard) info.append(node('span', value.guard, 'sub'));
  }
  label.append(radio);
  if (color) label.append(swatch(color));
  label.append(info);
  radio.addEventListener('change', () => {
    const id = conflicts[i].id;
    choices.set(id, { ...choices.get(id), [field]: side });
    run(false);
  });
  return label;
}

function drawRows() {
  const list = el('conflicts');
  list.replaceChildren();
  const start = page * pageSize;
  for (let i = start; i < Math.min(start + pageSize, conflicts.length); i++) {
    const conflict = conflicts[i];
    const card = node('article', '', 'conflict card');
    const bar = node('div', '', 'bar');
    const title = node('h3');
    title.id = 'title-' + i;
    title.append(node('code', conflict.name), node('span', displayScope(conflict), 'scope'));
    const status = node('span', '', 'decision');
    status.id = 'decision-' + i;
    bar.append(title, status);
    card.append(bar);
    for (const field of fields) {
      if (field === 'original' && hexOnly(conflict)) continue;
      const group = node('fieldset');
      const legend = node('legend', nameFor(field));
      legend.append(node('span', ' for ' + conflict.name + ' in ' + displayScope(conflict), 'sr'));
      const grid = node('div', '', 'grid');
      for (const side of sides) grid.append(option(i, field, side, conflict[side]));
      group.append(legend, grid);
      card.append(group);
    }
    list.append(card);
  }
  el('pager').hidden = conflicts.length <= pageSize;
  button('prev').disabled = page === 0;
  button('next').disabled = start + pageSize >= conflicts.length;
  el('pages').textContent = 'Page ' + (page + 1) + ' of ' + Math.ceil(conflicts.length / pageSize);
  syncRows();
}

function syncRows() {
  select('bulk-original').disabled = conflicts.every(hexOnly);
  for (const field of fields) {
    const all = conflicts.length && choices.get(conflicts[0].id)?.[field];
    select('bulk-' + field).value = all && conflicts.every(c => choices.get(c.id)?.[field] === all) ? all : '';
  }
  for (let i = page * pageSize; i < Math.min((page + 1) * pageSize, conflicts.length); i++) {
    const row = choices.get(conflicts[i].id) ?? {};
    const status = el('decision-' + i);
    const originalReady = !!row.original || hexOnly(conflicts[i]);
    status.textContent = !row.fallback && !originalReady ? 'Choose both' : !row.fallback ? 'Choose HEX' : !originalReady ? 'Choose original' : 'Resolved';
    status.classList.toggle('done', !!row.fallback && originalReady);
    for (const field of fields) {
      for (const item of document.querySelectorAll<HTMLInputElement>('input[name="' + key(i, field) + '"]')) {
        item.checked = item.value === row[field];
      }
    }
  }
}

function updateChanges() {
  const list = el('change-list');
  list.replaceChildren();
  if (!report || !el<HTMLDetailsElement>('changes').open) return;
  const verbs = { add: 'Add', update: 'Update', keep: 'Keep', convert: 'Convert', pending: 'Review' };
  const display = (v: Value) => [v.fallback, v.original].filter(Boolean).join(' + ');
  for (const change of report.changes) {
    const item = node('li');
    const title = verbs[change.kind] + ' ' + change.name + ' · ' + displayScope(change);
    item.append(node('strong', title));
    const label = [change.before && display(change.before), change.after && display(change.after)].filter(Boolean);
    item.append(node('code', [...new Set(label)].join(' → ')));
    list.append(item);
  }
}

function showOutput() {
  const ready = !!report?.css?.trim();
  const logged = !!report?.changes.length;
  for (const id of ['copy', 'download']) button(id).disabled = !ready;
  el('action').textContent = '';
  area('output').value = report?.css ?? '';
  area('output').hidden = !ready;
  el('output-help').textContent = ready ? 'Preview only. Your original files stay untouched.' :
    report?.pending.length ? 'Resolve each conflict to enable the download.' : 'Enter valid CSS above to preview your output.';
  const reuse = ready && !!conflicts.length;
  el('reuse').hidden = !reuse;
  el('changes').hidden = !logged;
  if (logged) el('change-count').textContent = 'Review token changes (' + report!.changes.length + ')';
  updateChanges();
  el('command-help').textContent = reuse ? 'Download the choices above and run this command with the same input files.' :
    single() ? 'Generate a new stylesheet with fallbacks.' : 'Check for conflicts before writing any CSS.';
  const cli = 'npx color-orchard-gamut-merge local.css';
  const options = ' --mapping ' + select('mapping').value + ' --guard ' + select('guard').value;
  el('command').textContent = cli + (single() ? '' : ' incoming.css') + options +
    (reuse ? ' --choices choices.json --out merged.css' : single() ? ' --out compatible.css' : ' --json');
}

function run(reset: boolean) {
  if (reset) {
    page = 0;
    conflicts = [];
    choices.clear();
  }
  report = null;
  el('messages').replaceChildren();
  el('warnings').hidden = true;
  el('summary').classList.remove('error');
  try {
    const local = uploaded.local ?? area('local').value;
    const incoming = uploaded.incoming ?? area('incoming').value;
    if (!local.trim() || (!single() && !incoming.trim())) throw Error(single() ? 'Enter CSS to add fallbacks.' : 'Enter CSS in both editors to compare them.');
    const options: MergeOptions = {
      mapping: select('mapping').value as MergeOptions['mapping'],
      guard: select('guard').value as MergeOptions['guard'],
      choices: resolved(),
    };
    report = single() ? addFallbacks(local, options) : mergeCss(local, incoming, options);
    if (reset) conflicts = report.conflicts;
    const { added, updated, unchanged, pending } = report.stats;
    el('status').textContent = pending ? pending + (pending === 1 ? ' conflict needs a choice' : ' conflicts need choices') :
      !report.changes.length ? 'No matching color tokens' : 'CSS ready to review';
    el('counts').textContent = added + ' added · ' + updated + ' updated · ' + unchanged + ' unchanged';
    if (report.warnings.length) {
      const count = report.warnings.length;
      el('warnings').hidden = false;
      el('warning-count').textContent = count + (count === 1 ? ' warning' : ' warnings') + ' · Check skipped declarations';
      el('messages').append(...report.warnings.map(w => node('li', w)));
    }
  } catch (error) {
    el('summary').classList.add('error');
    el('status').textContent = error instanceof Error ? error.message : 'Check your CSS syntax.';
    el('counts').textContent = 'No CSS exported.';
  }
  el('review').hidden = !conflicts.length;
  if (reset) drawRows();
  else syncRows();
  const next = el<HTMLAnchorElement>('jump');
  next.hidden = !report;
  next.href = report?.pending.length ? '#review' : '#result';
  next.textContent = report?.pending.length ? 'Review choices ↓' : 'See output ↓';
  showOutput();
}

function mode() {
  el('incoming-box').hidden = single();
  el('editors').classList.toggle('single', single());
  el('hint').textContent = single()
    ? 'Convert literal OKLCH, OKLab and Display P3 custom properties in one file. Existing guards stay in place.'
    : 'Match each custom property by its exact selector and conditions. Local styles stay in place. Only supported color tokens come from the incoming file.';
  run(true);
}

const reads = { local: 0, incoming: 0 };
function example(name: string) {
  const [local, incoming] = samples[name];
  ++reads.local;
  ++reads.incoming;
  delete uploaded.local;
  delete uploaded.incoming;
  area('local').value = local;
  area('incoming').value = incoming;
  input(incoming ? 'merge' : 'convert').checked = true;
  select('guard').value = 'supports';
  select('mapping').value = 'chroma';
  el('files').textContent = '';
  mode();
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-example]')) {
  btn.addEventListener('click', () => example(btn.dataset.example!));
}
for (const id of ['merge', 'convert', 'mapping', 'guard']) el(id).addEventListener('change', mode);
for (const side of sides) {
  area(side).addEventListener('input', () => {
    ++reads[side];
    delete uploaded[side];
    el('files').textContent = '';
    run(true);
  });
  const control = input('file-' + side);
  control.addEventListener('change', async () => {
    const file = control.files?.[0];
    if (!file) return;
    const seq = ++reads[side];
    control.value = '';
    try {
      if (!/\.css$/i.test(file.name)) throw Error('Choose a .css file.');
      if (file.size > 8_000_000) throw Error('CSS exceeds the two million character limit.');
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
      if (seq !== reads[side]) return;
      uploaded[side] = text;
      area(side).value = text;
      el('files').textContent = sideName(side) + ' file loaded · ' + file.name;
      run(true);
    } catch (error) {
      if (seq === reads[side]) el('files').textContent = error instanceof Error ? error.message : 'Could not open this file.';
    }
  });
}

for (const field of fields) {
  const bulk = select('bulk-' + field);
  bulk.addEventListener('change', () => {
    const value = bulk.value as Side;
    for (const { id } of conflicts) {
      const row = { ...choices.get(id) };
      if (value) row[field] = value;
      else delete row[field];
      choices.set(id, row);
    }
    run(false);
  });
}
button('clear').addEventListener('click', () => run(true));
for (const id of ['prev', 'next']) button(id).addEventListener('click', () => {
  page += id === 'next' ? 1 : -1;
  drawRows();
  el('review').focus();
});
el('changes').addEventListener('toggle', updateChanges);

function download(name: string, type: string, data: string) {
  const a = node('a');
  a.download = name;
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
button('choices').addEventListener('click', () => {
  if (report?.css) download('choices.json', 'application/json', JSON.stringify(resolved(), null, 2) + '\n');
});
button('download').addEventListener('click', () => {
  if (report?.css) download(single() ? 'compatible.css' : 'merged.css', 'text/css;charset=utf-8', report.css);
});
button('copy').addEventListener('click', async () => {
  const css = report?.css;
  if (!css) return;
  try {
    await navigator.clipboard.writeText(css);
    if (css === report?.css) el('action').textContent = 'CSS copied.';
  } catch {
    if (css !== report?.css) return;
    area('output').focus();
    area('output').select();
    el('action').textContent = 'CSS selected. Use your device’s Copy command.';
  }
});
example('brand');
