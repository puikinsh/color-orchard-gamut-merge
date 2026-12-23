import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { mergeCss, addFallbacks } from '../dist/index.js';

const read = file => readFileSync(new URL('../examples/' + file, import.meta.url), 'utf8');
const local = read('local.css');
const incoming = read('incoming.css');
const split = { fallback: 'local', original: 'incoming' };

test('review before writing and apply a single exception to a split decision', () => {
  const review = mergeCss(local, incoming);
  assert.equal(review.css, null);
  assert.deepEqual(review.stats, { added: 1, pending: 2, updated: 0, unchanged: 0 });
  assert.equal(review.conflicts[0].local.line, 3);
  assert.equal(review.conflicts[0].incoming.line, 2);
  assert.deepEqual(review.pending, review.conflicts.map(c => c.id));
  const options = { resolve: split, choices: { [review.pending[1]]: 'incoming' } };
  const result = mergeCss(local, incoming, options);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.stats, { added: 1, pending: 0, updated: 2, unchanged: 0 });
  assert.match(result.css, /--brand: #12345680;\n  --gap: 8px;/);
  assert.match(result.css, /--brand: oklab\(\.48 -\.04 -\.18 \/ 50%\);/);
  assert.match(result.css, /--brand: #CCF6ED;/);
  assert.match(result.css, /--brand: oklch\(93% \.07 175\);/);
  assert.match(result.css, /--accent: #[\dA-F]{6}BF;/);
  assert.match(result.css, /--accent: color\(display-p3 1 0.3 0.2 \/ 75%\)/);
  assert.equal(mergeCss(result.css, incoming, options).css, result.css);
  assert.equal(mergeCss(local, incoming, { resolve: 'local' }).css.startsWith(local), true);
  assert.equal(addFallbacks(result.css).css, result.css);
});

test('same OKLab and OKLCH values do not conflict, including exact opacity', () => {
  const x = ':root { --a: oklch(70% .4 30 / .5); }';
  const y = ':root { --a: oklab(.7 .3464101615137755 .2 / 50%); }';
  assert.equal(mergeCss(x, y).css, x);
  assert.equal(mergeCss(addFallbacks(x).css, y).conflicts.length, 0);
  assert.equal(mergeCss(x, y.replace('50%', '50.01%')).css, null);
  assert.equal(mergeCss(x, y.replace('.3464101615137755', '.34641')).css, null);
});

test('hand-picked HEX and inline wide original, case and unrelated declarations survive conversion', () => {
  const css = '\uFEFF/* Approved */\r\n:root { --brand: #11335580; --brand: oklch(69% .1 20 / 50%); ' +
    '--Lab: oklab(.65 .1 0); --lab: oklch(70% .1 0); }\r\n.button { color: oklch(62% .18 22); }\r\n';
  const r = addFallbacks(css);
  assert.equal(r.stats.updated, 3);
  assert.ok(r.css.startsWith('\uFEFF/* Approved */\r\n:root { --brand: #11335580;'));
  assert.doesNotMatch(r.css, /(?<!\r)\n/);
  assert.ok(r.css.endsWith('.button { color: oklch(62% .18 22); }\r\n'));
  assert.equal((r.css.match(/--brand:/g) ?? []).length, 2);
  assert.equal(addFallbacks(r.css).css, r.css);
  parse(r.css);
});

test('split only affected selectors and preserve commas inside functional pseudo-classes', () => {
  const rule = ':is(.a, .b), [title="a,b"] { --x: #000; color: var(--x); }';
  const imported = '[title="a,b"] { --x: #ff0; }';
  const result = mergeCss(rule, imported, { resolve: 'incoming' });
  assert.equal(result.css, ':is(.a, .b) { --x: #000; color: var(--x); }\n[title="a,b"] { --x: #ff0; color: var(--x); }');
  assert.equal(mergeCss(result.css, imported).css, result.css);
  const added = mergeCss('', '.a, .b { --x: #aabbcc; } .a { --x: #abc; }');
  assert.equal(added.stats.added, 2);
});

test('keep media, layers and negative or compound supports queries distinct', () => {
  const css = ':root{--ink:#000} @media (prefers-color-scheme: dark){:root{--ink:#777}}';
  const rules = ['@layer palette', '@supports not (color: oklch(0% 0 0))',
    '@supports (color: oklch(0% 0 0)) and (display: grid)', '@container card (width > 20em)'];
  const next = rules.map(condition => condition + ' { :root { --ink: #fff; } }').join('\n') +
    '@media (prefers-color-scheme: dark){:root{--ink:#aaa}}';
  const r = mergeCss(css, next, { resolve: 'incoming' });
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.stats.added, 4);
  assert.ok(r.css.startsWith(css.replace('#777', '#aaa')));
  for (const rule of rules) assert.ok(r.css.includes(rule));
  assert.equal(mergeCss(r.css, next).css, r.css);
});

test('importing separate bases and overrides preserves their relative order', () => {
  const input = '.a{--x:#123}.b{--x:#456}@supports(color:oklch(0% 0 0)){.a{--x:oklch(.7 .3 30)}}';
  const r = mergeCss('', input);
  assert.ok(r.css.indexOf('#456') < r.css.indexOf('@supports'));
  assert.equal(mergeCss(r.css, input).css, r.css);
  assert.equal(mergeCss('@MEDIA print{.a{--s:#abc}}', '@media print{.a{--s:#000}}').pending.length, 1);
});

test('P3 guard and !important survive re-import, explicit guard overrides generation setting', () => {
  const sheet = ':root{--x:oklch(60% .2 250/.4) !important}';
  const converted = addFallbacks(sheet, { guard: 'p3' }).css;
  assert.match(converted, /@media \(color-gamut: p3\)/);
  assert.equal(converted.match(/!important/g).length, 2);
  const out = mergeCss('', converted);
  assert.equal(out.changes[0].after.guard, '@media (color-gamut: p3)');
  assert.equal(mergeCss(out.css, converted).css, out.css);
  assert.equal(mergeCss(converted, sheet).pending.length, 1);
  assert.equal(mergeCss(converted, ':root{--x:#123}').css, converted);
});

test('choosing a plain color can explicitly remove an existing original and keep a sibling', () => {
  const base = addFallbacks('.a { --x: oklab(.5 0 0); --y: oklab(.8 .1 0); }').css;
  const r = mergeCss(base, '.a {--x:#fff}', { resolve: 'incoming' });
  assert.match(r.css, /--x: #fff/);
  assert.doesNotMatch(r.css, /oklab\(\.5 0 0\)/);
  assert.match(r.css, /--y: oklab\(\.8 \.1 0\)/);
  assert.equal(mergeCss(r.css, '.a {--x:#FFF}').css, r.css);
});

test('changing guard types keeps intervening rules in place and leaves no empty wrapper', () => {
  const css = '.a{--x:#123}.b{--x:#456}@supports(color:oklch(0% 0 0)){.a{--x:oklch(.7 .3 30)}}';
  const next = '.a{--x:#abc}@media (color-gamut: p3){.a{--x:color(display-p3 1 0 0)}}';
  const result = mergeCss(css, next, { resolve: 'incoming' });
  assert.ok(result.css.indexOf('#456') < result.css.indexOf('@media'));
  assert.doesNotMatch(result.css, /@supports/);
  assert.equal(mergeCss(result.css, next).css, result.css);
});

test('unresolved expressions, ambiguous declarations and unsafe scopes never overwrite local CSS', () => {
  const initial = ':root { --a:var(--b); --c:#aaa; --c:#bbb; --d:#fff; }';
  const input = ':root { --a:#fff; --c:#abc; --d:color-mix(in srgb, red, blue); --size:2em; }';
  const r = mergeCss(initial, input, { resolve: 'incoming' });
  assert.equal(r.css, initial);
  assert.ok(r.warnings.some(w => w.includes('incoming:1 --size')));
  assert.ok(r.warnings.some(w => w.includes('local:1 --a')));
  for (const css of ['.a{--x:#aaa}.b{--x:#000}.a{--x:oklch(.5 .2 0)}',
    '@supports (color: oklch(0% 0 0)){:root{--a:oklch(60% .2 0)}}',
    '@layer { :root{ --x:oklch(70% .2 80) } }', '.a,.b{--x:oklab(.5 0 0); & .c{color:red}}']) {
    assert.equal(addFallbacks(css).css, css);
    assert.ok(addFallbacks(css).warnings.length);
  }
  assert.equal(mergeCss('', '@layer theme, base; @layer base{.a{--x:#ccc}}').css, '');
});

test('malformed sheets, excessive input and invalid policies throw before returning CSS', () => {
  assert.throws(() => mergeCss('', ':root { --a:#fff;'), /Unclosed block/);
  assert.throws(() => addFallbacks(' '.repeat(2_000_001)), RangeError);
  assert.throws(() => addFallbacks('@layer a{'.repeat(41) + '}'.repeat(41)), RangeError);
  assert.throws(() => mergeCss(local, incoming, { resolve: { fallback: 'local' } }), TypeError);
  assert.throws(() => addFallbacks(local, { guard: 'always' }), TypeError);
  assert.throws(() => mergeCss('', null), TypeError);
});

test('2,000 theme tokens round-trip without truncation or duplicate imports', () => {
  const input = ':root{\n' + Array.from({ length: 2000 }, (_, i) =>
    '--shade-' + i + ': oklch(60% .2 ' + (i % 360) + ' / 50%);').join('\n') + '\n}';
  const r = mergeCss('', input);
  assert.equal(r.stats.added, 2000);
  assert.equal(mergeCss(r.css, input).css, r.css);
  assert.equal(addFallbacks(r.css).css, r.css);
});
