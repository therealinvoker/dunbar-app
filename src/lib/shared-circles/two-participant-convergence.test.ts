/// <reference types="jest" />

/**
 * THE PRODUCT PROMISE, end to end: "when both users add new friends to circles,
 * they grow and both users see anyone in the circle."
 *
 * Every other test in this folder exercises one layer with the ones beneath it
 * stubbed. This one wires TWO participants — separate device stores, separate
 * ed25519 identities, real encryption/signing — to a FAKE RELAY that implements
 * the actual `/members` + `/ops` contract from `dunbar-website/BACKEND.md`, and
 * asserts the round trip in BOTH directions.
 *
 * It exists because the feature was one-way in production and no unit test could
 * have caught it: the invitee wrote the whole roster at join time, but nobody
 * ever told the INVITER about the invitee, so `verifyAndDecodeOp` rejected every
 * op the invitee signed as `unknown-member` — silently, since a rejected op is
 * deliberately skipped rather than thrown. Each layer was correct on its own;
 * only two participants sharing a relay reveal it.
 *
 * The relay is a mocked global `fetch` (the same shape `relay-client.test.ts`
 * uses) rather than a module mock, so the real `relay-client` canonicalization,
 * signing, and response parsing all run — this is a test of the protocol, not of
 * our own mocks.
 */

// Inlined rather than shared with a const: a `jest.mock` factory is hoisted
// above every module-scope binding it does not `mock`-prefix.
jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://relay.test',
  isSharedCircleRelayConfigured: () => true,
}));

// One in-memory store PER DEVICE, with a module-level pointer the test flips to
// say "this call is happening on Ada's machine". Both the settings table (which
// holds each device's identity keypair) and the shared-circle tables route
// through it, so the two participants can never see each other's local state
// except through the relay — which is the whole point.
type DeviceStore = {
  settings: Map<string, string>;
  circles: Map<string, { id: string; name: string; circleKey: string; myRole: string }>;
  members: Map<string, LocalMember>;
  contributions: Map<string, LocalContribution>;
  /** one member's removals of OTHER members' contributions — never a write to the target */
  evictions: Map<string, LocalEviction>;
  cursors: Map<string, number>;
  /** relay ops committed locally but not yet acked — the durable-delivery queue */
  outbox: Map<string, LocalOutboxEntry>;
};
type LocalEviction = {
  id: string;
  sharedCircleId: string;
  contributorId: string;
  targetContributionId: string;
  updatedAt: number;
  revoked: 0 | 1;
};
type LocalOutboxEntry = {
  id: string;
  sharedCircleId: string;
  kind: 'contribution' | 'eviction';
  subjectId: string;
  updatedAt: number;
  createdAt: number;
};
type LocalMember = {
  sharedCircleId: string;
  participantId: string;
  displayName: string;
  publicKey: string;
  role: 'owner' | 'member';
  status: 'invited' | 'active' | 'revoked';
  joinedAt: number;
};
type LocalContribution = {
  id: string;
  sharedCircleId: string;
  contributorId: string;
  name: string;
  phone: string | null;
  email: string | null;
  note: string | null;
  photoThumb: string | null;
  updatedAt: number;
  deleted: 0 | 1;
  contributorLocalPersonId: string | null;
  /** when the AUTHOR last deliberately (re-)added this contact — out-ranks an older eviction */
  reAddedAt: number | null;
};

function emptyDevice(): DeviceStore {
  return {
    settings: new Map(),
    circles: new Map(),
    members: new Map(),
    contributions: new Map(),
    evictions: new Map(),
    cursors: new Map(),
    outbox: new Map(),
  };
}

// `mock`-prefixed so babel's `jest.mock` hoisting lets the factories below reach
// it, and the ACTIVE device is a field rather than a `let` so reassigning it
// never breaks that reference.
const mockWorld = {
  A: emptyDevice(),
  B: emptyDevice(),
  active: emptyDevice(),
};

jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(async (key: string) => mockWorld.active.settings.get(key)),
  setSetting: jest.fn(async (key: string, value: string) => {
    mockWorld.active.settings.set(key, value);
  }),
}));

jest.mock('@/data/store', () => ({ bumpVersion: jest.fn() }));

jest.mock('@/data/shared-circles', () => ({
  sharedContributionRowId: (circleId: string, wireId: string) => `${circleId}:${wireId}`,
  getSharedCircle: jest.fn(async (id: string) => mockWorld.active.circles.get(id) ?? null),
  getOpCursor: jest.fn(async (id: string) => mockWorld.active.cursors.get(id) ?? 0),
  setOpCursor: jest.fn(async (id: string, seq: number) => {
    mockWorld.active.cursors.set(id, seq);
  }),
  listSharedCircleMembers: jest.fn(async (id: string) =>
    [...mockWorld.active.members.values()].filter((m) => m.sharedCircleId === id),
  ),
  upsertSharedCircleMember: jest.fn(async (row: LocalMember) => {
    mockWorld.active.members.set(`${row.sharedCircleId}:${row.participantId}`, {
      ...row,
      displayName: row.displayName ?? '',
      status: row.status ?? 'active',
    });
  }),
  getSharedCircleContribution: jest.fn(
    async (circleId: string, wireId: string) =>
      mockWorld.active.contributions.get(`${circleId}:${wireId}`) ?? null,
  ),
  upsertSharedCircleContribution: jest.fn(async (row: LocalContribution) => {
    mockWorld.active.contributions.set(row.id, row);
  }),
  getSharedCircleContributionByRowId: jest.fn(
    async (rowId: string) => mockWorld.active.contributions.get(rowId) ?? null,
  ),
  localContribIdOf: (rowId: string) => rowId.split(':').slice(2).join(':'),
  // Evictions live in their OWN table. Nothing here ever writes a contribution
  // row, which is what makes "B removed A's contact" and "A's row is untouched"
  // both assertable in the same test.
  upsertSharedCircleEviction: jest.fn(async (row: LocalEviction) => {
    mockWorld.active.evictions.set(row.id, row);
  }),
  listSharedCircleEvictions: jest.fn(async (circleId: string) =>
    [...mockWorld.active.evictions.values()].filter((row) => row.sharedCircleId === circleId),
  ),
  getSharedCircleEviction: jest.fn(
    async (circleId: string, wireId: string) =>
      mockWorld.active.evictions.get(`${circleId}:${wireId}`) ?? null,
  ),
  getSharedCircleEvictionByRowId: jest.fn(
    async (rowId: string) => mockWorld.active.evictions.get(rowId) ?? null,
  ),
  // The per-device relay outbox — real behaviour, so the durable-delivery retry
  // is exercised against the fake relay rather than stubbed out.
  enqueueSharedCircleOp: jest.fn(
    async (input: { sharedCircleId: string; kind: string; subjectId: string; updatedAt: number }) => {
      const id = `${input.kind}:${input.subjectId}`;
      const existing = mockWorld.active.outbox.get(id);
      mockWorld.active.outbox.set(id, {
        id,
        sharedCircleId: input.sharedCircleId,
        kind: input.kind as 'contribution' | 'eviction',
        subjectId: input.subjectId,
        updatedAt: input.updatedAt,
        createdAt: existing?.createdAt ?? input.updatedAt,
      });
    },
  ),
  listSharedCircleOutbox: jest.fn(async (circleId: string) =>
    [...mockWorld.active.outbox.values()]
      .filter((row) => row.sharedCircleId === circleId)
      .sort((a, b) => a.createdAt - b.createdAt),
  ),
  clearSharedCircleOutboxEntry: jest.fn(async (id: string, updatedAt: number) => {
    if (mockWorld.active.outbox.get(id)?.updatedAt === updatedAt) mockWorld.active.outbox.delete(id);
  }),
  dropSharedCircleOutboxEntry: jest.fn(async (id: string) => {
    mockWorld.active.outbox.delete(id);
  }),
  // Imported by `contributions.ts` at module load (only the orphan prune uses
  // them); present so the module resolves.
  listSharedCircleRegistryIds: jest.fn(async () => [...mockWorld.active.circles.keys()]),
  listLiveSharedCircleMappingTargets: jest.fn(async () => []),
  listLiveSharedContributions: jest.fn(async () => []),
}));

/* eslint-disable import/first */
import {
  FULL_CONSENT,
  buildConsentedContribution,
  saveSharedContribution,
  withdrawSharedContribution,
} from './contributions';
import { getOrCreateParticipantIdentity, toBase64 } from './crypto';
import {
  evictSharedContribution,
  isContributionEvicted,
  restoreEvictedContribution,
} from './evictions';
import { flushPendingOps } from './outbox';
import { pullAndApply, resetSharedCirclePullThrottleForTests } from './sync';

// --- The fake relay --------------------------------------------------------

/** Server-side circle state: the member table and the append-only op log. */
type RelayState = {
  members: Map<string, { participantId: string; publicKey: string; displayName: string; role: string }>;
  ops: { seq: number; contributorId: string; ciphertext: string; sig: string }[];
  /** Force `GET /members` to fail, standing in for an unreachable/blocked relay. */
  membersReachable: boolean;
  /** Force `POST /ops` to fail, standing in for writing while offline. */
  opsWritable: boolean;
  /** Mirrors the worker's `OPS_PAGE_LIMIT`, lowered so a test can span pages. */
  opsPageLimit: number;
};
let relay: RelayState;

const CIRCLE_ID = 'circle-book-club';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/**
 * `fetch` standing in for the Worker. Implements only the three routes this
 * scenario touches, with the same shapes BACKEND.md documents — including
 * serving ops STRICTLY above `since`, capping a page, and reporting `latest` as
 * the log's true high-water mark (the combination that used to let the client
 * skip a page's tail).
 */
async function fakeRelayFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const method = (init?.method ?? 'GET').toUpperCase();

  if (url.pathname === `/api/circle/${CIRCLE_ID}/members` && method === 'GET') {
    if (!relay.membersReachable) return jsonResponse({ error: 'unauthorized' }, 401);
    return jsonResponse({
      members: [...relay.members.values()].map((m) => ({ ...m, status: 'active', joinedAt: 1 })),
    });
  }

  if (url.pathname === `/api/circle/${CIRCLE_ID}/ops` && method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? 0);
    const ops = relay.ops.filter((o) => o.seq > since).slice(0, relay.opsPageLimit);
    const latest = relay.ops.reduce((max, o) => Math.max(max, o.seq), 0);
    return jsonResponse({ ops, latest });
  }

  if (url.pathname === `/api/circle/${CIRCLE_ID}/ops` && method === 'POST') {
    if (!relay.opsWritable) return jsonResponse({ error: 'unavailable' }, 503);
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      contributorId: string;
      ciphertext: string;
      sig: string;
    };
    const seq = relay.ops.reduce((max, o) => Math.max(max, o.seq), 0) + 1;
    relay.ops.push({ seq, ...body });
    return jsonResponse({ ok: true, seq }, 201);
  }

  return jsonResponse({ error: 'not_found' }, 404);
}

// --- Scenario helpers ------------------------------------------------------

/** Run `fn` as though it were executing on that participant's device. */
async function on<T>(device: 'A' | 'B', fn: () => Promise<T>): Promise<T> {
  const previous = mockWorld.active;
  mockWorld.active = mockWorld[device];
  try {
    return await fn();
  } finally {
    mockWorld.active = previous;
  }
}

/** That device's participant id (minting its identity on first ask, as the app does). */
async function participantIdOf(device: 'A' | 'B'): Promise<string> {
  return on(device, async () => {
    const identity = await getOrCreateParticipantIdentity();
    return identity!.participantId;
  });
}

/**
 * The names a device would render as pooled cards. Applies the SAME two-part
 * visibility rule the board's roster does: not withdrawn by its author, and not
 * hidden by a live eviction.
 */
function pooledNames(device: 'A' | 'B'): string[] {
  const evictions = [...mockWorld[device].evictions.values()].filter(
    (e) => e.sharedCircleId === CIRCLE_ID,
  );
  return [...mockWorld[device].contributions.values()]
    .filter((c) => c.sharedCircleId === CIRCLE_ID && c.deleted === 0)
    .filter((c) => !isContributionEvicted({ wireId: wireIdOf(c), reAddedAt: c.reAddedAt }, evictions))
    .map((c) => c.name)
    .sort();
}

/** PURE: the WIRE id `<contributorId>:<localContribId>` an eviction targets. */
function wireIdOf(row: LocalContribution): string {
  return `${row.contributorId}:${row.id.split(':').slice(2).join(':')}`;
}

/** Remove a PEER's contribution from the pool through the real eviction path. */
async function evict(device: 'A' | 'B', targetWireId: string, at: number): Promise<void> {
  await on(device, () => evictSharedContribution(CIRCLE_ID, targetWireId, at));
}

/** Take back this device's own eviction. */
async function unevict(device: 'A' | 'B', targetWireId: string, at: number): Promise<void> {
  await on(device, () => restoreEvictedContribution(CIRCLE_ID, targetWireId, at));
}

/**
 * Contribute a contact through the REAL local-write + publish path, as a
 * DELIBERATE add — what a drag onto the shared column or the profile toggle
 * does. That intent is what stamps `reAddedAt`, so re-running this on an evicted
 * contact is the resurrection path.
 */
async function contribute(device: 'A' | 'B', name: string, at: number): Promise<void> {
  await on(device, async () => {
    const change = buildConsentedContribution(
      { localContribId: `local-${name.toLowerCase()}`, name, phone: null, email: null, note: null },
      FULL_CONSENT,
      at,
    );
    await saveSharedContribution(CIRCLE_ID, change!, { deliberateAdd: true });
  });
}

/** Withdraw a contact through the REAL local-write + publish path. */
async function withdraw(device: 'A' | 'B', name: string, at: number): Promise<void> {
  await on(device, () => withdrawSharedContribution(CIRCLE_ID, `local-${name.toLowerCase()}`, at));
}

/** A pull always re-arms the per-circle throttle first: both devices share one circle id. */
async function pull(device: 'A' | 'B'): Promise<number> {
  resetSharedCirclePullThrottleForTests();
  return on(device, () => pullAndApply(CIRCLE_ID));
}

/** One scheduler tick's worth of PUSH for a device — what retries an unsent op. */
async function flush(device: 'A' | 'B'): Promise<number> {
  return on(device, () => flushPendingOps(CIRCLE_ID));
}

/**
 * Bring the world to the state the scenario starts from: Ada owns the circle on
 * device A, has contributed one contact, and Grace has just joined from device B
 * — writing the roster locally exactly the way `joinSharedCircle` does (the
 * joiner learns everyone; nobody tells the owner about the joiner).
 */
async function seedOwnedAndJoined(): Promise<{ adaId: string; graceId: string }> {
  const circleKey = toBase64(new Uint8Array(32).fill(7));
  const adaId = await participantIdOf('A');
  const graceId = await participantIdOf('B');
  const adaKey = toBase64((await on('A', getOrCreateParticipantIdentity))!.publicKey);
  const graceKey = toBase64((await on('B', getOrCreateParticipantIdentity))!.publicKey);

  const circle = { id: CIRCLE_ID, name: 'Book club', circleKey, myRole: 'owner' };
  mockWorld.A.circles.set(CIRCLE_ID, circle);
  mockWorld.A.members.set(`${CIRCLE_ID}:${adaId}`, {
    sharedCircleId: CIRCLE_ID,
    participantId: adaId,
    displayName: 'Ada',
    publicKey: adaKey,
    role: 'owner',
    status: 'active',
    joinedAt: 1,
  });
  relay.members.set(adaId, { participantId: adaId, publicKey: adaKey, displayName: 'Ada', role: 'owner' });

  // Ada contributes before anyone joins — this is the op a later joiner must
  // still be able to decrypt, and it is why the circle key is not rotated.
  await contribute('A', 'Charles', 100);

  // Grace accepts the invite. `joinSharedCircle` writes the circle + the roster
  // the relay handed back (Ada AND herself) and starts at cursor 0.
  relay.members.set(graceId, {
    participantId: graceId,
    publicKey: graceKey,
    displayName: 'Grace',
    role: 'member',
  });
  mockWorld.B.circles.set(CIRCLE_ID, { ...circle, myRole: 'member' });
  for (const [pid, key, role] of [
    [adaId, adaKey, 'owner'],
    [graceId, graceKey, 'member'],
  ] as const) {
    mockWorld.B.members.set(`${CIRCLE_ID}:${pid}`, {
      sharedCircleId: CIRCLE_ID,
      participantId: pid,
      displayName: pid === adaId ? 'Ada' : 'Grace',
      publicKey: key,
      role,
      status: 'active',
      joinedAt: 1,
    });
  }

  return { adaId, graceId };
}

beforeEach(() => {
  mockWorld.A = emptyDevice();
  mockWorld.B = emptyDevice();
  mockWorld.active = mockWorld.A;
  relay = {
    members: new Map(),
    ops: [],
    membersReachable: true,
    opsWritable: true,
    opsPageLimit: 500,
  };
  resetSharedCirclePullThrottleForTests();
  (globalThis as { fetch: unknown }).fetch = jest.fn(fakeRelayFetch);
});

describe('two participants converge in BOTH directions', () => {
  it('should let each member see the other’s contributions, including ones added after the join', async () => {
    await seedOwnedAndJoined();

    // Direction 1 — the joiner sees history published BEFORE she joined. This
    // half always worked: she holds the same circle key (invite-wrapped, never
    // rotated) and her join response told her Ada's public key.
    await pull('B');
    expect(pooledNames('B')).toEqual(['Charles']);

    // Grace adds someone of her own, well after the circle was created.
    await contribute('B', 'Ida', 200);

    // Direction 2 — THE REGRESSION. Ada was never told Grace exists, so before
    // the roster refresh every op Grace signed was dropped as `unknown-member`
    // and the cursor moved past it. Ada must now see Grace's contact.
    await pull('A');
    expect(pooledNames('A')).toEqual(['Charles', 'Ida']);

    // …and it keeps growing. A second round still converges. (Ada's own write
    // lands in her store immediately — contributions are written locally before
    // the op is published — so the interesting assertion is Grace receiving it.)
    await contribute('A', 'Blaise', 300);
    await pull('B');
    expect(pooledNames('B')).toEqual(['Blaise', 'Charles', 'Ida']);
    await pull('A');
    expect(pooledNames('A')).toEqual(['Blaise', 'Charles', 'Ida']);
  });

  it('REGRESSION: without the roster refresh the joiner’s contribution never reaches the owner', async () => {
    // The same scenario with `GET /members` failing is exactly the pre-fix code
    // path: Ada verifies against a roster frozen at create time. This is the
    // assertion that would have caught the shipped bug.
    await seedOwnedAndJoined();
    await pull('B');
    await contribute('B', 'Ida', 200);

    relay.membersReachable = false;
    await pull('A');

    expect(pooledNames('A')).toEqual(['Charles']);
    expect(pooledNames('A')).not.toContain('Ida');
  });

  it('should HOLD the cursor while the roster is unreachable, then land the op once it is back', async () => {
    // The other half of the fix: an op we cannot resolve YET must not be passed
    // over. If the cursor had advanced during the outage, restoring `/members`
    // would not help — Grace's op would already be behind the cursor forever.
    await seedOwnedAndJoined();
    await pull('B');
    await contribute('B', 'Ida', 200);

    const cursorBefore = mockWorld.A.cursors.get(CIRCLE_ID) ?? 0;
    relay.membersReachable = false;
    await pull('A');
    // Ada's own op (seq 1) is still verifiable, so the cursor may reach it — but
    // never Grace's (seq 2), which is the one being deferred.
    expect(mockWorld.A.cursors.get(CIRCLE_ID) ?? 0).toBeLessThan(2);
    expect(mockWorld.A.cursors.get(CIRCLE_ID) ?? 0).toBeGreaterThanOrEqual(cursorBefore);

    relay.membersReachable = true;
    await pull('A');

    expect(pooledNames('A')).toEqual(['Charles', 'Ida']);
    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(2);
  });

  it('should RECOVER contributions a pre-fix build already skipped and advanced past', async () => {
    // The user's live circle. Their owner device ran for weeks with the bug: it
    // pulled Grace's ops, rejected them, and moved the cursor to the end of the
    // log. Fixing the code forward does nothing for that device unless the
    // history is re-read — so discovering a member for the first time rewinds.
    const { graceId } = await seedOwnedAndJoined();
    await contribute('B', 'Ida', 200);

    // Reproduce the damaged state: Ada holds Charles only, knows nothing of
    // Grace, and her cursor is already past Grace's op.
    mockWorld.A.cursors.set(CIRCLE_ID, 2);
    expect(pooledNames('A')).toEqual(['Charles']);
    expect(mockWorld.A.members.has(`${CIRCLE_ID}:${graceId}`)).toBe(false);

    await pull('A');

    // The refresh met Grace for the first time, rewound to 0, and replayed.
    expect(mockWorld.A.members.has(`${CIRCLE_ID}:${graceId}`)).toBe(true);
    expect(pooledNames('A')).toEqual(['Charles', 'Ida']);
  });

  it('should rewind only ONCE per newly-met member, not on every pull', async () => {
    // A rewind on every pull would re-read the whole log forever. Once the
    // member is on the roster the next pass must find nobody new and resume.
    await seedOwnedAndJoined();
    await contribute('B', 'Ida', 200);
    mockWorld.A.cursors.set(CIRCLE_ID, 2);

    await pull('A');
    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(2);

    // A third op arrives; the next pull must fetch only THAT one.
    await contribute('B', 'Emmy', 300);
    const fetchMock = globalThis.fetch as jest.Mock;
    fetchMock.mockClear();
    await pull('A');

    const opsReads = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes('/ops?since='));
    expect(opsReads).toHaveLength(1);
    expect(opsReads[0]).toContain('since=2');
    expect(pooledNames('A')).toEqual(['Charles', 'Emmy', 'Ida']);
  });

  it('should page a rewound replay without skipping its tail', async () => {
    // A rewind on a long history spans several `GET /ops` pages. The cursor must
    // stop at the last op actually received, not at the log's high-water mark,
    // or the recovery would itself lose everything past the first page.
    await seedOwnedAndJoined();
    await contribute('B', 'Ida', 200);
    await contribute('B', 'Emmy', 300);
    await contribute('B', 'Rosalind', 400);
    mockWorld.A.cursors.set(CIRCLE_ID, 4);
    relay.opsPageLimit = 2;

    await pull('A'); // rewind to 0 → seqs 1–2
    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(2);
    await pull('A'); // → seqs 3–4
    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(4);
    await pull('A'); // → the tail

    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(4);
    expect(pooledNames('A')).toEqual(['Charles', 'Emmy', 'Ida', 'Rosalind']);
  });
});

describe('an ejected member stays ejected', () => {
  it('should not resurrect a revoked member’s contacts via the roster refresh or a rewind', async () => {
    // Revoke does two things server-side (BACKEND.md §2j): drops the member from
    // `/members` and DELETES their ops. Neither the refresh nor a rewind may
    // undo that — a rewind replays the log, and the log no longer holds them.
    const { graceId } = await seedOwnedAndJoined();
    await contribute('B', 'Ida', 200);
    await pull('A');
    expect(pooledNames('A')).toEqual(['Charles', 'Ida']);

    // Ada ejects Grace. The relay drops her; the revoking client clears her rows.
    relay.members.delete(graceId);
    relay.ops = relay.ops.filter((o) => o.contributorId !== graceId);
    for (const [id, row] of mockWorld.A.contributions) {
      if (row.contributorId === graceId) mockWorld.A.contributions.delete(id);
    }
    mockWorld.A.members.delete(`${CIRCLE_ID}:${graceId}`);

    // Force the most dangerous case: a full replay from the start of the log.
    mockWorld.A.cursors.set(CIRCLE_ID, 0);
    await pull('A');

    expect(pooledNames('A')).toEqual(['Charles']);
    expect(mockWorld.A.members.has(`${CIRCLE_ID}:${graceId}`)).toBe(false);
  });

  it('should skip — and move past — an op whose contributor an authoritative roster does not list', async () => {
    // Belt and braces for the same case: if a revoked member's op somehow
    // survived server-side, the refreshed roster is the relay's final word that
    // they are not a member, so the op is permanently unresolvable. It must be
    // dropped AND passed over, or one orphaned op would wedge the circle.
    const { graceId } = await seedOwnedAndJoined();
    await contribute('B', 'Ida', 200);

    relay.members.delete(graceId); // ejected, but her op is left in the log
    mockWorld.A.cursors.set(CIRCLE_ID, 0);
    await pull('A');

    expect(pooledNames('A')).toEqual(['Charles']);
    expect(mockWorld.A.cursors.get(CIRCLE_ID)).toBe(2);
  });
});

describe('a change made while offline still reaches the other member', () => {
  it('should publish nothing while the relay is unwritable, then deliver it on a later tick', async () => {
    // THE BUG: the publish was best-effort and unrecorded, so a withdraw made
    // offline was applied locally and never reached a single peer, indefinitely
    // — while the confirmation copy promised it had reached everyone.
    await seedOwnedAndJoined();
    await pull('B');
    relay.opsWritable = false;
    const opsBefore = relay.ops.length;

    await withdraw('A', 'Charles', 300);

    const appendedWhileOffline = relay.ops.length - opsBefore;
    expect(appendedWhileOffline).toBe(0);

    relay.opsWritable = true;
    await flush('A');
    await pull('B');

    expect(pooledNames('B')).toEqual([]);
  });

  it('should coalesce several offline edits into ONE op carrying the final state', async () => {
    await seedOwnedAndJoined();
    relay.opsWritable = false;

    await contribute('A', 'Ida', 300);
    await on('A', async () => {
      const edited = buildConsentedContribution(
        { localContribId: 'local-ida', name: 'Ida Lovelace', phone: '555', email: null, note: null },
        FULL_CONSENT,
        400,
      );
      await saveSharedContribution(CIRCLE_ID, edited!);
      const again = buildConsentedContribution(
        { localContribId: 'local-ida', name: 'Ida B. Lovelace', phone: '555', email: null, note: null },
        FULL_CONSENT,
        500,
      );
      await saveSharedContribution(CIRCLE_ID, again!);
    });

    relay.opsWritable = true;
    const opsBefore = relay.ops.length;
    await flush('A');
    await pull('B');

    const appended = relay.ops.length - opsBefore;
    expect(appended).toBe(1);
    expect(pooledNames('B')).toEqual(['Charles', 'Ida B. Lovelace']);
  });

  it('should clear the pending state on a successful publish so nothing republishes forever', async () => {
    await seedOwnedAndJoined();

    await contribute('A', 'Ida', 300);
    const opsAfterFirstSend = relay.ops.length;
    await flush('A');
    await flush('A');

    expect(relay.ops.length).toBe(opsAfterFirstSend);
  });

  it('should never let a delayed withdraw remove a contact its author has since re-added', async () => {
    // The retry is indefinite, so a withdraw can land an hour late. LWW orders by
    // `updatedAt`, and the flush re-reads the CURRENT row — so the send that
    // finally lands carries the re-add, not the stale tombstone.
    await seedOwnedAndJoined();
    relay.opsWritable = false;
    await withdraw('A', 'Charles', 300);

    await on('A', async () => {
      const readd = buildConsentedContribution(
        { localContribId: 'local-charles', name: 'Charles', phone: null, email: null, note: null },
        FULL_CONSENT,
        400,
      );
      await saveSharedContribution(CIRCLE_ID, readd!);
    });

    relay.opsWritable = true;
    await flush('A');
    await pull('B');

    expect(pooledNames('B')).toEqual(['Charles']);
  });
});

describe('any member can remove a contact another member contributed', () => {
  it("should take Ada's contact out of the pool for BOTH members when Grace removes it", async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');

    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    const visibleToAda = pooledNames('A');
    expect(visibleToAda).toEqual([]);
  });

  it('should take it out of the pool for the member who removed it too', async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');

    await evict('B', `${adaId}:local-charles`, 300);

    const visibleToGrace = pooledNames('B');
    expect(visibleToGrace).toEqual([]);
  });

  it('should reach a THIRD member who only learns about the removal from the op log', async () => {
    // Carol joins after the fact and replays the whole log from seq 0 — the
    // eviction has to converge for someone who never saw the contact live.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);

    mockWorld.A.cursors.set(CIRCLE_ID, 0);
    mockWorld.A.contributions.clear();
    mockWorld.A.evictions.clear();
    await pull('A');

    const visibleAfterReplay = pooledNames('A');
    expect(visibleAfterReplay).toEqual([]);
  });

  it("should NEVER write the contributor's own contribution row", async () => {
    // The whole point of an eviction being the evictor's own row: A's data is
    // byte-for-byte what it was, and only the pooled VIEW subtracts it.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    const rowBefore = { ...mockWorld.A.contributions.get(`${CIRCLE_ID}:${adaId}:local-charles`)! };

    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    const rowAfter = mockWorld.A.contributions.get(`${CIRCLE_ID}:${adaId}:local-charles`);
    expect(rowAfter).toEqual(rowBefore);
  });

  it('should still be a LIVE (never tombstoned) row underneath the removal', async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');

    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    const deletedFlag = mockWorld.A.contributions.get(`${CIRCLE_ID}:${adaId}:local-charles`)?.deleted;
    expect(deletedFlag).toBe(0);
  });

  it('should write the eviction in the EVICTOR\u2019s own id namespace, so the ownership guard admits it', async () => {
    const { adaId, graceId } = await seedOwnedAndJoined();
    await pull('B');

    await evict('B', `${adaId}:local-charles`, 300);

    const evictionRow = [...mockWorld.B.evictions.values()][0];
    expect(evictionRow.id.startsWith(`${CIRCLE_ID}:${graceId}:`)).toBe(true);
  });

  it('should restore the contact everywhere when the evictor takes their removal back', async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    await unevict('B', `${adaId}:local-charles`, 400);
    await pull('A');

    const visibleAgain = pooledNames('A');
    expect(visibleAgain).toEqual(['Charles']);
  });

  it('should let the contributor bring the contact back by deliberately RE-ADDING it', async () => {
    // Contribution ids are deterministic, so without the resurrection rule one
    // eviction would bar Ada from ever sharing Charles again — a griefing vector
    // now that any member can evict.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    await contribute('A', 'Charles', 400);
    await pull('B');

    const visibleToGrace = pooledNames('B');
    expect(visibleToGrace).toEqual(['Charles']);
  });

  it('should NOT bring it back on a plain edit, which is not a deliberate re-add', async () => {
    // An edit and a re-add produce the identical row diff, so intent has to come
    // from the caller. A write that merely propagates changed FIELDS leaves the
    // re-add stamp alone, and the eviction keeps out-ranking it.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    await on('A', async () => {
      const edited = buildConsentedContribution(
        { localContribId: 'local-charles', name: 'Charles Babbage', phone: '5551234', email: null, note: null },
        FULL_CONSENT,
        400,
      );
      await saveSharedContribution(CIRCLE_ID, edited!);
    });
    await pull('B');

    const stillRemoved = pooledNames('B');
    expect(stillRemoved).toEqual([]);
  });

  it('should carry the author\u2019s re-add stamp to peers, so they agree on what is visible', async () => {
    // The stamp is what every device compares the eviction against, so it has to
    // travel in the op — a peer computing visibility from a null stamp would keep
    // the contact hidden forever while its author sees it back in the pool.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    await contribute('A', 'Charles', 400);
    await pull('B');

    const stampOnGracesDevice = mockWorld.B.contributions.get(
      `${CIRCLE_ID}:${adaId}:local-charles`,
    )?.reAddedAt;
    expect(stampOnGracesDevice).toBe(400);
  });

  it('should be idempotent under a full replay of the op log', async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    mockWorld.A.cursors.set(CIRCLE_ID, 0);
    const appliedOnReplay = await pull('A');

    // Every replayed op loses its own strict-`>` LWW comparison, eviction
    // included, so a re-pull writes nothing at all.
    expect(appliedOnReplay).toBe(0);
  });

  it('should converge to the same state regardless of the order the ops arrive in', async () => {
    // Ada re-adds at 400 AFTER Grace's eviction at 300, but Ada's op reaches
    // Grace's device first. Ordering is by `updatedAt`, not by arrival, so the
    // later re-add wins either way.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');
    await contribute('A', 'Charles', 400);

    mockWorld.B.cursors.set(CIRCLE_ID, 0);
    mockWorld.B.contributions.clear();
    mockWorld.B.evictions.clear();
    await pull('B');

    const converged = pooledNames('B');
    expect(converged).toEqual(['Charles']);
  });

  it('should deliver an eviction made OFFLINE on a later tick, inheriting the durable retry', async () => {
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');
    relay.opsWritable = false;

    await evict('B', `${adaId}:local-charles`, 300);
    await pull('A');

    const stillVisibleToAda = pooledNames('A');
    expect(stillVisibleToAda).toEqual(['Charles']);

    relay.opsWritable = true;
    await flush('B');
    await pull('A');

    const removedAfterRetry = pooledNames('A');
    expect(removedAfterRetry).toEqual([]);
  });

  it('should reuse ONE eviction row across an evict \u2192 un-evict \u2192 evict cycle', async () => {
    // A fresh row per removal would leave the earlier LIVE rows hiding the
    // contact forever, so un-evicting would silently stop working.
    const { adaId } = await seedOwnedAndJoined();
    await pull('B');

    await evict('B', `${adaId}:local-charles`, 300);
    await unevict('B', `${adaId}:local-charles`, 400);
    await evict('B', `${adaId}:local-charles`, 500);

    const rowCount = mockWorld.B.evictions.size;
    expect(rowCount).toBe(1);
  });
});
