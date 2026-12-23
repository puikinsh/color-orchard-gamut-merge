import test from 'node:test';
import assert from 'node:assert/strict';
import { parseColor } from '../dist/color.js';

test('equivalent OKLab and OKLCH merge before gamut mapping while alpha stays exact', () => {
  const polar = 'oklch(70% .4 30 / .5)';
  const cartesian = 'oklab(.7 .3464101615137755 .2 / 50%)';
  for (const [mode, hex] of [['chroma', '#FF645180'], ['css', '#FF584380']]) {
    const a = parseColor(polar, mode);
    const b = parseColor(cartesian, mode);
    assert.deepEqual(a, { hex, kind: 'oklch', key: b.key, outside: true });
    assert.deepEqual(b, { ...a, kind: 'oklab' });
    const close = parseColor('oklch(.7 .40000001 30 / .5)', mode);
    const opacity = parseColor('oklch(.7 .4 30 / .50001)', mode);
    for (const other of [close, opacity, parseColor(hex, mode)]) {
      assert.equal(other.hex, a.hex);
      assert.notEqual(other.key, a.key);
    }
  }
  assert.equal(parseColor(polar).key, parseColor(polar, 'css').key);
});

test('website chroma mapping and CSS Color 4 local MINDE have distinct reference vectors', () => {
  // Compared with the Color Orchard exporter and Color.js 0.7.1 using method css.
  for (const [input, chroma, css] of [
    ['oklch(.7 .3 30)', '#FF6451', '#FF5843'],
    ['oklch(.7 .3 140)', '#3ABD00', '#15C000'],
    ['oklch(.6 .4 264)', '#3973FF', '#316FFF'],
    ['oklch(.5 .4 260)', '#0058D4', '#0045FE'],
    ['oklch(.95 .3 109)', '#FBF800', '#FCF800'],
    ['oklch(.4 .15 36)', '#812000', '#861700'],
    ['oklab(.5 .2 .1)', '#BC0015', '#C30001'],
    ['color(display-p3 1 0 0 / 25%)', '#FF332740', '#FF0B0C40'],
    ['color(display-p3 0 100% 0)', '#00F74F', '#00FB29'],
    ['color(display-p3 0 0 1)', '#0032F0', '#0000FF'],
    ['color(srgb 1.2 -0.05 0.1)', '#FF7264', '#FF675A'],
  ]) {
    assert.equal(parseColor(input).hex, chroma, input);
    assert.equal(parseColor(input, 'css').hex, css, input);
    assert.equal(parseColor(input).outside, true, input);
    assert.equal(parseColor(input).key, parseColor(input, 'css').key);
  }
  assert.equal(parseColor('color(display-p3 1 0 0)').kind, 'display-p3');
});

test('equivalent angles, CSS percentages, negative hue wrap, exponents and case', () => {
  const ref = parseColor('oklab(50% 0 62.5% / 25%)');
  for (const hue of ['90', '90deg', '-270deg', '100grad', '1.5707963267948966rad', '.25turn', '9e1']) {
    const color = parseColor('  OKLCH(5e-1\t.25\n' + hue + '/.25)  ');
    assert.equal(color.key, ref.key, hue);
    assert.equal(color.hex, '#7A600040', hue);
  }
  assert.equal(parseColor('oklab(.5 -50% 0)').key, parseColor('oklch(.5 .2 180)').key);
  assert.equal(parseColor('oklch(.5 -.1 275)').key, parseColor('oklab(.5 none none)').key);
});

test('in-gamut colors, lightness endpoints and opacity use CSS clamping and byte rounding', () => {
  for (const mode of ['chroma', 'css']) {
    assert.equal(parseColor('oklch(50% .2 0)', mode).hex, '#B4065F');
    assert.equal(parseColor('oklch(50% .2 0)', mode).outside, false);
    assert.equal(parseColor('oklch(62.8% .258 29.23)', mode).outside, false);
    assert.equal(parseColor('oklch(100% .2 270 / 0)', mode).hex, '#FFFFFF00');
    assert.equal(parseColor('oklch(1 .2 270)', mode).outside, true);
    assert.equal(parseColor('oklch(-.2 .4 120 / 15%)', mode).hex, '#00000026');
    assert.equal(parseColor('oklch(140% none none / 210%)', mode).hex, '#FFFFFF');
    assert.equal(parseColor('oklab(none none none / none)', mode).hex, '#00000000');
  }
});

test('HEX and modern or comma-separated RGB compare by unrounded color', () => {
  for (const [a, b, expected] of [
    ['#AbC', 'rgb(170 187 204)', '#AABBCC'],
    ['#aBc8', 'rgba(170,187,204,0.5333333333333333)', '#AABBCC88'],
    ['#FF00FFFF', 'rgba(100%,0%,100%)', '#FF00FF'],
    ['#F000', 'rgb(999 -1 none / -1)', '#FF000000'],
    ['#FFFFFF', 'oklch(100% 0 123)', '#FFFFFF'],
    ['rgb(127.5 50% 127.5)', 'color(srgb .5 .5 .5)', '#808080'],
    ['rgba(50% 50% 50% / 50%)', 'color(display-p3 .5 .5 .5/.5)', '#80808080'],
  ]) {
    const first = parseColor(a);
    const second = parseColor(b);
    assert.equal(first.hex, expected);
    assert.equal(second.hex, expected);
    assert.equal(first.key, second.key);
    assert.equal(second.outside, false);
  }
  assert.equal(parseColor('#abc').kind, 'hex');
  assert.equal(parseColor('rgba(1,2,3,.5)').kind, 'rgb');
  assert.notEqual(parseColor('#FF000080').key, parseColor('rgb(255 0 0 / .5)').key);
});

test('rejects malformed or unsupported syntax instead of guessing a fallback', () => {
  for (const value of [
    '', null, {}, 'red', 'abc', '#abcde', '#abcd123', '#123456789', '#12g',
    'var(--brand)', 'oklab(50%, 0, 0)', 'oklab(.5 0 0 /)', 'oklch(50% .1 15%)',
    'oklch(.5 .1 9dog)', 'oklch(.5 .1 90 / 5 / 2)', 'oklch(70% .1 30) !important',
    'oklch(.5 .3 calc(20deg + 2deg))', 'oklab(.5 .2)', 'oklab(nan 0 0)',
    'oklab(1e800 .2 0)', 'oklch(.5 1e200 0)', 'oklch(.5\u00a00 0)',
    'color(display-p3 0 0)', 'color(display-p3 0 0 0 .4)', 'color(rec2020 0 0 0)',
    'rgb(1 2 3 4)', 'rgb(1, 2, 3 / .5)', 'rgba(1%, 2, 3)', 'rgb(1,2,none)',
    'rgba(1,2,3,none)', 'rgb(1,,3)', 'rgb(255. 1 0)', 'rgb(1 0 0)junk',
  ]) assert.equal(parseColor(value), null, String(value));
  assert.equal(parseColor('#fff', 'unknown'), null);
});
