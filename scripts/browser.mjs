import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parse } from 'postcss';
import { chromium } from 'playwright';

const assets = { 'index.html': 'text/html', 'demo.js': 'text/javascript', 'style.css': 'text/css' };
const server = createServer(async (req, res) => {
  const name = req.url.split('?')[0].split('/').at(-1) || 'index.html';
  if (!Object.hasOwn(assets, name)) return res.writeHead(404).end();
  res.setHeader('content-type', assets[name] + '; charset=utf-8');
  res.end(await readFile('site/' + name));
});

const browser = await chromium.launch({ channel: process.env.CHANNEL, executablePath: process.env.BROWSER_PATH });
try {
  let base = process.argv[2] || process.env.DEMO_URL;
  if (!base) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port + '/color-orchard-gamut-merge/';
  }
  console.log('Browser', browser.version(), base);
  const page = await browser.newPage({ viewport: { width: 1360, height: 980 } });
  page.setDefaultTimeout(7500);
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read'], { origin: new URL(base).origin });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(r.url()); });
  const el = id => page.locator('#' + id);
  const status = () => el('status').innerText();
  const output = () => el('output').inputValue();
  const example = name => page.locator('[data-example="' + name + '"]').click();
  async function download(id, expected) {
    const [file] = await Promise.all([page.waitForEvent('download'), el(id).click()]);
    assert.equal(file.suggestedFilename(), expected);
    return readFile(await file.path(), 'utf8');
  }
  const upload = (side, css) => el('file-' + side).setInputFiles({
    name: side + '.css', mimeType: 'text/css', buffer: Buffer.from(css),
  });
  const resize = async width => {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'Overflow at ' + width);
  };
  await page.goto(base);
  assert.deepEqual(errors, []);
  assert.match(await status(), /2 conflicts/);
  assert(await el('download').isDisabled());
  assert(await el('copy').isDisabled());
  assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), 'https://puikinsh.github.io/color-orchard-gamut-merge/');
  await page.screenshot({path:'test-results/desktop.png', fullPage:true});
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
  await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'});
  const accessibility = async () => assert.deepEqual(await page.evaluate(async () =>
    (await axe.run(document, { runOnly: { type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] } }))
      .violations.map(v => [v.id, v.nodes.map(n => n.target)])), []);
  await accessibility();
  const unwanted = [];
  page.on('request', r => { if (/^https?:/.test(r.url())) unwanted.push(r.url()); });
  for (const width of [320,390,768,1024,1440]) {
    await resize(width);
    if (width === 390) await page.screenshot({path:'test-results/phone.png', fullPage:true});
  }
  await el('bulk-fallback').selectOption('local');
  assert.equal(await output(), '');
  await el('bulk-original').selectOption('incoming');
  assert.match(await output(), /--brand: #156448/);
  assert.match(await output(), /oklch\(58% 0.21 298 \/ 60%\)/);
  assert.match(await output(), /--sun: #f9ae3a/);
  await el('clear').click();
  assert.equal(await output(), '');
  await example('themes');
  assert.deepEqual(await page.locator('.scope').allTextContents(), [':root','[data-theme="dark"]']);
  await el('bulk-fallback').selectOption('local');
  await el('bulk-original').selectOption('incoming');
  await page.locator('input[name="pick-1-original"][value=local]').press('Space');
  await page.locator('input[name="pick-1-fallback"][value=incoming]').check();
  const merged = await output();
  const rows = [];
  parse(merged).walkDecls('--ink', d => { rows.push([d.parent.selector, d.value]); });
  assert.deepEqual(rows, [
    [':root', '#12345680'], ['[data-theme="dark"]', '#fcbab5'],
    [':root', 'oklch(35% 0.13 260 / 80%)'], ['[data-theme="dark"]', 'oklch(91% 0.08 80)'],
  ]);
  assert.equal((merged.match(/@supports/g) || []).length, 1);
  await el('copy').click();
  await page.waitForFunction(() => document.getElementById('action').textContent === 'CSS copied.');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), merged);
  assert.equal(await download('download','merged.css'), merged);
  const choices = JSON.parse(await download('choices','choices.json'));
  assert.deepEqual(Object.values(choices), [{ fallback:'local', original:'incoming' }, {fallback:'incoming', original:'local'}]);
  await el('changes').locator('summary').click();
  await page.waitForSelector('#change-list li');
  assert.equal(await page.locator('#change-list li').count(), 2);
  await accessibility();
  await resize(320);
  await example('wide');
  assert(await el('incoming').isHidden());
  const css = await download('download', 'compatible.css');
  assert.match(css, /@supports \(color: oklch/);
  assert.match(css, /--leaf: #[\da-f]{6}/i);
  assert.match(css, /--plum: #[\da-f]{6}bf/i);
  assert.match(css, /@supports \(color: color\(display-p3/);
  assert(css.includes('.card { color: var(--leaf); }'));
  await el('settings').locator('summary').click();
  await el('mapping').selectOption('css');
  await el('guard').selectOption('p3');
  assert.match(await output(), /@media \(color-gamut: p3\)/);
  assert.doesNotMatch(await output(), /@supports/);
  await resize(320);
  await accessibility();
  await upload('local', css);
  await page.waitForFunction(text => document.querySelector('#local').value === text, css);
  assert.equal(await output(), css);
  await example('brand');
  const local = '/* keep */\n:root { --ink: #123; }\n@media (min-width: 20em) { :root { --ink: #fff; } }';
  const incoming = ':root { --ink: #123; --space: 1rem; --hero: url(https://example.invalid/a); }\n' +
    '@media (min-width: 20em) { :root { --ink: #333; } } /* </textarea><img src=x> */';
  await upload('local', '\uFEFF' + local.replaceAll('\n', '\r\n'));
  await page.waitForFunction(text => document.querySelector('#local').value === text, '\uFEFF' + local);
  await upload('incoming', incoming);
  await page.waitForFunction(text => document.querySelector('#incoming').value === text, incoming);
  assert.match(await status(), /1 conflict/);
  assert.match(await page.locator('.scope').innerText(), /min-width/);
  assert(await el('warnings').isVisible());
  assert.equal(await page.locator('img').count(), 0);
  await el('bulk-fallback').selectOption('incoming');
  assert(await el('bulk-original').isDisabled());
  assert((await download('download', 'merged.css')).startsWith('\uFEFF/* keep */\r\n'));
  assert((await output()).includes('/* keep */'));
  assert((await output()).includes('--ink: #333'));
  assert.doesNotMatch(await output(), /--space|--hero/);
  await el('incoming').fill(':root { --oops: #abc;');
  assert.equal(await output(), '');
  assert(await el('copy').isDisabled());
  assert(await el('download').isDisabled());
  assert.match(await status(), /unclosed|syntax|block/i);
  const sheet = color => ':root {' + Array.from({length: 105}, (_, i) => '--c' + i + ': ' + color + ';').join('') + '}';
  await el('local').fill(sheet('#fff'));
  await el('incoming').fill(sheet('#222'));
  assert.match(await status(), /105 conflicts/);
  await el('next').click();
  assert.match(await el('pages').innerText(), /Page 2/);
  await el('bulk-fallback').selectOption('incoming');
  assert(await el('bulk-original').isDisabled());
  assert.equal((await output()).match(/#222/g)?.length, 105);
  await resize(390);
  assert.deepEqual(errors, []);
  assert.deepEqual(unwanted, []);
  console.log('Verified scoped review, independent choices, bulk overrides, real clipboard, CSS and JSON downloads, uploads, conversion, idempotency, invalid input, 105 tokens, keyboard, axe and five widths.');
} finally {
  await browser.close();
  if (server.listening) server.close();
}
