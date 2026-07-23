import {
  parseSnapshotPayload,
  staleIds,
  SYNC_SNAPSHOT_VERSION,
  toSnapshotPayload,
} from './sync-devices';

// sync-devices imports the SQLite-backed db at load time (no native binding under Jest). The pure
// helpers under test never touch it, so stub it to the web/no-db shape (see repository.test.ts).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const emptySnapshot = { people: [], suppressed: [], touchpoints: [], circles: [], settings: [] };

describe('toSnapshotPayload / parseSnapshotPayload', () => {
  it('should round-trip a snapshot through the versioned JSON envelope', () => {
    const snapshot = {
      ...emptySnapshot,
      settings: [{ key: 'theme', value: 'dark' }],
    };

    const payload = toSnapshotPayload(snapshot);
    const parsed = parseSnapshotPayload(JSON.stringify(payload));

    expect(payload.v).toBe(SYNC_SNAPSHOT_VERSION);
    expect(parsed.settings).toEqual([{ key: 'theme', value: 'dark' }]);
  });

  it('should tolerate a payload missing whole tables by defaulting to empty arrays', () => {
    const parsed = parseSnapshotPayload(JSON.stringify({ v: 1, settings: [{ key: 'k', value: 'v' }] }));

    expect(parsed.people).toEqual([]);
    expect(parsed.touchpoints).toEqual([]);
    expect(parsed.settings).toHaveLength(1);
  });

  it('should throw on a body that is not JSON at all', () => {
    const parse = () => parseSnapshotPayload('not json');

    expect(parse).toThrow();
  });
});

describe('staleIds', () => {
  it('should return local ids absent from the merged union (absorbed duplicates)', () => {
    const stale = staleIds(['a', 'b', 'c'], ['a', 'c']);

    expect(stale).toEqual(['b']);
  });

  it('should return nothing when every local id survived the union', () => {
    const stale = staleIds(['a', 'b'], ['a', 'b', 'x']);

    expect(stale).toEqual([]);
  });
});
