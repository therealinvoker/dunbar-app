#!/usr/bin/env node
/**
 * TEMPORARY laptop-side sink for the Circles undo diagnostic — `npm run debug:logserver`.
 *
 * The app (see `src/lib/undo-debug.ts`) forwards its on-device diagnostic buffer
 * — the same counters + event lines the HUD used to show — to this server over
 * the LAN so they can be read on the Mac instead of squinting at the phone.
 *
 * Dependency-free by design (plain `node:http`): it must be runnable from a bare
 * checkout with nothing installed. It:
 *   - listens on 0.0.0.0:19999 (all interfaces, so the phone can reach it),
 *   - accepts `POST /log` with a JSON body (a single record OR an array batch),
 *   - answers OPTIONS preflight + sets permissive CORS (the app posts cross-origin),
 *   - appends each record as ONE JSON line to debug-logs/undo-<YYYY-MM-DD>.log,
 *   - pretty-prints each record to stdout so it is readable live in the terminal.
 *
 * Nothing here is part of the shipped app; delete with the rest of the diagnostic.
 */

import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { appendFile, mkdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 19999;
const HOST = '0.0.0.0';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const LOG_DIR = join(SCRIPT_DIR, '..', 'debug-logs');

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;

/**
 * Best-effort primary LAN IPv4 so the banner prints the address the phone must
 * actually POST to. The phone's `DEBUG_LOG_URL` must match this — a stale
 * hardcoded IP here (it used to say 192.168.1.105) is exactly how the on-device
 * forwarder went silent after the Mac's DHCP lease moved.
 */
function lanAddress() {
  const nets = networkInterfaces();
  for (const name of ['en0', 'en1']) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  for (const addrs of Object.values(nets)) {
    for (const net of addrs ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

/** Today's log file path, e.g. debug-logs/undo-2026-08-11.log (local date). */
function logFileForNow() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return join(LOG_DIR, `undo-${y}-${m}-${d}.log`);
}

/** A short local wall-clock stamp for the console (the file keeps the raw record). */
function stamp() {
  return new Date().toLocaleTimeString();
}

/** Append one record as a single JSON line; best-effort, never crash the server. */
async function persist(record) {
  try {
    await mkdir(LOG_DIR, { recursive: true });
    await appendFile(logFileForNow(), `${JSON.stringify(record)}\n`, 'utf8');
  } catch (error) {
    console.error(yellow(`  ! could not write log file: ${error.message}`));
  }
}

/** Pretty-print a record to stdout: build id up top, then counters + any event lines. */
function printRecord(record) {
  const at = stamp();
  const updateId = record.updateId ?? 'null';
  const marker = record.buildMarker ? `  ${bold('marker')} ${yellow(String(record.buildMarker))}` : '';
  if (record.type === 'session-start') {
    console.log(
      `\n${green(bold('● session-start'))} ${dim(at)}  ` +
        `${bold('update')} ${cyan(String(updateId))}${marker}  ` +
        `${bold('channel')} ${record.channel ?? '—'}  ` +
        `${bold('runtime')} ${record.runtimeVersion ?? '—'}  ` +
        `${bold('platform')} ${record.platform ?? '—'}`,
    );
    return;
  }

  console.log(`\n${bold('▶ batch')} ${dim(at)}  ${bold('update')} ${cyan(String(updateId))}${marker}`);
  if (record.counters && typeof record.counters === 'object') {
    const c = record.counters;
    console.log(
      `  ${dim('counters')} ` +
        `sc:${c.setCircle ?? 0} scq:${c.setCircleQuiet ?? 0} rfc:${c.removeFromCircle ?? 0} ` +
        `cmt:${c.commits ?? 0} taps:${c.taps ?? 0} touch:${c.touches ?? 0} ` +
        `mnt:${c.rowMounts ?? 0} rvl:${c.revealTouches ?? 0} rt:${c.rootTouches ?? 0}`,
    );
  }
  // Each line carries its own stamp in `lineAt` (index-aligned). Printing the
  // offset from the batch's FIRST line is what makes a JS-thread stall visible at
  // a glance: the gap shows up as a jump between two adjacent lines instead of
  // being flattened into the batch's single `at`. Older payloads have no `lineAt`,
  // so the offset column is simply omitted for them.
  const lines = Array.isArray(record.lines) ? record.lines : [];
  const lineAt = Array.isArray(record.lineAt) ? record.lineAt : [];
  const base = typeof lineAt[0] === 'number' ? lineAt[0] : null;
  for (const [i, line] of lines.entries()) {
    const at = lineAt[i];
    const offset =
      base != null && typeof at === 'number'
        ? dim(`${String(`+${at - base}ms`).padStart(8)}  `)
        : '';
    console.log(`    ${offset}${line}`);
  }
}

/** Read the whole request body (capped) and parse it as JSON. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      // Guard against a runaway body; these payloads are tiny.
      if (size > 1_000_000) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const server = createServer(async (req, res) => {
  // Preflight — the app posts cross-origin, so answer OPTIONS before anything else.
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method === 'POST' && req.url === '/log') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      res.writeHead(400, { ...CORS_HEADERS, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: error.message }));
      return;
    }
    // A body may be a single record or a batch/array; normalize to a list.
    const records = Array.isArray(body) ? body : body == null ? [] : [body];
    for (const record of records) {
      printRecord(record);
      await persist(record);
    }
    res.writeHead(200, { ...CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, received: records.length }));
    return;
  }

  res.writeHead(404, { ...CORS_HEADERS, 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

server.listen(PORT, HOST, () => {
  console.log(bold('\nDunbar undo-diagnostic log server\n'));
  console.log(`  ${bold('listening')} ${cyan(`http://${HOST}:${PORT}/log`)}`);
  console.log(
    `  ${dim('reachable on the LAN at')} ${cyan(`http://${lanAddress()}:${PORT}/log`)}  ` +
      `${dim('← the phone DEBUG_LOG_URL must match this')}`,
  );
  console.log(`  ${bold('writing')}   ${logFileForNow()}`);
  console.log(`  ${dim(`tail -f ${join(LOG_DIR, 'undo-*.log')} to follow the file`)}`);
  console.log(`\n  ${dim('Ctrl-C to stop. Waiting for POSTs from the phone…')}\n`);
});
