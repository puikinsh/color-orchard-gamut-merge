export type Mapping = 'chroma' | 'css';
export interface ParsedColor {
  hex: string;
  /** Color before mapping or byte rounding. Opacity stays independent of the fallback. */
  key: string;
  kind: 'hex' | 'oklch' | 'oklab' | 'display-p3' | 'rgb';
  outside: boolean;
}

// Encoded sRGB and OKLab both use unit lightness. Keep signed channels until mapping.
type Triple = [number, number, number];
const clip = (n: number) => Math.min(1, Math.max(0, n));
const byte = (n: number) => Math.round(clip(n) * 255).toString(16).padStart(2, '0');
const linear = (n: number) => Math.abs(n) <= .04045 ? n / 12.92
  : Math.sign(n) * ((Math.abs(n) + .055) / 1.055) ** 2.4;
const encode = (n: number) => Math.abs(n) <= .0031308 ? 12.92 * n
  : Math.sign(n) * (1.055 * Math.abs(n) ** (1 / 2.4) - .055);
const inRange = (rgb: Triple, margin = 0) => rgb.every(n => n >= -margin && n <= 1 + margin);

// Products of the D65 matrices in CSS Color 4, with the intermediate XYZ step folded in.
function fromP3([r, g, b]: Triple): Triple {
  if (r === g && r === b) return [r, g, b];
  const x = linear(r), y = linear(g), z = linear(b);
  return [
    encode(1.22494017628056 * x - .22494017628056 * y),
    encode(-.042056954709688 * x + 1.042056954709688 * y),
    encode(-.0196375545903344 * x - .0786360455506318 * y + 1.0982736001409665 * z),
  ];
}

function labOf([r, g, b]: Triple): Triple {
  const x = linear(r), y = linear(g), z = linear(b);
  const l = Math.cbrt(.412221469470763 * x + .536332537261735 * y + .0514459932675022 * z);
  const m = Math.cbrt(.2119034958178252 * x + .6806995506452345 * y + .1073969535369406 * z);
  const s = Math.cbrt(.0883024591900564 * x + .2817188391361215 * y + .6299787016738223 * z);
  return [
    .210454268309314 * l + .7936177747023054 * m - .0040720430116193 * s,
    1.9779985324311684 * l - 2.42859224204858 * m + .450593709617411 * s,
    .0259040424655478 * l + .7827717124575296 * m - .8086757549230774 * s,
  ];
}

function rgbOf([lightness, a, b]: Triple): Triple {
  const l = (lightness + .396337777376175 * a + .2158037573099136 * b) ** 3;
  const m = (lightness - .1055613458156586 * a - .0638541728258133 * b) ** 3;
  const s = (lightness - .0894841775298119 * a - 1.2914855480194092 * b) ** 3;
  return [
    encode(4.07674163607596 * l - 3.307711539258063 * m + .2309699031821049 * s),
    encode(-1.2684379732850315 * l + 2.609757349287688 * m - .3413193760026573 * s),
    encode(-.0041960761386755 * l - .7034186179359363 * m + 1.7076146940746117 * s),
  ];
}

function clippingError([l, a, b]: Triple, rgb: Triple) {
  const [L, A, B] = labOf([clip(rgb[0]), clip(rgb[1]), clip(rgb[2])]);
  return Math.hypot(L - l, A - a, B - b);
}

function mapToSrgb(lab: Triple, raw: Triple, mapping: Mapping): Triple {
  const [l, a, b] = lab;
  if (l <= 0) return [0, 0, 0];
  if (l >= 1) return [1, 1, 1];
  if (inRange(raw)) return raw;
  const chroma = Math.hypot(a, b);
  if (!chroma) return raw;
  // Scale a and b together to hold hue constant, including at the angle wrap.
  const at = (c: number): Triple => [l, a * (c / chroma), b * (c / chroma)];
  let low = 0;
  let high = chroma;
  if (mapping === 'chroma') {
    // Match the Color Orchard exporter, including the half-byte rounding allowance.
    const margin = .5 / 255;
    if (inRange(raw, margin)) return raw;
    high = Math.min(chroma, 1);
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (inRange(rgbOf(at(mid)), margin)) low = mid;
      else high = mid;
    }
    return rgbOf(at(low));
  }

  // CSS Color 4 §14.2.2, binary search with local MINDE. Compare each candidate
  // with its own clipped color. Only the return value gets rounded to HEX bytes.
  const jnd = .02;
  const epsilon = .0001;
  if (clippingError(lab, raw) < jnd) return raw;
  let strict = true;
  let result = raw;
  while (high - low > epsilon) {
    const mid = (low + high) / 2;
    const candidate = at(mid);
    const rgb = rgbOf(candidate);
    if (strict && inRange(rgb)) {
      low = mid;
      continue;
    }
    result = rgb;
    const error = clippingError(candidate, rgb);
    if (error >= jnd) high = mid;
    else {
      if (jnd - error < epsilon) break;
      strict = false;
      low = mid;
    }
  }
  return result;
}

function result(kind: ParsedColor['kind'], lab: Triple, raw: Triple, alpha: number, mapping: Mapping): ParsedColor | null {
  if (![...lab, ...raw, alpha].every(Number.isFinite)) return null;
  const [l, a, b] = lab;
  // The website tolerates three-decimal OKLCH serialization noise at sRGB primaries.
  const outside = l <= 0 || l >= 1 ? Math.hypot(a, b) > .0005 || l < -1e-7 || l > 1 + 1e-7
    : !raw.every(n => linear(n) >= -1e-7 && linear(n) <= 1 + 1e-7) && clippingError(lab, raw) >= .001;
  const rgb = !outside && (kind === 'rgb' || kind === 'display-p3' || kind === 'hex')
    ? raw : mapToSrgb(lab, raw, mapping);
  const hex = '#' + rgb.map(byte).join('') + (alpha < 1 ? byte(alpha) : '');
  // Remove polar/Cartesian conversion noise without comparing quantized fallbacks.
  const key = JSON.stringify([...lab.map(v => Number(v.toFixed(12))), alpha]);
  return { hex: hex.toUpperCase(), key, kind, outside };
}

const decimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/;
function number(token: string): number {
  const n = Number(token);
  return decimal.test(token) && Number.isFinite(n) ? n : NaN;
}

function channel(token: string, percent = 1): number {
  if (token === 'none') return 0;
  return token.endsWith('%') ? number(token.slice(0, -1)) / 100 * percent : number(token);
}

function hue(token: string): number {
  if (token === 'none') return 0;
  const unit = token.match(/(?:deg|grad|rad|turn)$/)?.[0] ?? '';
  const angle = number(token.slice(0, token.length - unit.length));
  const degrees = unit === 'turn' ? angle * 360 : unit === 'grad' ? angle * .9
    : unit === 'rad' ? angle * 180 / Math.PI : angle;
  return (degrees % 360) * Math.PI / 180;
}

/** Parse one absolute CSS color. Expressions, unresolved references and unknown profiles return null. */
export function parseColor(value: string, mapping: Mapping = 'chroma'): ParsedColor | null {
  if (typeof value !== 'string' || (mapping !== 'chroma' && mapping !== 'css')) return null;
  if (/[^\x20-\x7e\t\r\n\f]/.test(value)) return null;
  const text = value.trim().toLowerCase();
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(text)) {
    const digits = text.length <= 5 ? text.slice(1).replace(/./g, '$&$&') : text.slice(1);
    const unit = (i: number) => parseInt(digits.slice(i, i + 2), 16) / 255;
    const rgb: Triple = [unit(0), unit(2), unit(4)];
    return result('hex', labOf(rgb), rgb, digits.length === 8 ? unit(6) : 1, mapping);
  }
  const fn = /^(oklch|oklab|color|rgba?)\(([^()]*)\)$/.exec(text);
  if (!fn) return null;
  const name = fn[1]!;
  const body = fn[2]!;
  const legacy = body.includes(',');
  if (legacy && (!(name === 'rgba' || name === 'rgb') || body.includes('/'))) return null;
  const parts = body.split('/');
  if (parts.length > 2) return null;
  const tokens = legacy ? body.split(',').map(t => t.trim()) : parts[0]!.trim().split(/\s+/);
  const opacity = legacy && tokens.length === 4 ? tokens.pop() : parts[1]?.trim();
  const profile = name === 'color' ? tokens.shift() : undefined;
  if (tokens.length !== 3) return null;
  const [x, y, z] = tokens as [string, string, string];
  const alpha = opacity === undefined ? 1 : clip(channel(opacity));
  if (!Number.isFinite(alpha)) return null;
  if (name === 'oklab' || name === 'oklch') {
    const l = clip(channel(x));
    const a = channel(y, .4);
    const b = name === 'oklab' ? channel(z, .4) : hue(z);
    const lab: Triple = name === 'oklab' ? [l, a, b]
      : [l, Math.max(0, a) * Math.cos(b), Math.max(0, a) * Math.sin(b)];
    return result(name, lab, rgbOf(lab), alpha, mapping);
  }
  if (name === 'color') {
    if (profile !== 'display-p3' && profile !== 'srgb') return null;
    const values: Triple = [channel(x), channel(y), channel(z)];
    const rgb = profile === 'srgb' ? values : fromP3(values);
    return result(profile === 'srgb' ? 'rgb' : profile, labOf(rgb), rgb, alpha, mapping);
  }
  if (legacy && (opacity === 'none' || tokens.includes('none') ||
    tokens.some(t => t.endsWith('%') !== x.endsWith('%')))) return null;
  const component = (t: string) => clip(channel(t, 255) / 255);
  const rgb: Triple = [component(x), component(y), component(z)];
  return result('rgb', labOf(rgb), rgb, alpha, mapping);
}
