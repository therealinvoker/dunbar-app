#!/usr/bin/env node
// Regenerates the iMessage extension's bundled starter resource
// (`targets/imessage/ConversationStarters.json`) from the single source of
// truth in `src/lib/conversation-starters.ts`.
//
// The Swift extension can't import the TS module, so we bundle the pure builder
// `src/lib/imessage-starters.ts` (which itself reads the starter library +
// shared `{firstname}` token/fallback) with esbuild, execute it, and write the
// resulting JSON. This keeps the starter copy in ONE place — regenerate on
// demand (starters rarely change) via:
//
//   node scripts/generate-imessage-starters.mjs
//
// Pass `--check` to verify the committed JSON is in sync (non-zero exit if not),
// which the co-located unit test also enforces from JS.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'src');
const OUTPUT = join(ROOT, 'targets', 'imessage', 'ConversationStarters.json');

/** Bundle + execute the pure TS builder so we run the exact app-side logic. */
async function buildResource() {
  const result = await esbuild.build({
    entryPoints: [join(SRC, 'lib', 'imessage-starters.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    alias: { '@': SRC },
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  const mod = await import(moduleUrl);
  return mod.buildImessageStartersResource();
}

function serialize(resource) {
  // Trailing newline keeps the file POSIX-clean and diff-friendly.
  return `${JSON.stringify(resource, null, 2)}\n`;
}

async function main() {
  const check = process.argv.includes('--check');
  const resource = await buildResource();
  const next = serialize(resource);

  if (check) {
    let current = '';
    try {
      current = readFileSync(OUTPUT, 'utf8');
    } catch {
      console.error(`✗ ${OUTPUT} is missing — run: node scripts/generate-imessage-starters.mjs`);
      process.exit(1);
    }
    const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
    if (current !== next) {
      console.error(
        `✗ ConversationStarters.json is stale (have ${hash(current)}, want ${hash(next)}).\n` +
          '  Run: node scripts/generate-imessage-starters.mjs',
      );
      process.exit(1);
    }
    console.log('✓ ConversationStarters.json is in sync with conversation-starters.ts');
    return;
  }

  writeFileSync(OUTPUT, next);
  const total = resource.categories.reduce((sum, c) => sum + c.starters.length, 0);
  console.log(
    `✓ Wrote ${total} starters across ${resource.categories.length} categories to targets/imessage/ConversationStarters.json`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
