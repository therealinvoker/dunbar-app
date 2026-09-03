import { useEffect } from 'react';
import { Platform } from 'react-native';

import {
  applyInfoAnswerToPerson,
  applyInfoRequestAnswerByToken,
  createInfoRequest,
  getPerson,
  listInfoRequests,
  markInfoRequestSent,
} from '@/data/repository';
import type { InfoAnswers, InfoField, InfoRequest } from '@/data/types';
import { getOrCreateAnonId } from '@/lib/analytics';
import {
  createAutoInfoRequest,
  type CreateAutoInfoRequestInput,
  type CreateAutoInfoRequestResult,
} from '@/lib/desktop-auto-info-request';
import { sendDesktopMessage } from '@/lib/desktop-text';
import { generateFriendUpdateToken } from '@/lib/info-request';
import { mintInfoRequest, verifyInfoRequestRegistered } from '@/lib/info-request-sync';
import { getDefaultTextChannelSync } from '@/lib/text-client';
import { isWhatsappAutoSendAvailable, sendWhatsappAuto } from '@/lib/whatsapp-send';
import { getUserDisplayName } from '@/hooks/use-user-display-name';

/**
 * Desktop (Electron web) TEXT-BACK apply bridge — the guest→host counterpart of
 * `DesktopWriteBridge`. The desktop text-back pipeline (dunbar-desktop
 * `lib/infoReplyMatch.js` + the sweep job) matches a friend's TEXTED reply to a
 * pending info request, extracts the four `InfoField`s on-device, and forwards
 * the parsed answer INTO this app view so the REAL repository seam applies it —
 * IDENTICALLY to the website poll (same provenance ladder, placement, name +
 * birthday handling). We never re-implement the apply logic in the shell.
 *
 * Async hooks are exposed on `window`: a TOKEN apply (request-linked), its
 * TOKEN-LESS person-scoped sibling (shared vCard / free-text reply with no
 * request row), and the pending-request lister. All always RESOLVE with a
 * structured value (never reject) so the host reads a clean result back over
 * `executeJavaScript` even on failure. Web/desktop only; a no-op on native.
 */

/** A pending request as the desktop matcher needs it (token + person + timing + handles). */
type PendingInfoRequestDTO = {
  id: string;
  personId: string;
  token: string;
  fields: InfoField[];
  sentAt: number;
  expiresAt: number;
  sent: boolean;
  /** The person's messaging handles (phone + email) — the sender-handle match key. */
  handles: string[];
};

type ApplyInfoAnswerInput = { token: string; answers: InfoAnswers };
type ApplyInfoAnswerToPersonInput = { personId: string; answers: InfoAnswers };
type ApplyInfoAnswerResult = { ok: true; applied: boolean } | { ok: false; error: string };
type ListPendingResult =
  | { ok: true; requests: PendingInfoRequestDTO[] }
  | { ok: false; error: string };

/** Project an {@link InfoRequest} (+ its person's handles) to the DTO the desktop matcher consumes. */
function toDTO(r: InfoRequest, handles: string[]): PendingInfoRequestDTO {
  return {
    id: r.id,
    personId: r.personId,
    token: r.token,
    fields: r.fields,
    sentAt: r.sentAt,
    expiresAt: r.expiresAt,
    sent: r.sent,
    handles,
  };
}

/** The person's non-empty messaging handles (phone + email), trimmed. */
function handlesForPerson(person: { phone?: string | null; email?: string | null } | undefined): string[] {
  if (!person) return [];
  return [person.phone, person.email]
    .map((h) => (typeof h === 'string' ? h.trim() : ''))
    .filter((h) => h.length > 0);
}

export function DesktopInfoAnswerBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarApplyInfoAnswer?: (input: ApplyInfoAnswerInput) => Promise<ApplyInfoAnswerResult>;
      __dunbarApplyInfoAnswerToPerson?: (
        input: ApplyInfoAnswerToPersonInput,
      ) => Promise<ApplyInfoAnswerResult>;
      __dunbarListPendingInfoRequests?: () => Promise<ListPendingResult>;
      __dunbarCreateInfoRequest?: (
        input: CreateAutoInfoRequestInput,
      ) => Promise<CreateAutoInfoRequestResult>;
    };

    w.__dunbarApplyInfoAnswer = async (input) => {
      try {
        const token = input && typeof input.token === 'string' ? input.token : '';
        const answers = input && input.answers && typeof input.answers === 'object' ? input.answers : {};
        const applied = await applyInfoRequestAnswerByToken(token, answers);
        return { ok: true, applied };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    // Token-LESS sibling: a shared vCard / free-text reply not tied to a request link
    // has no `info_requests` row, so it applies by personId through the person-scoped
    // repository seam. Same structured-result + never-reject contract as the token bridge.
    w.__dunbarApplyInfoAnswerToPerson = async (input) => {
      try {
        const personId = input && typeof input.personId === 'string' ? input.personId : '';
        const answers = input && input.answers && typeof input.answers === 'object' ? input.answers : {};
        const applied = await applyInfoAnswerToPerson(personId, answers);
        return { ok: true, applied };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    w.__dunbarListPendingInfoRequests = async () => {
      try {
        // Only CONFIRMED-sent, still-pending requests are eligible for a text-back
        // match — a preview-minted-but-never-sent row was never actually asked.
        const rows = (await listInfoRequests({ status: 'pending' })).filter((r) => r.sent);
        const requests = await Promise.all(
          rows.map(async (r) => toDTO(r, handlesForPerson(await getPerson(r.personId)))),
        );
        return { ok: true, requests };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    // AUTOMATIC info request (desktop-initiated). The shell selects WHO to ask and
    // forwards `{ personId, fields, source:'auto' }`; the app performs the mint +
    // repository write + send through its own tested path (see
    // `@/lib/desktop-auto-info-request`). Always resolves a structured result and
    // FAILS CLOSED — the shell releases its send claim on any `ok:false`.
    w.__dunbarCreateInfoRequest = (input) =>
      createAutoInfoRequest(input ?? {}, {
        getPerson,
        listInfoRequests,
        createInfoRequest,
        markInfoRequestSent,
        mintInfoRequest,
        verifyInfoRequestRegistered,
        sendDesktopMessage,
        getDefaultTextChannel: getDefaultTextChannelSync,
        isWhatsappAutoSendAvailable,
        sendWhatsappAuto,
        getUserDisplayName,
        getOrCreateAnonId,
        generateToken: generateFriendUpdateToken,
        now: () => Date.now(),
      });

    return () => {
      delete w.__dunbarApplyInfoAnswer;
      delete w.__dunbarApplyInfoAnswerToPerson;
      delete w.__dunbarListPendingInfoRequests;
      delete w.__dunbarCreateInfoRequest;
    };
  }, []);

  return null;
}
