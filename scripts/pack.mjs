// Exercise a clean third-party installation, with no workspace symlinks or source imports.
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'gamut-consumer-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (binary, args, cwd = scratch) => execFileSync(binary, args, { cwd, encoding: 'utf8' });
try {
  let spec;
  if (process.argv.includes('--registry')) {
    spec = name;
  } else if (process.env.PACK_FILE) {
    spec = resolve(process.env.PACK_FILE);
  } else {
    const [pack] = JSON.parse(run(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', scratch], process.cwd()));
    for (const { path } of pack.files) assert.match(path, /^(LICENSE|README\.md|package\.json|examples\/[^/]+\.(css|mjs)|dist\/[^/]+\.(js|d\.ts))$/);
    spec = join(scratch, pack.filename);
  }
  writeFileSync(join(scratch, 'package.json'), '{"private":true,"type":"module"}');
  run(npm, ['install', '--registry=https://registry.npmjs.org/', '--ignore-scripts', '--no-fund', '--no-audit', spec]);
  const installed = join(scratch, 'node_modules', name);
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(pkg.version, version);
  assert.equal(pkg.license, 'MIT');
  const cli = join(scratch, 'node_modules/.bin', name);
  const examples = join(installed, 'examples');
  const paths = ['local.css', 'incoming.css'].map(file => join(examples, file));
  const review = JSON.parse(run(cli, [...paths, '--json']));
  assert.equal(review.pending.length, 2);
  assert.equal(review.css, null);
  const chosen = join(scratch, 'choices.json');
  writeFileSync(chosen, JSON.stringify({ [review.pending[1]]: 'incoming' }));
  const css = run(cli, [...paths, '--fallback', 'local', '--original', 'incoming', '--choices', chosen]);
  assert.match(css, /#12345680/);
  assert.match(css, /oklab\(\.48 -\.04 -\.18 \/ 50%\)/);
  assert.equal(run(process.execPath, [join(examples, 'merge.mjs')]), css);
  const entry = join(scratch, 'consumer.ts');
  writeFileSync(entry, [
    'import { addFallbacks, mergeCss, parseColor, type MergeOptions } from "' + name + '";',
    'export const merge = (a: string, b: string, opts: MergeOptions) => mergeCss(a, b, opts);',
    'export { addFallbacks, parseColor };',
  ].join('\n'));
  run(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--strict', '--module', 'nodenext',
    '--target', 'es2022', '--noEmit', entry]);
  const bundle = await build({ absWorkingDir: scratch, entryPoints: [entry], write: false,
    format: 'iife', globalName: 'consumer', platform: 'browser', bundle: true, minify: true });
  assert.equal(bundle.errors.length, 0);
  console.log('Clean install of', spec, version, 'passed CLI, ESM, TypeScript and browser bundling.');
  if (process.env.BROWSER_PATH || process.env.CHANNEL) {
    const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, channel: process.env.CHANNEL });
    try {
      const page = await browser.newPage();
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const result = await page.evaluate(([local, incoming]) => {
        const { merge, addFallbacks, parseColor } = window.consumer;
        const review = merge(local, incoming);
        const opts = { resolve: { fallback: 'local', original: 'incoming' }, choices: { [review.pending[1]]: 'incoming' } };
        const merged = merge(local, incoming, opts).css;
        // Only apply the two fixed fixtures packaged with this test.
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(merged);
        document.adoptedStyleSheets = [sheet];
        const dark = document.createElement('div');
        dark.dataset.theme = 'dark';
        document.body.append(dark);
        const get = el => getComputedStyle(el).getPropertyValue('--brand').trim();
        const modern = [get(document.documentElement), get(dark)];
        for (const rule of [...sheet.cssRules].reverse()) {
          if (rule instanceof CSSSupportsRule) sheet.deleteRule([...sheet.cssRules].indexOf(rule));
        }
        const fallback = [get(document.documentElement), get(dark)];
        const a = ':root{--accent:oklab(.7 .2 0 / 50%)}';
        const b = ':root{--accent:oklch(70% .2 0 / .5)}';
        return { merged, modern, fallback, same: merge(a, b).css === a, stable: merge(merged, incoming, opts).css === merged,
          conversion: addFallbacks(a).css, mapped: parseColor('oklch(.7 .3 30)', 'css').hex };
      }, paths.map(path => readFileSync(path, 'utf8')));
      assert.equal(result.merged, css);
      assert.deepEqual(result.modern, ['oklab(.48 -.04 -.18 / 50%)', 'oklch(93% .07 175)']);
      assert.deepEqual(result.fallback, ['#12345680', '#CCF6ED']);
      assert.equal(result.same && result.stable, true);
      assert.match(result.conversion, /#[\dA-F]{6}80/);
      assert.equal(result.mapped, '#FF5843');
      console.log(browser.version(), 'verified installed JS against CLI, computed light/dark colors, fallback-only simulation and re-import.');
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
