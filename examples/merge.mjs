import { readFileSync } from 'node:fs';
import { mergeCss } from 'color-orchard-gamut-merge';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const local = read('local.css');
const incoming = read('incoming.css');
const review = mergeCss(local, incoming);
const dark = review.conflicts.find(change => change.selector === '[data-theme="dark"]');
const result = mergeCss(local, incoming, {
  resolve: { fallback: 'local', original: 'incoming' },
  choices: { [dark.id]: 'incoming' },
});
if (!result.css || result.warnings.length) throw new Error('Review the theme changes');
process.stdout.write(result.css);
