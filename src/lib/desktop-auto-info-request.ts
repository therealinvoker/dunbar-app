import { firstNameOf, personalize } from '@/lib/broadcast';
import {
  buildFriendUpdateUrl,
  buildInfoRequestMessage,
  INFO_FIELD_ORDER,
  INFO_REQUEST_TTL_MS,
} from '@/lib/info-request';

import type { CreateInfoRequestInput } from '@/data/repository';
import type { InfoField, InfoRequest, Person } from '@/data/types';
import type { DesktopMessageResult } from '@/lib/desktop-text';
import type { MintInfoRequestParams, MintResult } from '@/lib/info-request-sync';
import {
  type DefaultTextChannel,
  lastTextMediumFromTouchpoints,
  resolveTextChannelWithDefault,
} from '@/lib/text-client';
import type { WhatsappAutoSendResult } from '@/lib/whatsapp-send';

/**
 * The APP-SIDE half of the desktop's AUTOMATIC info request (dunbar-desktop
 * `lib/autoInfoRequest.js` + main.js `requestAutoInfoForNewContacts`). The shell
 * decides WHO to ask, but creating a request is something it deliberately cannot
 * do for itself: the friend-update token must be MINTED server-side BEFORE the row
 * is written, and a row written with an unminted token is a permanent dead link
 * (the friend's answer 404s forever). So the shell forwards
 * `{ personId, fields, source }` into this app view over the
 * `window.__dunbarCreateInfoRequest` bridge, and this performs the exact app-only
 * steps of the MANUAL send (`src/app/request-info.tsx`) in the correct order —
 * mint → write the pending row → send over the desktop Messages seam → mark sent
 * — reusing the same `mintInfoRequest` / `createInfoRequest` / `sendDesktopMessage`
 * / `markInfoRequestSent` seam so its behaviour can never drift from the manual
 * path.
 *
 * FAIL CLOSED: any failure resolves `{ ok:false, error }` and NO row with an
 * unminted token is ever written — the desktop caller relies on this to release
 * its send claim and send nothing. IDEMPOTENT-FRIENDLY: an already-open request
 * for the same person+fields is never minted or written twice.
 *
 * All effectful IO is injected as {@link AutoInfoRequestDeps} so this is unit-
 * testable without a database, a network, or a `window`; the thin `window`
 * registration (with the real deps) lives in
 * {@link file://./../components/DesktopInfoAnswerBridge.tsx}.
 */

/** The shell-supplied payload: `{ personId, fields, source:'auto' }` (validated here). */
export type CreateAutoInfoRequestInput = {
  personId?: unknown;
  fields?: unknown;
  source?: unknown;
};

/**
 * Structured result the desktop bridge reads back over `executeJavaScript`. The
 * shell only branches on `ok === true`; the extra fields aid debugging + tests.
 * `sent` is whether a message went out on THIS call (false for an already-open
 * request); `alreadyOpen` flags that an existing pending request was reused.
 */
export type CreateAutoInfoRequestResult =
  | { ok: true; token: string; sent: boolean; alreadyOpen: boolean; requestId?: string }
  | { ok: false; error: string };

/** The effectful surface this orchestration composes — injected for testability. */
export type AutoInfoRequestDeps = {
  getPerson: (id: string) => Promise<Person | undefined>;
  listInfoRequests: (filter: {
    personId?: string;
    status?: 'pending' | 'received' | 'dead' | 'expired';
  }) => Promise<InfoRequest[]>;
  createInfoRequest: (input: CreateInfoRequestInput) => Promise<void>;
  markInfoRequestSent: (token: string) => Promise<void>;
  mintInfoRequest: (params: MintInfoRequestParams) => Promise<MintResult>;
  verifyInfoRequestRegistered: (token: string) => Promise<boolean>;
  sendDesktopMessage: (handle: string, body: string) => Promise<DesktopMessageResult>;
  /** The user's global default text app, so a friend with no per-friend channel + no thread history
   * still routes deterministically (never the interactive picker — an automatic request can't ask). */
  getDefaultTextChannel: () => DefaultTextChannel | undefined;
  /** True when this desktop build can auto-SEND on WhatsApp (the `__dunbarWhatsappSend` bridge exists). */
  isWhatsappAutoSendAvailable: () => boolean;
  /** Aggressive-prefill WhatsApp send (opens the chat + presses Return via Accessibility). */
  sendWhatsappAuto: (phone: string, body: string) => Promise<WhatsappAutoSendResult>;
  getUserDisplayName: () => string;
  getOrCreateAnonId: () => Promise<string>;
  generateToken: () => string;
  now: () => number;
};

/** Validate + canonicalize the shell's `fields` into a de-duplicated `InfoField[]`. */
function normalizeFields(raw: unknown): InfoField[] {
  if (!Array.isArray(raw)) return [];
  const wanted = new Set(raw.filter((f): f is string => typeof f === 'string'));
  return INFO_FIELD_ORDER.filter((f) => wanted.has(f));
}

/** Whether an existing request already asks for every one of the requested fields. */
function requestCovers(req: InfoRequest, fields: InfoField[]): boolean {
  return fields.every((f) => req.fields.includes(f));
}

/**
 * Create + send an automatic info request for one newly-added friend, mirroring
 * the manual `request-info.tsx` desktop path. Never throws — always resolves a
 * {@link CreateAutoInfoRequestResult}.
 */
export async function createAutoInfoRequest(
  input: CreateAutoInfoRequestInput,
  deps: AutoInfoRequestDeps,
): Promise<CreateAutoInfoRequestResult> {
  try {
    const personId = typeof input?.personId === 'string' ? input.personId.trim() : '';
    if (!personId) return { ok: false, error: 'personId is required' };

    const fields = normalizeFields(input?.fields);
    if (fields.length === 0) return { ok: false, error: 'at least one valid field is required' };

    const person = await deps.getPerson(personId);
    if (!person) return { ok: false, error: `no person found with id "${personId}"` };

    // Messages accepts an email as an iMessage participant, so a phone-less friend
    // is still reachable via their email — same handle rule as request-info.tsx.
    const handle = (person.phone || person.email || '').trim();
    if (!handle) return { ok: false, error: 'friend has no phone or email to message' };

    // IDEMPOTENCY: reuse an existing OPEN (pending) request that already covers the
    // requested fields. If it was already SENT the friend has been asked — do
    // nothing (no second mint, no second row, no second message). If it is UNSENT
    // it is a prior attempt whose mint landed but whose send failed; reuse its
    // token + row below (NEVER a second row) and retry only the send.
    const pending = await deps.listInfoRequests({ personId, status: 'pending' });
    const open = pending.find((r) => requestCovers(r, fields));
    if (open && open.sent) {
      return { ok: true, token: open.token, sent: false, alreadyOpen: true, requestId: open.id };
    }

    // Mint AND the message body both need the requester's name (the backend 400s
    // without one). No name → fail CLOSED rather than mint/send a nameless link.
    const userName = deps.getUserDisplayName().trim();
    if (!userName) return { ok: false, error: 'no requester name set' };

    const reuse = open && !open.sent ? open : null;
    const effectiveFields = reuse ? reuse.fields : fields;
    const token = reuse ? reuse.token : deps.generateToken();
    const expiresAt = reuse ? reuse.expiresAt : deps.now() + INFO_REQUEST_TTL_MS;
    const ownerRef = await deps.getOrCreateAnonId().catch(() => '');

    // MINT FIRST. Never write a row / send a link whose token the backend hasn't
    // registered — that is exactly the permanent dead-link bug. `'dormant'` (the
    // backend is intentionally off) and a public-GET liveness check both count as
    // registered, mirroring request-info.tsx's gate so behaviour can't drift.
    const mint = await deps.mintInfoRequest({
      token,
      ownerRef,
      requesterName: userName,
      firstName: firstNameOf(person.name),
      knownName: person.name,
      fields: effectiveFields,
      expiresAt,
    });
    const registered =
      mint === 'ok' || mint === 'dormant' || (await deps.verifyInfoRequestRegistered(token));
    if (!registered) {
      return { ok: false, error: 'friend-update link could not be registered' };
    }

    // Write the pending row ONLY once the token is registered. A reused (unsent)
    // row already exists — never create a second one.
    if (!reuse) {
      await deps.createInfoRequest({
        personId,
        token,
        fields: effectiveFields,
        medium: 'text',
        expiresAt,
        sent: false,
      });
    }

    // SEND on the channel the friend's conversation actually lives on. Resolve it the SAME way the
    // inbox quick-reply does — a per-friend override wins, then the medium of the last text with them,
    // then the global default — so a WhatsApp-only friend (like a contact you've only ever WhatsApped)
    // is asked on WhatsApp, not iMessage. An automatic request can never open the interactive picker,
    // so a null resolution (global default 'ask'/unset) falls back to Messages.
    const body = personalize(
      buildInfoRequestMessage({ userName, fields: effectiveFields, link: buildFriendUpdateUrl(token) }),
      person.name,
    );
    const channel =
      resolveTextChannelWithDefault(
        { phone: person.phone, preferredTextChannel: person.preferredTextChannel },
        deps.getDefaultTextChannel(),
        lastTextMediumFromTouchpoints(person.touchpoints),
      ) ?? 'messages';

    if (channel === 'whatsapp' && person.phone) {
      // The thread is on WhatsApp. NEVER silently cross to iMessage — that is the exact wrong-channel
      // send this fixes. If this build/OS can't complete a WhatsApp auto-send, HOLD (leave the unsent
      // row for a later pass) rather than deliver on the wrong app.
      if (!deps.isWhatsappAutoSendAvailable()) {
        return { ok: false, error: 'whatsapp-auto-send-unavailable' };
      }
      const wa = await deps.sendWhatsappAuto(person.phone, body);
      if (wa.status !== 'sent') {
        // prefilled-only ⇒ macOS Accessibility isn't granted so the draft can't be sent for the user;
        // failed/unsupported ⇒ the bridge couldn't deliver. Either way HOLD (the startup Accessibility
        // prompt gets the grant); the registered, unsent row is reused + retried next pass.
        const reason =
          wa.status === 'prefilled-only' ? 'whatsapp-needs-accessibility' : `whatsapp-send-${wa.status}`;
        return { ok: false, error: reason };
      }
    } else {
      // Messages (iMessage/SMS) background-send seam — the same one the manual desktop path uses.
      const res = await deps.sendDesktopMessage(handle, body);
      if (!res || !res.ok) {
        // Fail CLOSED: the registered (unsent) row stays so a later pass reuses its
        // token and retries; tell the caller nothing was sent so it releases its claim.
        return { ok: false, error: res?.code ? `send failed (${res.code})` : 'send failed' };
      }
    }

    await deps.markInfoRequestSent(token);
    return { ok: true, token, sent: true, alreadyOpen: Boolean(reuse), requestId: reuse?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
