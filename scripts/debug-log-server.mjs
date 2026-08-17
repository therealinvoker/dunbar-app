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
 *   - listens on [::]:19999 dual-stack (every interface, IPv6 AND IPv4),
 *   - accepts `POST /log` with a JSON body (a single record OR an array batch),
 *   - answers OPTIONS preflight + sets permissive CORS (the app posts cross-origin),
 *   - appends each record as ONE JSON line to debug-logs/undo-<YYYY-MM-DD>.log,
 *   - pretty-prints each record to stdout so it is readable live in the terminal.
 *
 * ── THREE TRAPS THAT COST FIVE CAPTURE ATTEMPTS ─────────────────────────────
 * All three fail the same way — the phone posts into the void, the forwarder
 * swallows the error by design, and the log file stays empty, which is
 * indistinguishable from "the app emitted nothing". Check all three before
 * concluding the instrumentation is broken.
 *
 *   1. RUN IT IN A REAL TERMINAL THAT PERSISTS. Backgrounding this inside an
 *      agent/tooling shell gets the process reaped when that shell's command
 *      finishes, so the server is gone by the time the phone posts. Open a
 *      terminal window, run it in the foreground, and leave it there for the
 *      whole capture.
 *   2. THE LISTENER MUST BE DUAL-STACK. Bonjour advertises this host with AAAA
 *      records alongside the A record and iOS prefers IPv6, so an IPv4-only
 *      `0.0.0.0` bind gets connection-refused for every POST. Hence `HOST`
 *      below is `::` (see the comment there).
 *   3. THE PHONE MUST TARGET THE mDNS HOSTNAME, NOT AN IP. This Mac's DHCP
 *      address moves (192.168.1.105 → .59 → .87 over two days) and an IP baked
 *      into a shipped bundle cannot follow it. `DEBUG_LOG_URL` in
 *      `src/lib/undo-debug.ts` therefore falls back to a `.local` name, which
 *      is re-resolved on every lookup. The banner prints the hostname the app
 *      must match.
 *
 * ── ARMING A PROBE BUILD (ONE COMMAND) ──────────────────────────────────────
 * A shipped release has the diagnostic OFF: `UNDO_DEBUG` resolves from
 * `expo.extra.undoDebug`, which `app.config.js` sets only when `DUNBAR_PROBE=1`
 * is in the environment at publish time. So re-arming a capture is:
 *
 *     DUNBAR_PROBE=1 npm run publish:ota -- -y -m "1.4.22 perf probe"
 *
 * and going dark again is the same command without the variable. There is no diff
 * to write and — the part that actually bit — no diff to remember to revert. Add
 * `DEBUG_LOG_URL=http://<ip>:19999/log` to pin the sink to a literal address for
 * a one-off; leave it unset to use the mDNS fallback, which is what trap 3 is about.
 *
 * Nothing here is part of the shipped app; delete with the rest of the diagnostic.
 */

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFile, mkdir } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 19999;

/**
 * Bind every interface on BOTH stacks. `::` with node's default `ipv6Only:false`
 * (macOS `net.inet6.ip6.v6only` is 0) accepts IPv6 connections *and* IPv4 ones as
 * IPv4-mapped addresses, so one listener serves both.
 *
 * This is not incidental. The phone now targets the Mac by its `.local` name
 * (see `DEBUG_LOG_URL` in `src/lib/undo-debug.ts`), and Bonjour advertises this
 * host with AAAA records alongside the A record — so the phone may well connect
 * over IPv6. The previous `0.0.0.0` bind is IPv4-only and would have refused
 * exactly those connections, turning the hostname fix into a fifth silent
 * capture failure.
 */
const HOST = '::';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const LOG_DIR = join(SCRIPT_DIR, '..', 'debug-logs');

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;

/**
 * Best-effort primary LAN IPv4, printed in the banner purely as a diagnostic aid
 * (it is what you `curl` from another machine to prove the server is up). The
 * phone no longer targets an IP at all — it resolves {@link localHostName} over
 * Bonjour, precisely because this address moves with every DHCP lease and took
 * four capture attempts down with it.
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

/**
 * This Mac's Bonjour name (`scutil --get LocalHostName` + `.local`) — the host
 * the phone actually POSTs to. Printed so the banner and the app's
 * `DEBUG_LOG_URL` can be eyeballed for a match in one glance.
 */
function localHostName() {
  try {
    return `${execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim()}.local`;
  } catch {
    return hostname();
  }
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
  if (record.type === 'session-start') {
    console.log(
      `\n${green(bold('● session-start'))} ${dim(at)}  ` +
        `${bold('update')} ${cyan(String(updateId))}  ` +
        `${bold('channel')} ${record.channel ?? '—'}  ` +
        `${bold('runtime')} ${record.runtimeVersion ?? '—'}  ` +
        `${bold('platform')} ${record.platform ?? '—'}`,
    );
    return;
  }

  console.log(`\n${bold('▶ batch')} ${dim(at)}  ${bold('update')} ${cyan(String(updateId))}`);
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
  console.log(`  ${bold('listening')} ${cyan(`http://[${HOST}]:${PORT}/log`)}  ${dim('(dual-stack: IPv6 + IPv4)')}`);
  console.log(
    `  ${bold('phone target')} ${cyan(`http://${localHostName()}:${PORT}/log`)}  ` +
      `${dim('← the app DEBUG_LOG_URL must match this')}`,
  );
  console.log(
    `  ${dim('LAN IPv4 right now')} ${cyan(`http://${lanAddress()}:${PORT}/log`)}  ` +
      `${dim('(moves with DHCP — for curl checks only, not for the app)')}`,
  );
  console.log(`  ${bold('writing')}   ${logFileForNow()}`);
  console.log(`  ${dim(`tail -f ${join(LOG_DIR, 'undo-*.log')} to follow the file`)}`);
  console.log(`\n  ${dim('Ctrl-C to stop. Waiting for POSTs from the phone…')}\n`);
});
