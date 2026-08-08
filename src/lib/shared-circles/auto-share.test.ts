/// <reference types="jest" />
import { getPerson, getSetting } from '@/data/repository';
import { getSharedCircleContribution, listSharedCircleEvictions } from '@/data/shared-circles';
import { resolveShareableAvatarThumb } from '@/lib/avatar-thumbnail';
import {
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';

import { applyDragShareActions, autoContributeToSharedCircle, decideDragShareActions } from './auto-share';

// `contributions.ts` (kept real via requireActual below) now imports `@/data/store`
// for the reactivity bump, which transitively opens the native SQLite db. Stub the
// store so the suite doesn't touch the (absent) native binding; the save/withdraw
// writes themselves are mocked, so the real bump is never reached here anyway.
jest.mock('@/data/store', () => ({
  bumpVersion: jest.fn(),
  bumpVersionSoon: jest.fn(),
  getVersion: () => 0,
  subscribe: () => () => {},
}));
jest.mock('@/data/repository', () => ({ getPerson: jest.fn(), getSetting: jest.fn() }));
jest.mock('@/data/shared-circles', () => ({
  getSharedCircleContribution: jest.fn(),
  // No evictions in these scenarios; the idempotency guard subtracts them, so it
  // just needs the accessor to resolve.
  listSharedCircleEvictions: jest.fn(async () => []),
}));
// The avatar resolver is exercised in avatar-thumbnail.test.ts (inline pass-through
// + file-ref→inline encode). Here it's mocked so these tests assert the WIRING:
// auto-share hands it the person's photo uris and puts whatever it returns onto
// the contribution's `photoThumb`.
jest.mock('@/lib/avatar-thumbnail', () => ({ resolveShareableAvatarThumb: jest.fn() }));
jest.mock('@/lib/shared-circles/contributions', () => ({
  ...jest.requireActual('@/lib/shared-circles/contributions'),
  saveSharedContribution: jest.fn(),
  withdrawSharedContribution: jest.fn(),
}));
jest.mock('@/lib/shared-circles/crypto', () => ({ getOrCreateParticipantIdentity: jest.fn() }));

const mockGetPerson = getPerson as jest.Mock;
const mockGetSetting = getSetting as jest.Mock;
const mockGetContribution = getSharedCircleContribution as jest.Mock;
const mockListEvictions = listSharedCircleEvictions as jest.Mock;
const mockSave = saveSharedContribution as jest.Mock;
const mockWithdraw = withdrawSharedContribution as jest.Mock;
const mockIdentity = getOrCreateParticipantIdentity as jest.Mock;
const mockResolveAvatar = resolveShareableAvatarThumb as jest.Mock;

/** A local→shared mapping matching the `shared_circle_for:<key>` settings. */
const lookup =
  (map: Record<string, string>) =>
  (key: string): string | undefined =>
    map[key];

describe('decideDragShareActions', () => {
  it('should contribute when dropping into a shared circle', () => {
    const actions = decideDragShareActions({
      fromKey: 'inner',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({ contribute: 'sc-1' });
  });

  it('should do nothing when dropping into a non-shared circle', () => {
    const actions = decideDragShareActions({
      fromKey: 'inner',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({}),
    });

    expect(actions).toEqual({});
  });

  it('should withdraw when dragging out of a shared circle into a non-shared one', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'outer',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({ withdraw: 'sc-1' });
  });

  it('should do nothing when both endpoints are the SAME shared pool', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'inner',
      sharedCircleIdForKey: lookup({ middle: 'sc-1', inner: 'sc-1' }),
    });

    expect(actions).toEqual({});
  });

  it('should both withdraw and contribute when moving between two shared pools', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'inner',
      sharedCircleIdForKey: lookup({ middle: 'sc-1', inner: 'sc-2' }),
    });

    expect(actions).toEqual({ withdraw: 'sc-1', contribute: 'sc-2' });
  });

  it('should do nothing for a no-op move to the same key', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({});
  });
});

describe('applyDragShareActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIdentity.mockResolvedValue({ participantId: 'p-me' });
    mockGetPerson.mockResolvedValue({
      id: 'x',
      name: 'Ada',
      phone: '555',
      email: 'a@b.c',
      contactNote: 'met at PyCon',
      // A `contact-avatars/…` file ref is how most avatars are actually stored —
      // the resolver turns it into an inline thumbnail (mocked below).
      photoUri: 'contact-avatars/ada.jpg',
      photoFullUri: 'contact-avatars/ada.jpg',
    });
    mockGetContribution.mockResolvedValue(null);
    mockListEvictions.mockResolvedValue([]);
    // Default: the file ref was encoded to a loadable inline thumbnail.
    mockResolveAvatar.mockResolvedValue('data:image/jpeg;base64,ENCODED');
    // saveSharedContribution reports whether it actually wrote (it bumps the store
    // version on a real write); applyDragShareActions surfaces that as `contributed`.
    mockSave.mockResolvedValue(true);
    mockWithdraw.mockResolvedValue(true);
    mockGetSetting.mockReset().mockResolvedValue(undefined);
  });

  it('should save a contribution with ALL fields (incl note) and report contributed', async () => {
    const res = await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0];
    expect(circleId).toBe('sc-1');
    // Whole-circle / all-info: name, phone, email AND the user-authored note
    // (`contactNote`, NOT the transient Today `note` pill) are all contributed.
    expect(change).toMatchObject({
      localContribId: 'x',
      name: 'Ada',
      phone: '555',
      email: 'a@b.c',
      note: 'met at PyCon',
      // The resolver's inline avatar rides along so the recipient sees a real face.
      photoThumb: 'data:image/jpeg;base64,ENCODED',
    });
    expect(res).toEqual({ contributed: true, alreadyLinked: false, withdrawn: false });
  });

  it('should feed the person BOTH photo uris to the avatar resolver (encode source)', async () => {
    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    // A real-world file-ref avatar must reach the resolver so it can rebase+encode
    // it — passing only the display uri would leave nothing to encode from.
    expect(mockResolveAvatar).toHaveBeenCalledWith('contact-avatars/ada.jpg', 'contact-avatars/ada.jpg');
  });

  it('should carry a null avatar (initials fallback) when nothing shareable resolves', async () => {
    mockResolveAvatar.mockResolvedValue(null);

    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    const [, change] = mockSave.mock.calls[0];
    expect(change.photoThumb).toBeNull();
  });

  it('should be idempotent — skip save and report alreadyLinked when a live contribution exists', async () => {
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 0, name: 'Ada' });

    const res = await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).not.toHaveBeenCalled();
    expect(res).toEqual({ contributed: false, alreadyLinked: true, withdrawn: false });
  });

  it('should re-contribute when the existing contribution was withdrawn (tombstoned)', async () => {
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 1, name: 'Ada' });

    const res = await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(res.contributed).toBe(true);
  });

  it('should RE-CONTRIBUTE a live contribution a peer has evicted, rather than calling it already linked', async () => {
    // Contribution ids are deterministic, so treating an evicted row as
    // "already in the pool" would let one member's removal permanently bar its
    // author from ever sharing that person again.
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 0, name: 'Ada', reAddedAt: null });
    mockListEvictions.mockResolvedValue([
      {
        id: 'sc-1:peer:ev1',
        sharedCircleId: 'sc-1',
        contributorId: 'peer',
        targetContributionId: 'p-me:x',
        updatedAt: 900,
        revoked: 0,
      },
    ]);

    const res = await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(res.contributed).toBe(true);
  });

  it('should mark that re-contribute as a DELIBERATE add, which is what clears the eviction', async () => {
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 0, name: 'Ada', reAddedAt: null });
    mockListEvictions.mockResolvedValue([
      {
        id: 'sc-1:peer:ev1',
        sharedCircleId: 'sc-1',
        contributorId: 'peer',
        targetContributionId: 'p-me:x',
        updatedAt: 900,
        revoked: 0,
      },
    ]);

    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    const [, , options] = mockSave.mock.calls[0];
    expect(options).toEqual({ deliberateAdd: true });
  });

  it('should withdraw the owner contribution on drag-out and report withdrawn', async () => {
    const res = await applyDragShareActions({ withdraw: 'sc-1' }, 'x', 2000);

    expect(mockWithdraw).toHaveBeenCalledWith('sc-1', 'x', 2000);
    expect(mockSave).not.toHaveBeenCalled();
    expect(res).toEqual({ contributed: false, alreadyLinked: false, withdrawn: true });
  });

  it('should be inert (no write, no throw, nothing reported) without a device identity / db', async () => {
    mockIdentity.mockResolvedValue(null);

    const res = await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).not.toHaveBeenCalled();
    expect(res).toEqual({ contributed: false, alreadyLinked: false, withdrawn: false });
  });
});

// Non-drag auto-join: creating/assigning a contact into a circle that is already
// shared contributes it to the pool (all fields), resolving the shared-circle id
// from the local→shared settings mapping.
describe('autoContributeToSharedCircle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIdentity.mockResolvedValue({ participantId: 'p-me' });
    mockGetPerson.mockResolvedValue({
      id: 'x',
      name: 'Ada',
      phone: '555',
      email: 'a@b.c',
      contactNote: 'met at PyCon',
    });
    mockGetContribution.mockResolvedValue(null);
    mockListEvictions.mockResolvedValue([]);
  });

  it('should contribute the contact (all fields) when the circle is shared', async () => {
    mockGetSetting.mockResolvedValue('sc-9');

    await autoContributeToSharedCircle('x', 'inner', 1000);

    expect(mockGetSetting).toHaveBeenCalledWith('shared_circle_for:inner');
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0];
    expect(circleId).toBe('sc-9');
    expect(change).toMatchObject({ name: 'Ada', phone: '555', email: 'a@b.c', note: 'met at PyCon' });
  });

  it('should do nothing when the circle is NOT shared (no mapping)', async () => {
    mockGetSetting.mockResolvedValue(undefined);

    await autoContributeToSharedCircle('x', 'network', 1000);

    expect(mockSave).not.toHaveBeenCalled();
  });

  it('should be idempotent — skip when a live contribution already exists', async () => {
    mockGetSetting.mockResolvedValue('sc-9');
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 0, name: 'Ada' });

    await autoContributeToSharedCircle('x', 'inner', 1000);

    expect(mockSave).not.toHaveBeenCalled();
  });
});
