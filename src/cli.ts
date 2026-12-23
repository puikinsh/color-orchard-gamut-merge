#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { addFallbacks, mergeCss } from './index.js';
import type { Choice, MergeOptions, Side } from './types.js';

const help = `color-orchard-gamut-merge local.css [incoming.css] [options]

Add missing color fallbacks to one theme or merge a second theme into it.
CSS goes to stdout unless you select a file or a review mode.

  --out file.css            Create a new file. Existing files are protected.
  --json                    Print the full review as JSON without writing CSS.
  --check                   Exit 1 for pending conflicts or changed CSS.
                            Combine with --json to inspect the result.
  --resolve local|incoming  Set both choices for every conflict.
  --fallback local|incoming Choose the HEX side independently.
  --original local|incoming Choose the wide-gamut side independently.
                            Supply both sides or set a base with --resolve.
  --choices file.json       Override bulk choices by conflict ID. Map each ID
                            to "local", "incoming" or an object with both
                            "fallback" and "original" sides. Unknown IDs fail.
  --guard supports|p3       Choose the color guard. Default is supports.
  --mapping chroma|css      Choose the sRGB mapping. Default is chroma.
  -h, --help                Show this help.

Examples
  color-orchard-gamut-merge tokens.css --out compatible.css
  color-orchard-gamut-merge local.css incoming.css --json
  color-orchard-gamut-merge local.css incoming.css --fallback local --original incoming

Pending conflicts block CSS output and exit 1. A JSON review alone exits 0
even with pending conflicts. Invalid input and file errors exit 2.
`;

function isSide(value: unknown): value is Side {
  return value === 'local' || value === 'incoming';
}

function isChoice(value: unknown): value is Choice {
  if (isSide(value)) return true;
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === 2 &&
    'fallback' in value && isSide(value.fallback) &&
    'original' in value && isSide(value.original);
}

function readChoices(path: string): Record<string, Choice> {
  const raw = readFileSync(path, 'utf8');
  let choices: unknown;
  try {
    choices = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in --choices file ${path}`);
  }
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) {
    throw new Error('--choices expects a JSON object keyed by conflict ID');
  }
  for (const [id, choice] of Object.entries(choices)) {
    if (!isChoice(choice)) throw new Error(`Invalid --choices value for ${JSON.stringify(id)}`);
  }
  return choices as Record<string, Choice>;
}

function main(): number {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      check: { type: 'boolean' },
      out: { type: 'string' },
      resolve: { type: 'string' },
      fallback: { type: 'string' },
      original: { type: 'string' },
      choices: { type: 'string' },
      guard: { type: 'string' },
      mapping: { type: 'string' }
    }
  });
  if (values.help) {
    process.stdout.write(help);
    return 0;
  }
  const flags = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (flags.has(token.name)) throw new Error(`Repeated option --${token.name}`);
    flags.add(token.name);
  }
  if (positionals.length < 1 || positionals.length > 2) {
    throw new Error('Provide local.css and optionally incoming.css. See --help.');
  }
  const { out, json, check, guard, mapping, resolve, choices } = values;
  if (out !== undefined && (json || check)) throw new Error('--out cannot accompany --json or --check');
  if (guard !== undefined && guard !== 'supports' && guard !== 'p3') {
    throw new Error('--guard expects supports or p3');
  }
  if (mapping !== undefined && mapping !== 'chroma' && mapping !== 'css') {
    throw new Error('--mapping expects chroma or css');
  }
  const options: MergeOptions = { guard, mapping };
  if (resolve !== undefined && !isSide(resolve)) throw new Error('--resolve expects local or incoming');
  const fallback = values.fallback ?? resolve;
  const original = values.original ?? resolve;
  if (fallback !== undefined || original !== undefined) {
    if (!isSide(fallback) || !isSide(original)) {
      throw new Error('Set --fallback and --original to local or incoming, or supply a base with --resolve');
    }
    options.resolve = { fallback, original };
  }
  if (choices !== undefined) options.choices = readChoices(choices);

  const [base, incoming] = positionals;
  const local = readFileSync(base, 'utf8');
  const result = incoming === undefined
    ? addFallbacks(local, options)
    : mergeCss(local, readFileSync(incoming, 'utf8'), options);
  if (options.choices) {
    const ids = new Set(result.conflicts.map(({ id }) => id));
    for (const id of Object.keys(options.choices)) {
      if (!ids.has(id)) throw new Error(`Unknown conflict ID in --choices ${JSON.stringify(id)}. Refresh with --json.`);
    }
  }

  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return check && result.css !== local ? 1 : 0;
  }
  for (const warning of result.warnings) console.error(`Warning: ${warning}`);
  if (result.css === null) {
    const count = result.pending.length;
    console.error(`${count} unresolved conflict${count === 1 ? '' : 's'}. Use --json to review and --choices or --resolve to decide.`);
    return 1;
  }
  if (check) {
    if (result.css === local) return 0;
    console.error('CSS would change. Run without --check to see the result.');
    return 1;
  }
  if (out === undefined) process.stdout.write(result.css);
  else writeFileSync(out, result.css, { flag: 'wx' });
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
