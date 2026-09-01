import type { ThreadItem } from '@/lib/messages-bridge';

/**
 * Reacting to a message with an emoji — the honest version.
 *
 * macOS Messages exposes exactly THREE scriptable commands (`send`, `login`, `logout`): there is no
 * tapback verb, and WhatsApp isn't scriptable at all. So Dunbar CANNOT attach a real reaction to a
 * message. What it can do is SEND the emoji as an ordinary message — which the friend genuinely sees —
 * and then, locally, DISPLAY it folded onto the bubble it was aimed at, the way Messages/WhatsApp draw
 * a tapback. That's what this module models:
 *
 *  1. The send goes out through the normal compose path (the emoji IS the message body).
 *  2. A {@link SentReaction} record remembers WHICH message it was aimed at.
 *  3. {@link applySentReactions} folds the emoji onto that message's badge and HIDES the echo — the
 *     outbound emoji message that comes back from the store on the next read — so the thread shows one
 *     tapback rather than a bare emoji message dangling under the conversation.
 *
 * The records are a local DISPLAY layer, never a claim about what the recipient sees. Their thread
 * shows a normal emoji message, which is exactly what was sent.
 */

/**
 * The six iMessage tapbacks, in Apple's order. Offered as the quick row in the reaction picker because
 * they're the vocabulary people already read as a reaction — and because a heart or a thumbs-up reads
 * as a reaction even when it lands as a plain message on the other side.
 */
export const TAPBACK_EMOJI: readonly string[] = ['❤️', '👍', '👎', '😂', '‼️', '❓'];

/** A locally-recorded emoji reaction: the message it targeted, the emoji, and when we sent it. */
export type SentReaction = {
  /** `ThreadItem.id` of the message the emoji was aimed at. */
  targetItemId: string;
  /** The emoji that was sent as the message body. */
  emoji: string;
  /** Wall-clock ms when the send succeeded — used to match (and hide) the echo message. */
  sentAtMs: number;
};

/** Per-person settings key holding the JSON array of {@link SentReaction} records. */
export function reactionsSettingKey(personId: string): string {
  return `messageReactions.v1.${personId}`;
}

/**
 * Cap on stored records per person. Reactions only matter while their target is still reachable in the
 * loaded thread, so old ones are dead weight; keeping the newest bounds the settings blob.
 */
export const MAX_STORED_REACTIONS = 200;

/**
 * The echo may carry a store timestamp slightly BEFORE our own clock reading (second-granularity
 * `macSeconds`, plus clock skew), so allow a small backward window when matching.
 */
const ECHO_SKEW_BEFORE_MS = 60_000;

/**
 * How long after the send an emoji message may still be claimed as the echo. Bounded so a genuine
 * emoji message sent hours later — a real "❤️" as its own message — is never swallowed as a tapback.
 */
const ECHO_WINDOW_AFTER_MS = 10 * 60_000;

/** True for a well-formed record (defensive: settings are user-writable JSON on disk). */
function isSentReaction(value: unknown): value is SentReaction {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<SentReaction>;
  return (
    typeof r.targetItemId === 'string' &&
    r.targetItemId.length > 0 &&
    typeof r.emoji === 'string' &&
    r.emoji.length > 0 &&
    typeof r.sentAtMs === 'number' &&
    Number.isFinite(r.sentAtMs)
  );
}

/** PURE: parse the stored JSON blob, dropping anything malformed. Never throws. */
export function parseSentReactions(raw: string | undefined | null): SentReaction[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSentReaction);
  } catch {
    return [];
  }
}

/** PURE: serialize records for storage, newest-last and capped to {@link MAX_STORED_REACTIONS}. */
export function serializeSentReactions(list: readonly SentReaction[]): string {
  return JSON.stringify(list.slice(-MAX_STORED_REACTIONS));
}

/**
 * PURE: append a record. Duplicates of the same target+emoji are KEPT (each send is its own record) so
 * every echo has exactly one record to be hidden by — reacting twice sends twice, and both are matched.
 */
export function addSentReaction(
  list: readonly SentReaction[],
  next: SentReaction,
): SentReaction[] {
  return [...list, next].slice(-MAX_STORED_REACTIONS);
}

/** Ms since the epoch for a thread item, preferring the store's own second-granularity stamp. */
function itemMs(item: ThreadItem): number {
  if (typeof item.macSeconds === 'number' && Number.isFinite(item.macSeconds) && item.macSeconds > 0) {
    return item.macSeconds * 1000;
  }
  const parsed = new Date(item.date).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** True when this row is an outbound message whose entire body is exactly `emoji` (nothing else). */
function isEchoOf(item: ThreadItem, emoji: string): boolean {
  if (!item.isFromMe) return false;
  if ((item.text ?? '').trim() !== emoji) return false;
  // A message that also carries media/a contact card is a real message, not our bare-emoji echo.
  if ((item.attachments ?? []).length > 0) return false;
  if ((item.contactCards ?? []).length > 0) return false;
  return true;
}

/** The minimal folded shape {@link applySentReactions} works on (structural — no import cycle). */
type Foldable = { item: ThreadItem; reactions: string[]; reactionOnly?: boolean };

/**
 * PURE: overlay locally-sent reactions onto an already-folded thread.
 *
 * For each record we find its target by `ThreadItem.id` and append the emoji to that message's badge
 * (deduped, so re-reacting the same way never stacks). We then hide the ECHO — the outbound bare-emoji
 * message the store hands back — matching it by body, direction and a bounded time window around the
 * send, and consuming at most ONE echo per record.
 *
 * HONESTY GUARD: an echo is only ever hidden when its badge actually landed on a VISIBLE target. If the
 * target scrolled out of the loaded window (or was never loaded), the emoji message stays as a normal
 * row — hiding it would silently drop a message the user really sent with nothing on screen to explain
 * where it went.
 *
 * Input order and identity are preserved; entries are returned unmutated (badges are copied).
 */
export function applySentReactions<T extends Foldable>(
  folded: readonly T[],
  sent: readonly SentReaction[],
): T[] {
  if (sent.length === 0) return [...folded];

  const out: T[] = folded.map((f) => ({ ...f, reactions: [...f.reactions] }));
  const byId = new Map<string, number>();
  out.forEach((f, i) => {
    if (!byId.has(f.item.id)) byId.set(f.item.id, i);
  });

  const hidden = new Set<number>();

  for (const record of sent) {
    const targetIdx = byId.get(record.targetItemId);
    // Target isn't in the loaded window — leave the emoji message visible (see HONESTY GUARD).
    if (targetIdx === undefined) continue;

    const target = out[targetIdx];
    if (target.reactionOnly) continue;
    if (!target.reactions.includes(record.emoji)) target.reactions.push(record.emoji);

    // Claim the closest unclaimed echo inside the window; the badge is shown either way.
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < out.length; i += 1) {
      if (i === targetIdx || hidden.has(i)) continue;
      if (!isEchoOf(out[i].item, record.emoji)) continue;
      const delta = itemMs(out[i].item) - record.sentAtMs;
      if (delta < -ECHO_SKEW_BEFORE_MS || delta > ECHO_WINDOW_AFTER_MS) continue;
      const dist = Math.abs(delta);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) hidden.add(bestIdx);
  }

  return out.filter((_, i) => !hidden.has(i));
}
