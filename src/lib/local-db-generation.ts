/**
 * LOCAL DATABASE GENERATION — a monotonic counter naming "which database this JS session is looking at".
 *
 * Cross-pass caches in the sync layer remember facts of the form "the local database is the merge of the
 * body that digests to D" (see the unchanged-payload memo in `paired-callhome.ts`). Those facts are about
 * a PARTICULAR database, and the app has two routes that replace one wholesale — `resetDatabaseSync()`
 * (Settings ▸ Reset app) and `installDatabaseBytes()` (the `mode=fulldb` mirror). Both are ordinary
 * function calls: they can clear tables and swap files, but they cannot reach module-scoped state, and
 * only one of them happens to be followed by a JS reload.
 *
 * That left the sync memo surviving a wipe, which is the difference between a wasted pull and lost data:
 * a memo that still claims the wiped database is the merge of the Mac's body lets the phone skip the pull
 * and push its EMPTY database to a Mac that hydrates it wholesale.
 *
 * A counter is the cheapest honest signal. It costs one integer compare on a path that already reads the
 * pairing record, and it is read fresh on every pass rather than snapshotted, so it cannot be consulted
 * too late.
 *
 * Deliberately dependency-free so the two callers (`data/init.ts`, `lib/db-handoff.ts`) and the reader
 * (`lib/paired-callhome.ts`, which db-handoff already sits below) can all import it without a cycle.
 */

let generation = 0;

/** Which database this JS session is on. Only meaningful compared against another reading. */
export function readLocalDbGeneration(): number {
  return generation;
}

/**
 * Announce that the live database has been WIPED OR REPLACED, so every cross-session fact derived from
 * the old one is void. Call it from the routine that does the replacing — not from the UI that triggers
 * it — so a new caller inherits the invalidation instead of having to remember it.
 */
export function noteLocalDatabaseReplaced(): void {
  generation += 1;
}

/** Exposed for tests so a suite can start from a known generation (as if freshly launched). */
export function resetLocalDbGenerationForTests(): void {
  generation = 0;
}
