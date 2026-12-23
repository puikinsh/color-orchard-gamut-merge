import { parse, type AtRule, type Rule } from 'postcss';
import { parseColor, type ParsedColor } from './color.js';
import type { MergeOptions, Side, Token, Value } from './types.js';

export interface Point {
  rule: Rule;
  index: number;
  raw: string;
  color: ParsedColor;
  guard: string | null;
  line: number;
  important: boolean;
}

interface Group {
  token: Token;
  path: string[];
  points: Point[];
}

export interface Entry extends Group {
  base: Point;
  wide?: Point;
  value: Value;
  fallbackKey: string;
}

function isGuard(node: AtRule): boolean {
  if (node.name.toLowerCase() === 'media') {
    return /^\(\s*color-gamut\s*:\s*p3\s*\)$/i.test(node.params);
  }
  if (node.name.toLowerCase() !== 'supports') return false;
  const probe = /^\(\s*color\s*:\s*(.+)\)$/is.exec(node.params);
  const kind = probe && parseColor(probe[1].trim())?.kind;
  return kind === 'oklab' || kind === 'oklch' || kind === 'display-p3';
}

function guardFor(color: ParsedColor, options: MergeOptions): string {
  if (options.guard === 'p3') return '@media (color-gamut: p3)';
  const probe = color.kind === 'display-p3' ? 'color(display-p3 0 0 0)' : color.kind + '(0% 0 0)';
  return '@supports (color: ' + probe + ')';
}

function pair(group: Group, options: MergeOptions): Entry | null {
  const bases: Point[] = [];
  const originals: Point[] = [];
  for (const point of group.points) {
    if (point.important !== group.points[0].important) return null;
    const { kind } = point.color;
    const bucket = kind === 'hex' || kind === 'rgb' ? bases : originals;
    if (bucket === bases && point.guard) return null;
    if (bucket.length && (bucket[0].color.key !== point.color.key || bucket[0].guard !== point.guard)) {
      return null;
    }
    bucket.push(point);
  }
  const wide = originals.at(-1);
  const base = bases.at(-1) ?? wide!;
  // Never move a lone conditional color outside its condition or reverse the cascade.
  if ((!bases.length && wide?.guard) || (wide && base !== wide && group.points.at(-1) !== wide)
    || (wide && !wide.guard && wide.rule !== base.rule)) {
    return null;
  }
  const fallback = base.color.kind === 'hex' ? base.raw : base.color.hex;
  const value = {
    fallback, original: wide?.raw ?? null, line: base.line,
    outside: wide?.color.outside ?? base.color.outside,
    guard: wide ? wide.guard ?? guardFor(wide.color, options) : null,
  };
  return { ...group, base, wide, value, fallbackKey: base.color.hex };
}

const conditions = new Set(['layer', 'media', 'supports', 'container', 'scope', 'starting-style']);

export function read(css: string, side: Side, options: MergeOptions, warnings: string[], localLayers?: string[]) {
  if (typeof css !== 'string') throw new TypeError(side + ' CSS must be a string');
  if (css.length > 2_000_000) throw new RangeError(side + ' CSS exceeds 2 million characters');
  // Do not load source maps, external files or imports from either stylesheet.
  const root = parse(css, { from: undefined, map: false });
  const layerOrder = root.nodes.filter(n => n.type === 'atrule' && n.name.toLowerCase() === 'layer' && !n.nodes)
    .map(n => n.toString());
  const incompatibleLayers = localLayers && layerOrder.length && JSON.stringify(localLayers) !== JSON.stringify(layerOrder);
  const groups = new Map<string, Group>();
  const blocked = new Set<string>();
  let count = 0;
  let budget = 16_000_000;

  function visit(rule: Rule, ancestors: AtRule[], nested: boolean) {
    const selectors = [...new Set(rule.selectors)];
    const last = ancestors.at(-1);
    const guard = last && isGuard(last) ? '@' + last.name + ' ' + last.params : null;
    const path = (guard ? ancestors.slice(0, -1) : ancestors)
      .map(node => '@' + node.name + (node.params ? ' ' + node.params : ''));
    const scope = path.join(' → ');
    const keyPath = path.map(header => header.replace(/^@\S+/, name => name.toLowerCase()));
    const layered = ancestors.some(node => node.name.toLowerCase() === 'layer');
    const unsupported = nested || rule.nodes.some(n => n.type === 'rule' || n.type === 'atrule')
      || (layered && incompatibleLayers) || ancestors.some(node =>
        !conditions.has(node.name.toLowerCase()) || (node.name.toLowerCase() === 'layer' && !node.params));
    rule.nodes.forEach((decl, index) => {
      if (decl.type !== 'decl' || !decl.prop.startsWith('--')) return;
      const name = decl.prop;
      const line = decl.source!.start!.line;
      const where = side + ':' + line + ' ' + name;
      count += selectors.length;
      budget -= (scope.length + name.length + decl.value.length + (guard?.length ?? 0)) * selectors.length + rule.selector.length;
      if (count > 25_000 || budget < 0) throw new RangeError(side + ' CSS exceeds the token expansion limit');
      if (unsupported || selectors.some(s => !s)) {
        if (!nested) for (const selector of selectors) blocked.add(JSON.stringify([keyPath, selector, name]));
        warnings.push(where + (layered && incompatibleLayers ? ' skipped due to different layer order'
          : ' skipped in a nested rule, anonymous layer or unsupported scope'));
        return;
      }
      const raw = decl.value.trim();
      const color = parseColor(raw, options.mapping);
      const safe = color && !decl.raws.value?.raw.includes('/*') && !name.includes('\\');
      if (!safe && (side === 'incoming' || /^(#|oklab|oklch|rgb|color\(|var\()/i.test(raw))) {
        warnings.push(where + ' skipped, expected a single literal color');
      }
      for (const selector of selectors) {
        const id = JSON.stringify([keyPath, selector, name]);
        if (!color || !safe) {
          blocked.add(id);
          continue;
        }
        let group = groups.get(id);
        if (!group) {
          group = { token: { id, name, selector, scope }, path, points: [] };
          groups.set(id, group);
        }
        group.points.push({ rule, index, line, guard, color, raw, important: !!decl.important });
      }
    });
  }

  function walk(nodes: typeof root.nodes, ancestors: AtRule[], nested: boolean, depth: number) {
    if (depth > 40) throw new RangeError(side + ' CSS exceeds 40 levels of nesting');
    for (const node of nodes) {
      if (node.type === 'rule') {
        visit(node, ancestors, nested);
        walk(node.nodes, ancestors, true, depth + 1);
      } else if (node.type === 'atrule' && node.nodes) {
        walk(node.nodes, [...ancestors, node], nested, depth + 1);
      } else if (node.type === 'decl' && node.prop.startsWith('--') && !nested) {
        warnings.push(side + ':' + node.source!.start!.line + ' ' + node.prop + ' skipped outside a style rule');
      }
    }
  }
  walk(root.nodes, [], false, 0);
  const entries = new Map<string, Entry>();
  for (const [id, group] of groups) {
    const entry = blocked.has(id) ? null : pair(group, options);
    if (entry) entries.set(id, entry);
    else {
      blocked.add(id);
      warnings.push(side + ':' + group.points[0].line + ' ' + group.token.name +
        ' skipped, ambiguous declarations or conditional color without a base in ' + group.token.selector);
    }
  }
  return { entries, blocked, layerOrder };
}
