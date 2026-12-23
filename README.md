# Color Orchard Gamut Merge

**Keep the HEX color you already approved. Take the new OKLCH color from your designer.** Review those decisions separately for each CSS custom property, including tokens that have different values in light and dark themes.

[Try the three live examples](https://puikinsh.github.io/color-orchard-gamut-merge/) · [npm](https://www.npmjs.com/package/color-orchard-gamut-merge) · [Runnable example](https://github.com/puikinsh/color-orchard-gamut-merge/tree/main/examples) · [MIT](https://github.com/puikinsh/color-orchard-gamut-merge/blob/main/LICENSE)

## What changes in your CSS?

Say your site uses `--brand: #12345680`. A new palette specifies `oklab(.48 -.04 -.18 / 50%)`. You want to keep your established sRGB appearance in older browsers and use the new color where OKLab is supported. A split decision produces this CSS.

```css
:root { --brand: #12345680; }
@supports (color: oklab(0% 0 0)) {
  :root { --brand: oklab(.48 -.04 -.18 / 50%); }
}
```

A browser may accept any text in a custom property. Testing an actual `color` declaration prevents an unsupported function from replacing the fallback. Syntax support and display gamut are separate questions. The optional P3 media query checks the display’s reported gamut.

## Try it in your browser

Open the [live editor](https://puikinsh.github.io/color-orchard-gamut-merge/). Files stay in your tab. The editor reads CSS as text and displays individual color swatches.

1. Choose **Brand refresh**. Pick local HEX fallbacks and incoming originals. Change one row to override the bulk choice.
2. Choose **Light and dark** to see how the same token can have different decisions under two selectors.
3. Choose **Wide gamut** to convert one file. Compare the mapping methods and download CSS with new fallbacks.

## Install

Use Node.js 22 or later. The ESM library includes TypeScript declarations and works with browser bundlers.

```sh
npm install color-orchard-gamut-merge
```

## JavaScript and TypeScript

```js
import { mergeCss, addFallbacks, parseColor } from 'color-orchard-gamut-merge';

const local = ':root { --brand: #12345680; }';
const incoming = ':root { --brand: oklab(.48 -.04 -.18 / 50%); }';
const review = mergeCss(local, incoming);
console.table(review.conflicts);
// No CSS is returned until every conflict has a decision.
const id = review.conflicts[0].id;
const result = mergeCss(local, incoming, {
  resolve: 'local',
  choices: { [id]: { fallback: 'local', original: 'incoming' } },
});
console.log(result.css, result.warnings);

const theme = addFallbacks(':root { --signal: oklch(70% .3 30 / .5); }');
console.log(theme.css);
console.log(parseColor('oklch(70% .3 30)', 'css')?.hex); // #FF5843
```

- `mergeCss(local, incoming, options?)` reviews matching tokens and appends new ones in incoming source order. Unchanged local rules keep their original text. A merge leaves unrelated local tokens alone. Run `addFallbacks` separately to convert the rest.
- `addFallbacks(css, options?)` converts unguarded OKLCH, OKLab and Display P3 custom properties. It keeps existing explicit HEX fallbacks, including paired inline declarations.
- `parseColor(text, mapping?)` returns `{ hex, kind, key, outside }` or `null`. The comparison key uses unquantized opacity and OKLab coordinates rounded to 12 decimal places. Equivalent polar and Cartesian colors can match even when their spelling differs.

### Options

| Option | How to use it |
| --- | --- |
| `resolve` | Omit for review. Choose `'local'`, `'incoming'` or `{ fallback: 'local', original: 'incoming' }`. Either side can supply either part. A side without an original explicitly clears it. |
| `choices` | Map each conflict ID to a decision. Overrides `resolve`. Use IDs from the current review. They identify scope, selector and property, and do not fingerprint values. |
| `guard` | New pairs use `'supports'` by default. Choose `'p3'` for `@media (color-gamut: p3)`. Existing explicit guards follow the chosen original. |
| `mapping` | Default `'chroma'` reduces chroma at constant hue and lightness to match [Color Orchard](https://colororchard.com/oklch-to-hex). The `'css'` option uses [CSS Color 4 binary search with local MINDE](https://www.w3.org/TR/css-color-4/#css-gamut-mapping). Actual display rendering varies. |

Both operations return `css` (a string or `null` while decisions are pending), `conflicts`, `pending` IDs, `changes` with before/after values, `stats` and `warnings`. Each value includes the base line number, fallback, original, guard and an sRGB gamut flag. The flag tolerates small differences from rounding near gamut boundaries. Check warnings for skipped tokens even when CSS is available. Syntax errors reported by PostCSS, invalid options and input limits throw.

## Command line

```sh
# Add fallbacks to one file
npx color-orchard-gamut-merge theme.css --out compatible.css

# Review without writing
npx color-orchard-gamut-merge local.css incoming.css --json

# Apply a bulk decision
npx color-orchard-gamut-merge local.css incoming.css --fallback local --original incoming --out merged.css

# Replay the decision file downloaded from the demo on the same pair of inputs
npx color-orchard-gamut-merge local.css incoming.css --choices choices.json --out reviewed.css

# Fail CI if a file still needs conversion
npx color-orchard-gamut-merge theme.css --check
```

CSS goes to stdout by default. `--out` creates a new file and refuses to overwrite an existing one. The CLI rejects stale decision IDs. Use `--resolve` for both parts, `--mapping` and `--guard` for conversions, or `--help` for all flags. Exit 1 means pending decisions or a changed file under `--check`. A standalone JSON review exits 0 even with pending decisions. Usage, syntax and I/O errors exit 2.

## Scope and limits

- Matches literal custom properties by case-sensitive name, selector list member and enclosing conditions. Preserves named layers and media queries. Conditions use textual matching after normalizing the at-rule name. Selectors are compared as written. Check the cascade when different selectors match the same element.
- Accepts HEX, RGB(A), `color(srgb …)`, OKLab, OKLCH and `color(display-p3 …)`. Generated fallbacks round channels and alpha to 8 bits. Modern originals keep their authored values. Existing HEX spelling can stay abbreviated. New imports of RGB and sRGB literals use HEX.
- Recognizes a positive, single color syntax probe or P3 media query immediately enclosing the original. Compound and negated conditions remain separate scopes. Ambiguous repeats, lone guarded originals, mixed priorities, nested style rules, anonymous layers and conflicting layer-order statements are skipped with warnings.
- Imports supported tokens only. It does not evaluate aliases, gradients, expressions or imports. PostCSS parses structural syntax without loading source maps. Review output before deploying it. This tool is not a CSS sanitizer or a browser cascade simulator.
- Each input allows 2 million UTF-16 code units, 40 nesting levels and 25,000 custom property occurrences after selector expansion. Additional expansion limits protect very large grouped selectors.

## Development

```sh
npm ci
npm test
npm run test:pack
npm run example
npx playwright install chromium --only-shell
npm run test:browser
```

Set `CHANNEL=chrome` or `CHANNEL=msedge` to run the browser checks against installed browsers. Use `CHANNEL=chrome node scripts/pack.mjs --registry` to verify a fresh npm installation. The public demo is built from the same TypeScript entry point.

MIT © Color Orchard
