import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addFallbacks } from '../dist/index.js';

const bin = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const local = ':root { --brand: #12345680; --ink: #223344; }\n' +
  '@supports (color: oklch(0% 0 0)) { :root { --brand: oklch(70% .25 30 / .5); } }\n';
const incoming = ':root { --brand: #abcdef80; --ink: #778899; --new: #dd8833; }\n' +
  '@supports (color: oklab(0 0 0)) { :root { --brand: oklab(0.7 0.1 0 / 50%); } }\n';
const files = ['local.css', 'incoming.css'];

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'gamut-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = name => join(cwd, name);
  const save = (name, value) => writeFileSync(path(name), value);
  save(files[0], local);
  save(files[1], incoming);
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, status, `Args ${args.join(' ')}\n${result.stderr}\n${result.stdout}`);
    return result;
  }
  return { path, save, run };
}

test('one file converts to stdout, supports mapping and guard options and passes a second check', t => {
  const { save, run } = workspace(t);
  const source = ':root { --accent: oklch(70% .28 30 / 65%); }';
  save('input.css', source);
  const output = run(0, 'input.css').stdout;
  assert.match(output, /#[\da-f]{6}a6/i);
  assert.match(output, /@supports/);
  const custom = run(0, '--mapping', 'css', 'input.css', '--guard', 'p3').stdout;
  assert.equal(custom, addFallbacks(source, { mapping: 'css', guard: 'p3' }).css);
  assert.notEqual(custom, output);
  assert.equal(run(1, 'input.css', '--check').stdout, '');
  save('result.css', output);
  assert.equal(run(0, 'result.css', '--check').stdout, '');
  assert.equal(JSON.parse(run(0, 'result.css', '--check', '--json').stdout).css, output);
});

test('pending conflicts never create CSS and a JSON review can be used as a CI check', t => {
  const { path, run } = workspace(t);
  const result = run(1, ...files, '--out', 'new.css');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /--json/);
  assert.equal(existsSync(path('new.css')), false);
  const report = JSON.parse(run(0, ...files, '--json').stdout);
  assert.equal(report.css, null);
  assert.equal(report.pending.length, 2);
  assert.deepEqual(JSON.parse(run(1, ...files, '--check', '--json').stdout), report);
  assert.equal(readFileSync(path(files[0]), 'utf8'), local);
});

test('skipped tokens are reported separately from the CSS stream', t => {
  const { save, run } = workspace(t);
  const source = ':root { --alias: var(--brand); }';
  save('alias.css', source);
  const result = run(0, 'alias.css');
  assert.equal(result.stdout, source);
  assert.match(result.stderr, /--alias/);
  const review = run(0, '--json', 'alias.css');
  assert.equal(review.stderr, '');
  const report = JSON.parse(review.stdout);
  assert.equal(report.css, source);
  assert.match(report.warnings.join(' '), /--alias/);
});

test('bulk and per-token decisions apply independently to the exact fallback and original', t => {
  const { path, save, run } = workspace(t);
  const { conflicts } = JSON.parse(run(0, ...files, '--json').stdout);
  const brand = conflicts.find(({ name }) => name === '--brand');
  const ink = conflicts.find(({ name }) => name === '--ink');
  const split = run(0, ...files, '--fallback', 'local', '--original', 'incoming').stdout;
  assert.match(split, /#12345680/);
  assert.match(split, /oklab\(0\.7 0\.1 0 \/ 50%\)/);
  assert.match(split, /#223344/);
  assert.match(split, /#dd8833/);
  assert.equal(run(0, ...files, '--resolve', 'local', '--original', 'incoming').stdout, split);

  const decisions = { [brand.id]: { fallback: 'incoming', original: 'local' }, [ink.id]: 'incoming' };
  save('review.json', JSON.stringify(decisions));
  const args = [...files, '--resolve', 'local', '--choices', 'review.json'];
  const report = JSON.parse(run(1, ...args, '--check', '--json').stdout);
  assert.equal(report.pending.length, 0);
  assert.match(report.css, /#abcdef80/);
  assert.match(report.css, /oklch\(70% \.25 30 \/ \.5\)/);
  assert.match(report.css, /#778899/);
  assert.doesNotMatch(report.css, /#12345680|#223344/);
  assert.equal(run(0, ...args, '--out', 'merged theme.css').stdout, '');
  assert.equal(readFileSync(path('merged theme.css'), 'utf8'), report.css);
});

test('usage, syntax and file errors cannot create a partial output or overwrite a file', t => {
  const { path, run, save } = workspace(t);
  assert.match(run(0, '--help').stdout, /--choices/);
  save('bad.css', ':root {');
  save('broken.json', '{');
  save('bad.json', '{"x":{"fallback":"incoming"}}');
  save('stale.json', '{"stale":"local"}');
  const stale = run(2, ...files, '--choices', 'stale.json', '--resolve', 'incoming', '--out', 'new.css');
  assert.match(stale.stderr, /Unknown conflict ID.*--json/);
  assert.equal(existsSync(path('new.css')), false);
  for (const args of [
    [], ['missing.css'], ['bad.css'], [...files, 'extra.css'],
    [...files, '--choices', 'bad.json'], [...files, '--choices', 'broken.json'],
    [...files, '--resolve', 'unknown'], [...files, '--fallback', 'local'],
    [...files, '--mapping', 'other'], [...files, '--guard', 'other'],
    [...files, '--resolve', 'local', '--resolve', 'incoming'],
    ['local.css', '--json'], ['local.css', '--check']
  ]) {
    const result = run(2, ...args, '--out', 'new.css');
    assert.equal(result.stdout, '');
    assert.ok(result.stderr);
    assert.equal(existsSync(path('new.css')), false);
  }
  run(2, ...files, '--resolve', 'incoming', '--out', 'local.css');
  assert.equal(readFileSync(path('local.css'), 'utf8'), local);
});
