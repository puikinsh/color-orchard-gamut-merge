import type { AtRule, Rule } from 'postcss';
import type { Value } from './types.js';
import type { Entry, Point } from './read.js';

interface Edit {
  index: number;
  text: string | null;
  extra?: string;
  guard?: string;
}
interface Block {
  path: string[];
  selector: string;
  base: string[];
  guards: Map<string, string[]>;
}

function pushGuard(guards: Block['guards'], guard: string, text: string) {
  const values = guards.get(guard) ?? [];
  values.push(text);
  guards.set(guard, values);
}

function render(block: Block, indent: string, nl: string): string {
  const lines: string[] = [];
  let depth = 0;
  const line = (s: string) => lines.push(indent + '  '.repeat(depth) + s);
  const open = (s: string) => { line(s + ' {'); depth++; };
  const close = () => { depth--; line('}'); };
  const rule = (values: string[]) => {
    open(block.selector);
    values.forEach(line);
    close();
  };
  block.path.forEach(open);
  if (block.base.length) rule(block.base);
  for (const [guard, values] of block.guards) {
    open(guard);
    rule(values);
    close();
  }
  block.path.forEach(close);
  return lines.join(nl);
}

type Edits = Map<string, Edit[]>;

// Split a selector list only when the reviewed decisions for its members differ.
function rewrite(rule: Rule, edits: Edits, indent: string, nl: string) {
  const variants = new Map<string, { selectors: string[]; ops: Edit[] }>();
  for (const selector of rule.selectors) {
    const ops = edits.get(selector) ?? [];
    const key = JSON.stringify(ops);
    const group = variants.get(key) ?? { selectors: [], ops };
    group.selectors.push(selector);
    variants.set(key, group);
  }
  const parts: string[] = [];
  const length = rule.source!.end!.offset - rule.source!.start!.offset;
  if (length * variants.size > 16_000_000) throw new RangeError('Selector expansion too large');
  for (const { selectors, ops } of variants.values()) {
    const clone = rule.clone();
    if (variants.size > 1) clone.selector = selectors.join(', ');
    const guards: Block['guards'] = new Map();
    const removed = new Set<number>();
    for (const edit of ops) {
      const node = clone.nodes[edit.index];
      if (node.type !== 'decl') throw new Error('Invalid declaration index');
      if (edit.text === null) removed.add(edit.index);
      else {
        node.value = edit.text;
        if (edit.extra && edit.guard) pushGuard(guards, edit.guard, edit.extra);
      }
    }
    clone.nodes = clone.nodes.filter((_, i) => !removed.has(i));
    if (clone.nodes.length) parts.push(clone.toString());
    if (guards.size) {
      parts.push(render({ selector: clone.selector, path: [], base: [], guards }, indent, nl).slice(indent.length));
    }
  }
  return parts.join(nl + indent);
}

export class Writer {
  private rules = new Map<Rule, Edits>();
  private guards = new Map<AtRule, Block[]>();
  private additions: { offset: number; entry: Entry; guard: string | null; text: string }[] = [];

  add(entry: Entry, value: Value) {
    const { name } = entry.token;
    const suffix = entry.base.important ? ' !important;' : ';';
    this.additions.push({ offset: entry.base.rule.source!.start!.offset, entry, guard: null,
      text: name + ': ' + value.fallback + suffix });
    if (entry.wide && value.original && value.guard) {
      this.additions.push({ offset: entry.wide.rule.source!.start!.offset, entry, guard: value.guard,
        text: name + ': ' + value.original + suffix });
    }
  }

  // A guarded original can occur well after its base. Retain the cascade order of both.
  private blocks() {
    const blocks: Block[] = [];
    let lastOffset = -1;
    for (const { offset, entry, guard, text } of this.additions.sort((a, b) => a.offset - b.offset)) {
      const { selector } = entry.token;
      let block = blocks.at(-1);
      if (!block || block.selector !== selector || offset !== lastOffset) {
        block = { selector, path: entry.path, base: [], guards: new Map() };
        blocks.push(block);
        lastOffset = offset;
      }
      if (guard) pushGuard(block.guards, guard, text);
      else block.base.push(text);
    }
    return blocks;
  }

  update(entry: Entry, value: Value) {
    const { base, wide, token } = entry;
    const set = (p: Point, text: string | null, extra?: string) => {
      const edits = this.rules.get(p.rule) ?? new Map<string, Edit[]>();
      const changes = edits.get(token.selector) ?? [];
      changes.push({ index: p.index, text, extra, guard: value.guard ?? undefined });
      edits.set(token.selector, changes);
      this.rules.set(p.rule, edits);
    };
    const reuse = !!(wide && value.original && wide.guard && wide.guard === value.guard);
    const extra = value.original && !reuse ? token.name + ': ' + value.original +
      (base.important ? ' !important;' : ';') : undefined;
    if (wide?.guard && extra && value.guard && wide.rule.parent?.type === 'atrule') {
      // Changing the type of guard must not move this override ahead of intervening rules.
      const wrapper = wide.rule.parent;
      const blocks = this.guards.get(wrapper) ?? [];
      let block = blocks.at(-1);
      if (!block || block.selector !== token.selector) {
        block = { selector: token.selector, path: [], base: [], guards: new Map() };
        blocks.push(block);
      }
      pushGuard(block.guards, value.guard, extra);
      this.guards.set(wrapper, blocks);
      set(base, value.fallback);
    } else set(base, value.fallback, extra);
    for (const point of entry.points) {
      if (point !== base) set(point, point === wide && reuse ? value.original : null);
    }
  }

  finish(source: string) {
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    const offset = source.startsWith('\uFEFF') ? 1 : 0;
    const parts: string[] = [];
    let cursor = 0;
    const start = (node: Rule | AtRule) => node.source!.start!.offset + offset;
    const end = (node: Rule | AtRule) => node.source!.end!.offset + offset;
    const indent = (node: Rule | AtRule) => node.raws.before?.match(/[ \t]*$/)?.[0] ?? '';
    const edits = new Map<Rule | AtRule, string>();
    const wrappers = new Set<AtRule>();
    for (const [rule, ops] of this.rules) {
      const replacement = rewrite(rule, ops, indent(rule), nl);
      edits.set(rule, replacement);
      if (!replacement && rule.parent?.type === 'atrule') wrappers.add(rule.parent);
    }
    // Drop an emptied wrapper only when it has no other rules or comments.
    for (const wrapper of wrappers) {
      if (wrapper.nodes?.every(n => n.type === 'rule' && edits.get(n) === '')) {
        for (const child of wrapper.nodes) if (child.type === 'rule') edits.delete(child);
        edits.set(wrapper, '');
      }
    }
    const patches = [...edits].map(([node, text]) => ({ from: start(node), to: end(node), text }));
    for (const [wrapper, blocks] of this.guards) {
      const at = end(wrapper);
      const next = blocks.map(block => render(block, indent(wrapper), nl)).join(nl);
      patches.push({ from: at, to: at, text: nl + next });
    }
    for (const { from, to, text } of patches.sort((a, b) => a.from - b.from || a.to - b.to)) {
      parts.push(source.slice(cursor, from), text);
      cursor = to;
    }
    parts.push(source.slice(cursor));
    let css = parts.join('');
    if (this.additions.length) {
      if (css && !css.endsWith('\n')) css += nl;
      css += this.blocks().map(block => render(block, '', nl)).join(nl) + nl;
    }
    return css;
  }
}
