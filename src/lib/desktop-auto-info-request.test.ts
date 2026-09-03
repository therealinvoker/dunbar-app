/// <reference types="jest" />
// The module transitively imports `@/lib/info-request`, which pulls in
// expo-crypto. Token generation is INJECTED here (never the real one), so stub
// the native module out so the import is a plain no-op under Jest.
jest.mock('expo-crypto', () => ({}));
// The channel resolver (`@/lib/text-client`) transitively imports `@/data/repository` → `@/data/db`,
// which opens a native SQLite handle at module load. Stub the DB out (the standard app-test pattern)
// so this pure orchestration test never touches expo-sqlite; every effect is injected as a dep anyway.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

import { createAutoInfoRequest, type AutoInfoRequestDeps } from './desktop-auto-info-request';

import type { InfoField, InfoRequest, Person } from '@/data/types';

const PERSON_ID = 'p1';
const FIELDS: InfoField[] = ['mailing_address', 'birthday'];

function person(overrides: Partial<Person> = {}): Person {
  return { id: PERSON_ID, name: 'Jane Doe', phone: '+14155550100', ...overrides } as unknown as Person;
}

function openRequest(overrides: Partial<InfoRequest> = {}): InfoRequest {
  return {
    id: 'ir_existing',
    personId: PERSON_ID,
    token: 'existing-token',
    fields: FIELDS,
    medium: 'text',
    status: 'pending',
    sent: true,
    sentAt: 1,
    expiresAt: 9_999_999_999_999,
    ...overrides,
  } as unknown as InfoRequest;
}

/**
 * A deps set whose every effectful call is a spy on the happy path, plus a shared
 * `order` log so a test can assert mint-before-write. Individual tests override
 * only what they exercise.
 */
function makeDeps(overrides: Partial<AutoInfoRequestDeps> = {}): {
  deps: AutoInfoRequestDeps;
  order: string[];
} {
  const order: string[] = [];
  const deps: AutoInfoRequestDeps = {
    getPerson: jest.fn(async () => person()),
    listInfoRequests: jest.fn(async () => []),
    createInfoRequest: jest.fn(async () => {
      order.push('createInfoRequest');
    }),
    markInfoRequestSent: jest.fn(async () => {
      order.push('markInfoRequestSent');
    }),
    mintInfoRequest: jest.fn(async () => {
      order.push('mintInfoRequest');
      return 'ok';
    }),
    verifyInfoRequestRegistered: jest.fn(async () => true),
    sendDesktopMessage: jest.fn(async () => {
      order.push('sendDesktopMessage');
      return { ok: true };
    }),
    getDefaultTextChannel: jest.fn(() => undefined),
    isWhatsappAutoSendAvailable: jest.fn(() => true),
    sendWhatsappAuto: jest.fn(async () => {
      order.push('sendWhatsappAuto');
      return { ok: true as const, status: 'sent' as const };
    }),
    getUserDisplayName: jest.fn(() => 'Ryan'),
    getOrCreateAnonId: jest.fn(async () => 'anon-1'),
    generateToken: jest.fn(() => 'fresh-token'),
    now: jest.fn(() => 1_000),
    ...overrides,
  };
  return { deps, order };
}

describe('createAutoInfoRequest', () => {
  it('mints the token BEFORE writing the row, then sends and marks sent (happy path)', async () => {
    const { deps, order } = makeDeps();

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS, source: 'auto' }, deps);

    expect(res).toEqual({ ok: true, token: 'fresh-token', sent: true, alreadyOpen: false, requestId: undefined });
    // The invariant that makes the dead-link bug impossible: mint precedes the write.
    expect(order).toEqual(['mintInfoRequest', 'createInfoRequest', 'sendDesktopMessage', 'markInfoRequestSent']);
    expect(deps.mintInfoRequest).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'fresh-token', requesterName: 'Ryan', fields: FIELDS }),
    );
    expect(deps.createInfoRequest).toHaveBeenCalledWith(
      expect.objectContaining({ personId: PERSON_ID, token: 'fresh-token', medium: 'text', sent: false }),
    );
  });

  it('FAILS CLOSED and never writes an unminted row when the mint does not register', async () => {
    const { deps } = makeDeps({
      mintInfoRequest: jest.fn(async () => 'failed'),
      verifyInfoRequestRegistered: jest.fn(async () => false),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'friend-update link could not be registered' });
    // The whole point: no row and no message when the token isn't live.
    expect(deps.createInfoRequest).not.toHaveBeenCalled();
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled();
    expect(deps.markInfoRequestSent).not.toHaveBeenCalled();
  });

  it('does not mint, write, or send a second time for an already-open (sent) request', async () => {
    const { deps } = makeDeps({
      listInfoRequests: jest.fn(async () => [openRequest({ sent: true })]),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({
      ok: true,
      token: 'existing-token',
      sent: false,
      alreadyOpen: true,
      requestId: 'ir_existing',
    });
    expect(deps.mintInfoRequest).not.toHaveBeenCalled();
    expect(deps.createInfoRequest).not.toHaveBeenCalled();
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled();
  });

  it('reuses an existing UNSENT request (retries the send) without creating a second row', async () => {
    const { deps, order } = makeDeps({
      listInfoRequests: jest.fn(async () => [openRequest({ sent: false, token: 'reused-token' })]),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: true, token: 'reused-token', sent: true, alreadyOpen: true, requestId: 'ir_existing' });
    expect(deps.generateToken).not.toHaveBeenCalled();
    expect(deps.createInfoRequest).not.toHaveBeenCalled(); // never a second row
    expect(order).toEqual(['mintInfoRequest', 'sendDesktopMessage', 'markInfoRequestSent']);
    expect(deps.mintInfoRequest).toHaveBeenCalledWith(expect.objectContaining({ token: 'reused-token' }));
  });

  it('fails closed (does not mark sent) when the desktop send fails, leaving the row for a retry', async () => {
    const { deps } = makeDeps({
      sendDesktopMessage: jest.fn(async () => ({ ok: false, code: 'denied' })),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'send failed (denied)' });
    expect(deps.createInfoRequest).toHaveBeenCalledTimes(1); // row written (token is registered)…
    expect(deps.markInfoRequestSent).not.toHaveBeenCalled(); // …but never marked sent
  });

  it('sends on WhatsApp (not iMessage) when the last text with the friend was on WhatsApp', async () => {
    const { deps, order } = makeDeps({
      getPerson: jest.fn(async () =>
        person({ touchpoints: [{ channel: 'whatsapp', daysAgo: 2 }] } as unknown as Partial<Person>),
      ),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: true, token: 'fresh-token', sent: true, alreadyOpen: false, requestId: undefined });
    expect(deps.sendWhatsappAuto).toHaveBeenCalledWith('+14155550100', expect.any(String));
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled(); // never crosses to iMessage
    expect(order).toEqual(['mintInfoRequest', 'createInfoRequest', 'sendWhatsappAuto', 'markInfoRequestSent']);
  });

  it('routes to WhatsApp on a per-friend WhatsApp override even with no thread history', async () => {
    const { deps } = makeDeps({
      getPerson: jest.fn(async () => person({ preferredTextChannel: 'whatsapp' })),
    });

    await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(deps.sendWhatsappAuto).toHaveBeenCalledTimes(1);
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled();
  });

  it('HOLDS (never crosses to iMessage) when WhatsApp is the thread but this build cannot auto-send there', async () => {
    const { deps } = makeDeps({
      getPerson: jest.fn(async () => person({ preferredTextChannel: 'whatsapp' })),
      isWhatsappAutoSendAvailable: jest.fn(() => false),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'whatsapp-auto-send-unavailable' });
    expect(deps.sendWhatsappAuto).not.toHaveBeenCalled();
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled();
    expect(deps.createInfoRequest).toHaveBeenCalledTimes(1); // row stays (registered, unsent) for a retry
    expect(deps.markInfoRequestSent).not.toHaveBeenCalled();
  });

  it('HOLDS with a needs-accessibility reason when WhatsApp could only prefill (Accessibility ungranted)', async () => {
    const { deps } = makeDeps({
      getPerson: jest.fn(async () => person({ preferredTextChannel: 'whatsapp' })),
      sendWhatsappAuto: jest.fn(async () => ({
        ok: true as const,
        status: 'prefilled-only' as const,
        needsAccessibilityPermission: true,
      })),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'whatsapp-needs-accessibility' });
    expect(deps.sendDesktopMessage).not.toHaveBeenCalled();
    expect(deps.markInfoRequestSent).not.toHaveBeenCalled();
  });

  it('treats a dormant backend as registered (mirrors the manual send path)', async () => {
    const { deps } = makeDeps({ mintInfoRequest: jest.fn(async () => 'dormant') });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res.ok).toBe(true);
    expect(deps.verifyInfoRequestRegistered).not.toHaveBeenCalled();
    expect(deps.createInfoRequest).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing personId, invalid fields, an unknown person, and a handle-less friend', async () => {
    const noId = await createAutoInfoRequest({ fields: FIELDS }, makeDeps().deps);
    expect(noId).toEqual({ ok: false, error: 'personId is required' });

    const noFields = await createAutoInfoRequest({ personId: PERSON_ID, fields: ['nope'] }, makeDeps().deps);
    expect(noFields).toEqual({ ok: false, error: 'at least one valid field is required' });

    const missing = await createAutoInfoRequest(
      { personId: PERSON_ID, fields: FIELDS },
      makeDeps({ getPerson: jest.fn(async () => undefined) }).deps,
    );
    expect(missing).toEqual({ ok: false, error: `no person found with id "${PERSON_ID}"` });

    const noHandle = await createAutoInfoRequest(
      { personId: PERSON_ID, fields: FIELDS },
      makeDeps({ getPerson: jest.fn(async () => person({ phone: undefined, email: undefined })) }).deps,
    );
    expect(noHandle).toEqual({ ok: false, error: 'friend has no phone or email to message' });
  });

  it('fails closed when the requester has no display name set (cannot mint a nameless link)', async () => {
    const { deps } = makeDeps({ getUserDisplayName: jest.fn(() => '   ') });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'no requester name set' });
    expect(deps.mintInfoRequest).not.toHaveBeenCalled();
    expect(deps.createInfoRequest).not.toHaveBeenCalled();
  });

  it('never rejects — a thrown dependency resolves to a structured error', async () => {
    const { deps } = makeDeps({
      getPerson: jest.fn(async () => {
        throw new Error('db exploded');
      }),
    });

    const res = await createAutoInfoRequest({ personId: PERSON_ID, fields: FIELDS }, deps);

    expect(res).toEqual({ ok: false, error: 'db exploded' });
  });
});
