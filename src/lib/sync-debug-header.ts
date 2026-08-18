/**
 * MAKING THE PHONE'S `userDataVersion` FINDING READABLE FROM THE DESKTOP.
 *
 * The `[udv]` tracer (`user-data-version-trace.ts`) measures exactly which foreground job advances the
 * counter that gates the cheap `/sync-digest.json` probe — but it prints to the PHONE's console, and the
 * phone's console is not observable in this workflow. The desktop terminal is the only log we can read.
 *
 * So the finding rides the sync request itself, exactly the way `client-identity.ts` made "which bundle
 * is this phone on?" readable: one compact header on every sync leg, logged once per pass by the desktop
 * (`dunbar-desktop/lib/clientIdentity.js`). Same shape, same sanitizer, same web exclusion — this is a
 * second passenger on a pipe that already exists, not a new mechanism.
 *
 * What it answers in one line, without anyone plugging in a phone:
 *   - Did the foreground battery move the counter at all, and by how much (`fg`)?
 *   - Did movement arrive AFTER the battery finished (`def`)? That distinguishes the two remaining
 *     explanations, which need completely different fixes: a job that still writes (fix the job) versus
 *     `store.ts`'s SYNCHRONOUS suppression scopes failing to cover asynchronously-delivered native
 *     change events (fix the suppression). No amount of skip-when-clean work helps in the second case.
 *   - WHICH job moved it (`job=<name>:<delta>`, movers only) — the culprit, named.
 *   - WHICH TABLE it moved for (`tbl=<name>:<count>`) — the culprit, named again, but attributed at the
 *     change event instead of by which job was awaiting when it landed. Needed because those two can
 *     disagree, and did: a calendar-import `settings` write delivered a tick late was reported against the
 *     daily-nudge job, which writes nothing, and the search went to the wrong file for a round.
 *   - Why the probe was or wasn't offered (`gate`, `v`, `merged`) — read at the decision itself, so we
 *     never again have to infer the phone's intent from whether a body came back.
 *
 * GATED behind the same `DUNBAR_DEBUG` flag as the tracer, so a normal production build sends nothing at
 * all. NO PII: job names and integers only.
 */

import { Platform } from 'react-native';

import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { readUserDataVersionTrace } from '@/lib/user-data-version-record';

/**
 * The header carrying the sync diagnostic. A sibling of `X-Dunbar-Client` rather than an extension of
 * it: identity is permanent and always sent, this is diagnostic and only present under the debug flag,
 * and keeping them separate means the desktop's "no identity ⇒ old bundle" conclusion stays sound.
 */
export const SYNC_DEBUG_HEADER = 'X-Dunbar-Sync-Debug';

/**
 * `gate=` value when the phone offered its memoized digest, so a probe WAS sent.
 *
 * Note this no longer implies the pass was idle. The digest is offered whenever one exists, because it
 * answers a question purely about the REMOTE; whether the phone also owes an UPLOAD is a separate fact,
 * read off `v=` versus `merged=` (unequal means a local edit is still owed, and that pass skips the
 * download but pushes). See the gate in `paired-callhome.ts`.
 */
export const GATE_ARMED = 'armed';

/**
 * `gate=` value when no digest was offered at all, so the pass had to pull the whole body blind. Since the
 * digest stopped being withheld for local edits, this means the memo was genuinely COLD: a first-ever
 * pairing, or a relaunch with nothing persisted.
 */
export const GATE_WITHHELD = 'withheld';

/** The facts the header renders, kept separate from the recording so the rendering stays pure. */
export type SyncDebugFacts = {
  /** Net counter movement observed inside the last foreground battery, or null if none has run. */
  foregroundInline: number | null;
  /** Movement observed a macrotask after the battery closed; null when not yet re-read. */
  foregroundDeferred: number | null;
  /** Net counter movement across cold-start init, or null when this isn't a cold start. */
  initInline: number | null;
  /** Jobs that moved the counter, in order. */
  movers: readonly { name: string; delta: number }[];
  /** Tables the counter was actually advanced for, tallied at the change events themselves. */
  countedTables?: Record<string, number>;
  /** The comparison the probe decision made, or null when no pass has reached it yet. */
  probe: {
    versionBefore: number;
    lastMergedVersion: number | null;
    offered: boolean;
    suppressedRows?: number;
  } | null;
};

/**
 * Strip anything that can't safely ride in an HTTP header value — the SAME allowlist
 * `client-identity.ts` uses, and mandatory for the same reason: the `/sync-push` head is assembled by
 * raw string concatenation onto a TCP socket, so a stray CR/LF would split the request head rather than
 * merely produce an odd header. Dropping `;` and `=` also means no value can forge an extra field, which
 * matters here because one of the values is a job NAME.
 */
function sanitize(value: string): string {
  return value.replace(/[^\w.+\-:/ ]/g, '').trim();
}

/** Render one `key=value` field, or null when there is no value worth sending. */
function field(key: string, value: number | null): string | null {
  return value == null ? null : `${key}=${value}`;
}

/**
 * Render the facts into the compact, single-line-parseable value, e.g.
 * `fg=2; def=0; gate=withheld; v=41; merged=39; job=backfillContactThumbnails:2`.
 *
 * Pure, so every combination is unit-testable without a device. Unknown fields are OMITTED rather than
 * sent as a placeholder, and `def` is deliberately distinguishable from absent: `def=0` means "re-read,
 * nothing arrived late" (suppression is holding) while a missing `def` means "not measured yet", and
 * confusing those two would point the next fix at the wrong layer.
 */
export function formatSyncDebug(facts: SyncDebugFacts): string {
  const probe = facts.probe;
  const fields = [
    field('fg', facts.foregroundInline),
    field('def', facts.foregroundDeferred),
    field('init', facts.initInline),
    probe ? `gate=${probe.offered ? GATE_ARMED : GATE_WITHHELD}` : null,
    probe ? `v=${probe.versionBefore}` : null,
    probe ? `merged=${probe.lastMergedVersion ?? 'none'}` : null,
    // Rows the store has counted inside suppression scopes. `rows=0` after a pass that applied a ~24k-row
    // snapshot means SQLite's `total_changes()` isn't reaching the store, which would disable both the
    // async-delivery credit and the watermark reseat at once — a different fix from either of them.
    probe ? field('rows', probe.suppressedRows ?? null) : null,
    ...facts.movers.map((m) => {
      const name = sanitize(m.name);
      return name === '' ? null : `job=${name}:${m.delta}`;
    }),
    // The table tally, which attributes the movement at the change event rather than by which job happened
    // to be awaiting when it landed. Sent alongside `job=` rather than instead of it precisely so the two
    // can be COMPARED: they agreed on nothing the last time this mattered, and the table was right.
    ...Object.entries(facts.countedTables ?? {}).map(([table, count]) => {
      const name = sanitize(table);
      return name === '' ? null : `tbl=${name}:${count}`;
    }),
  ];
  return fields.filter((f): f is string => f !== null).join('; ');
}

/**
 * The header object to spread into a `fetch` init, alongside `clientIdentityHeaders()`.
 *
 * EMPTY unless the debug flag is on, so a production build sends nothing — and empty ON WEB for the same
 * load-bearing reason as the identity header: a non-safelisted request header turns every cross-origin
 * sync `fetch` into a PREFLIGHTED one, and the desktop's LAN server answers 404 to the `OPTIONS`, which
 * would break desktop-initiated sync outright. Also empty when there is genuinely nothing recorded yet,
 * so an early request doesn't send a content-free header the desktop would log as a finding.
 */
export function syncDebugHeaders(): Record<string, string> {
  if (Platform.OS === 'web') return {};
  const value = syncDebugValue();
  return value === '' ? {} : { [SYNC_DEBUG_HEADER]: value };
}

/**
 * The header VALUE for the current recorded state, or `''` when there is nothing to send.
 *
 * The flag check lives HERE rather than only in {@link syncDebugHeaders} so that the raw-socket push head
 * — which takes a bare string rather than a header object — is gated by construction and can't attach
 * the header in a production build by forgetting to ask. Never throws: diagnostics must not break a sync.
 */
export function syncDebugValue(): string {
  if (!isDebugLoggingEnabled()) return '';
  try {
    return formatSyncDebug(readUserDataVersionTrace());
  } catch {
    return '';
  }
}
