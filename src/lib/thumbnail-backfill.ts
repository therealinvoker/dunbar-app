/**
 * Incremental backfill of inline contact-photo thumbnails.
 *
 * Existing installs have photos on disk and an empty `photo_thumb` column, so
 * their contacts still arrive on a synced desktop as initials. This walks those
 * rows a few at a time and fills the column in, without ever being something
 * the user can feel:
 *
 * - **Never on the launch path.** The caller schedules it after interactions,
 *   and it does no work at all when the binary can't encode (see
 *   {@link isThumbnailEncoderAvailable}) — no query, no file reads.
 * - **Chunked and budgeted.** Each pass processes small batches until a wall
 *   clock budget expires, then stops and resumes later, so it can never hold
 *   the CPU for minutes in one stretch.
 * - **Yields between chunks.** Encoding runs on a native background thread, so
 *   the JS thread is already idle while awaiting; a macrotask yield between
 *   chunks additionally lets React flush renders and touches.
 * - **Resumable and idempotent.** Progress lives in the data — a row leaves the
 *   candidate query as soon as its outcome is written — so an interrupted pass,
 *   a force-quit, or a crash costs at most the handful of photos in flight, and
 *   a re-run never redoes finished work.
 * - **Interrupt-safe.** Every row is an independent committed write; there is no
 *   partial state to unwind.
 */

import {
  listThumbnailBackfillCandidates,
  notifyThumbnailsChanged,
  setPersonThumbnail,
} from '@/data/repository';
import { mapWithConcurrency } from '@/lib/async-pool';
import { resolveStoredPhotoUri } from '@/lib/avatar-path';
import { encodeAvatarThumbnail, isThumbnailEncoderAvailable } from '@/lib/avatar-thumbnail';

/** Rows fetched and written per chunk. Small so a pass is easy to interrupt. */
const THUMBNAIL_BACKFILL_CHUNK = 12;

/** How long one pass may run before yielding the rest to a later pass. */
const THUMBNAIL_BACKFILL_BUDGET_MS = 4_000;

/** Photos encoded at once. Bounded so a big book can't flood native decoders. */
const THUMBNAIL_BACKFILL_CONCURRENCY = 3;

/** Gap between self-rescheduled passes during a long session. */
const THUMBNAIL_BACKFILL_RESUME_MS = 20_000;

export type ThumbnailBackfillStatus =
  /** This build has no image encoder — nothing was attempted. */
  | 'unavailable'
  /** Nothing left to do. */
  | 'complete'
  /** The budget ran out with candidates remaining; call again to continue. */
  | 'partial';

export type ThumbnailBackfillResult = {
  status: ThumbnailBackfillStatus;
  /** Rows that got a real thumbnail this pass. */
  generated: number;
  /** Rows marked as permanently unencodable this pass. */
  failed: number;
};

export type ThumbnailBackfillOptions = {
  chunkSize?: number;
  budgetMs?: number;
  concurrency?: number;
};

let inFlight = false;

/** Hand the JS thread back so React can flush renders and touch handling. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Run one budgeted pass. Safe to call at any time and from anywhere: concurrent
 * calls collapse into the one already running, and every failure mode resolves
 * rather than throwing.
 */
export async function runThumbnailBackfill(
  options: ThumbnailBackfillOptions = {},
): Promise<ThumbnailBackfillResult> {
  const chunkSize = options.chunkSize ?? THUMBNAIL_BACKFILL_CHUNK;
  const budgetMs = options.budgetMs ?? THUMBNAIL_BACKFILL_BUDGET_MS;
  const concurrency = options.concurrency ?? THUMBNAIL_BACKFILL_CONCURRENCY;

  // A build without the native encoder must not even query — an old binary
  // running a newer JS bundle over the air lands here and does nothing until a
  // native build ships the encoder.
  if (!isThumbnailEncoderAvailable()) return { status: 'unavailable', generated: 0, failed: 0 };
  if (inFlight) return { status: 'partial', generated: 0, failed: 0 };

  inFlight = true;
  const deadline = Date.now() + budgetMs;
  let generated = 0;
  let failed = 0;

  try {
    for (;;) {
      const batch = listThumbnailBackfillCandidates(chunkSize);
      if (batch.length === 0) return { status: 'complete', generated, failed };

      const thumbs = await mapWithConcurrency(batch, concurrency, (row) => {
        const absolute = resolveStoredPhotoUri(row.photoUri);
        return absolute ? encodeAvatarThumbnail(absolute) : Promise.resolve(undefined);
      });

      let chunkGenerated = 0;
      for (let i = 0; i < batch.length; i++) {
        const thumb = thumbs[i];
        // An undefined result is recorded too — as the "don't retry" sentinel —
        // so a row whose file is gone can't keep the backfill spinning forever.
        setPersonThumbnail(batch[i].id, thumb);
        if (thumb) chunkGenerated += 1;
        else failed += 1;
      }
      generated += chunkGenerated;
      // One re-render per chunk, not per photo.
      if (chunkGenerated > 0) notifyThumbnailsChanged();

      // A short batch means the candidate query is drained.
      if (batch.length < chunkSize) return { status: 'complete', generated, failed };
      if (Date.now() >= deadline) return { status: 'partial', generated, failed };
      await yieldToUi();
    }
  } catch {
    // Best-effort background work: keep whatever landed and let the next pass
    // resume from the same query.
    return { status: 'partial', generated, failed };
  } finally {
    inFlight = false;
  }
}

/**
 * Launch hook: fill in missing thumbnails in the background, continuing across
 * passes until the address book is done. Fire-and-forget — safe to call
 * unconditionally on every foreground, since it no-ops when there's nothing to
 * do or nothing to do it with.
 *
 * A pass that hits its budget reschedules itself after a pause instead of
 * pressing on, so a first-run backfill of a large book still finishes within a
 * session while leaving long gaps of idle between bursts.
 */
export function backfillContactThumbnails(): void {
  void (async () => {
    try {
      const result = await runThumbnailBackfill();
      if (result.status === 'partial') {
        setTimeout(backfillContactThumbnails, THUMBNAIL_BACKFILL_RESUME_MS);
      }
    } catch {
      // Never surface background maintenance failures.
    }
  })();
}
