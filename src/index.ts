import { read, type Entry } from './read.js';
import { Writer } from './write.js';
import type { Choice, MergeOptions, MergeResult, Side, Value } from './types.js';

export * from './color.js';
export type * from './types.js';

function sides(choice: Choice) {
  const valid = (value: Side) => value === 'local' || value === 'incoming';
  if (valid(choice as Side)) return { fallback: choice as Side, original: choice as Side };
  if (choice && typeof choice === 'object' && valid(choice.fallback) && valid(choice.original)) return choice;
  throw new TypeError('Expected local, incoming or a choice with both fallback and original sides');
}

function validate(options: MergeOptions) {
  if (options.guard !== undefined && !['supports', 'p3'].includes(options.guard)) {
    throw new TypeError('Expected guard supports or p3');
  }
  if (options.mapping !== undefined && !['chroma', 'css'].includes(options.mapping)) {
    throw new TypeError('Expected mapping chroma or css');
  }
  if (options.resolve !== undefined) sides(options.resolve);
  if (options.choices !== undefined) {
    if (!options.choices || typeof options.choices !== 'object' || Array.isArray(options.choices)) {
      throw new TypeError('Expected an object mapping conflict IDs to choices');
    }
    Object.values(options.choices).forEach(sides);
  }
}

function same(a: Entry, b: Entry): boolean {
  if (a.fallbackKey !== b.fallbackKey || a.wide?.color.key !== b.wide?.color.key) return false;
  if (a.value.guard === b.value.guard) return true;
  // Equivalent polar and Cartesian colors can generate different syntax probes.
  // Respect two explicit author conditions and never equate a display query with a syntax test.
  const ok = (item: Entry) => /^@supports\s*\(\s*color\s*:\s*okl(ch|ab)\(/i.test(item.value.guard ?? '');
  return (!a.wide?.guard || !b.wide?.guard) && ok(a) && ok(b);
}

function run(local: string, incoming: string | null, options: MergeOptions): MergeResult {
  validate(options);
  const result: MergeResult = { css: null, conflicts: [], pending: [], changes: [], warnings: [],
    stats: { added: 0, updated: 0, unchanged: 0, pending: 0 } };
  const { stats, warnings, changes } = result;
  const target = read(local, 'local', options, warnings);
  const source = incoming === null ? target : read(incoming, 'incoming', options, warnings, target.layerOrder);
  const writer = new Writer();
  for (const [id, entry] of source.entries) {
    const { token } = entry;
    const before = target.entries.get(id);
    if (target.blocked.has(id) || (before && before.base.important !== entry.base.important)) {
      warnings.push('Skipped ' + token.name + ' in ' + token.selector + ' due to a local collision or different !important priority');
      continue;
    }
    if (!before) {
      writer.add(entry, entry.value);
      changes.push({ ...token, kind: 'add', before: null, after: entry.value });
      stats.added++;
      continue;
    }
    let after: Value = before.value;
    if (incoming !== null && !same(before, entry)) {
      result.conflicts.push({ ...token, local: before.value, incoming: entry.value });
      const choice = options.choices && Object.hasOwn(options.choices, id) ? options.choices[id] : options.resolve;
      if (choice === undefined) {
        result.pending.push(id);
        changes.push({ ...token, kind: 'pending', before: before.value, after: null });
        stats.pending++;
        continue;
      }
      const { fallback, original } = sides(choice);
      const values = { local: before.value, incoming: entry.value };
      after = { ...values[original], fallback: values[fallback].fallback, line: before.value.line };
    }
    const convert = incoming === null && !!before.wide && !before.wide.guard;
    const changed = convert || after.fallback !== before.value.fallback ||
      after.original !== before.value.original || after.guard !== before.value.guard;
    if (changed) {
      writer.update(before, after);
      stats.updated++;
    } else stats.unchanged++;
    changes.push({ ...token, kind: convert ? 'convert' : changed ? 'update' : 'keep', before: before.value, after });
  }
  if (stats.pending === 0) result.css = writer.finish(local);
  return result;
}

/** Add sRGB fallback declarations and guard literal modern colors in one stylesheet. */
export function addFallbacks(css: string, options: MergeOptions = {}): MergeResult {
  return run(css, null, options);
}

/** Review the incoming tokens. CSS is available only after resolving every conflict. */
export function mergeCss(local: string, incoming: string, options: MergeOptions = {}): MergeResult {
  if (typeof incoming !== 'string') throw new TypeError('incoming CSS must be a string');
  return run(local, incoming, options);
}
