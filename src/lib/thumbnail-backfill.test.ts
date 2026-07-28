import { runThumbnailBackfill } from './thumbnail-backfill';

// Stand in for the two things the backfill touches: the candidate query/writer
// pair (backed here by an in-memory table that behaves like the real one) and
// the encoder. Together they let the chunking, resume and idempotency contracts
// be exercised without SQLite or a native image pipeline.
const mockListCandidates = jest.fn();
const mockSetThumbnail = jest.fn();
const mockNotify = jest.fn();
jest.mock('@/data/repository', () => ({
  listThumbnailBackfillCandidates: (limit: number) => mockListCandidates(limit),
  setPersonThumbnail: (id: string, thumb: string | undefined) => mockSetThumbnail(id, thumb),
  notifyThumbnailsChanged: () => mockNotify(),
}));

const mockEncode = jest.fn();
const mockAvailable = jest.fn();
jest.mock('@/lib/avatar-thumbnail', () => ({
  encodeAvatarThumbnail: (uri: string) => mockEncode(uri),
  isThumbnailEncoderAvailable: () => mockAvailable(),
}));

jest.mock('@/lib/avatar-path', () => ({
  resolveStoredPhotoUri: (stored: string) =>
    stored.startsWith('missing') ? undefined : `file:///docs/${stored}`,
}));

/**
 * A stand-in `people` table wired to the mocked repository, matching the real
 * contract that matters: a row leaves the candidate query the moment its
 * thumbnail column is written. That is what makes the backfill resumable and
 * idempotent, so the tests exercise it rather than a hand-fed list of batches.
 */
function givenPeopleNeedingThumbnails(ids: string[]): Map<string, string | undefined> {
  const pending = new Map(ids.map((id) => [id, `contact-avatars/${id}.png`]));
  const written = new Map<string, string | undefined>();

  mockListCandidates.mockImplementation((limit: number) =>
    [...pending.entries()].slice(0, limit).map(([id, photoUri]) => ({ id, photoUri })),
  );
  mockSetThumbnail.mockImplementation((id: string, thumb: string | undefined) => {
    pending.delete(id);
    written.set(id, thumb);
  });
  return written;
}

describe('runThumbnailBackfill', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAvailable.mockReturnValue(true);
    mockEncode.mockImplementation((uri: string) => Promise.resolve(`data:image/jpeg;base64,${uri}`));
  });

  it('should do nothing at all when this build has no image encoder', async () => {
    mockAvailable.mockReturnValue(false);
    givenPeopleNeedingThumbnails(['a', 'b']);

    const result = await runThumbnailBackfill();

    // An older binary running a newer JS bundle lands here; it must not even
    // query, let alone mark rows as failed.
    expect(result).toEqual({ status: 'unavailable', generated: 0, failed: 0 });
    expect(mockListCandidates).not.toHaveBeenCalled();
    expect(mockSetThumbnail).not.toHaveBeenCalled();
  });

  it('should generate a thumbnail for every candidate', async () => {
    const written = givenPeopleNeedingThumbnails(['a', 'b', 'c']);

    const result = await runThumbnailBackfill({ chunkSize: 2 });

    expect(result).toEqual({ status: 'complete', generated: 3, failed: 0 });
    expect(written.get('a')).toBe('data:image/jpeg;base64,file:///docs/contact-avatars/a.png');
    expect([...written.keys()]).toEqual(['a', 'b', 'c']);
  });

  it('should work through a large book in bounded chunks rather than all at once', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `p${i}`);
    givenPeopleNeedingThumbnails(ids);

    const result = await runThumbnailBackfill({ chunkSize: 10 });

    const requestedLimits = mockListCandidates.mock.calls.map(([limit]) => limit);

    expect(result.generated).toBe(25);
    // Never asks for more than a chunk, so a 19k address book can't materialize
    // as one giant result set.
    expect(requestedLimits).toEqual([10, 10, 10]);
  });

  it('should re-render the list once per chunk, not once per photo', async () => {
    givenPeopleNeedingThumbnails(['a', 'b', 'c', 'd']);

    await runThumbnailBackfill({ chunkSize: 2 });

    expect(mockNotify).toHaveBeenCalledTimes(2);
  });

  it('should stop when its time budget runs out and report there is more to do', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
    givenPeopleNeedingThumbnails(ids);
    // Every encode "takes" 10ms of wall clock, so a 25ms budget can't finish.
    let clock = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    mockEncode.mockImplementation((uri: string) => {
      clock += 10;
      return Promise.resolve(`data:image/jpeg;base64,${uri}`);
    });

    const result = await runThumbnailBackfill({ chunkSize: 5, budgetMs: 25, concurrency: 1 });

    expect(result.status).toBe('partial');
    expect(result.generated).toBeLessThan(40);
  });

  it('should resume from where it stopped on the next pass', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const written = givenPeopleNeedingThumbnails(ids);
    let clock = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    mockEncode.mockImplementation((uri: string) => {
      clock += 10;
      return Promise.resolve(`data:image/jpeg;base64,${uri}`);
    });

    const first = await runThumbnailBackfill({ chunkSize: 4, budgetMs: 25, concurrency: 1 });
    const second = await runThumbnailBackfill({ chunkSize: 4, budgetMs: 10_000, concurrency: 1 });

    // Progress lives in the data, so the second pass picks up exactly the rows
    // the first one didn't reach — nothing is redone and nothing is skipped.
    expect(first.status).toBe('partial');
    expect(second.status).toBe('complete');
    expect(first.generated + second.generated).toBe(12);
    expect(written.size).toBe(12);
  });

  it('should be idempotent — a second run over finished rows does no work', async () => {
    givenPeopleNeedingThumbnails(['a', 'b']);

    const first = await runThumbnailBackfill({ chunkSize: 5 });
    mockEncode.mockClear();
    const second = await runThumbnailBackfill({ chunkSize: 5 });

    expect(first.generated).toBe(2);
    expect(second).toEqual({ status: 'complete', generated: 0, failed: 0 });
    expect(mockEncode).not.toHaveBeenCalled();
  });

  it('should mark an unencodable photo so it is never retried', async () => {
    const written = givenPeopleNeedingThumbnails(['good', 'corrupt']);
    mockEncode.mockImplementation((uri: string) =>
      Promise.resolve(uri.includes('corrupt') ? undefined : `data:image/jpeg;base64,${uri}`),
    );

    const result = await runThumbnailBackfill({ chunkSize: 5 });

    // The empty marker is what drops the row out of the candidate query; NULL
    // would leave it to be re-attempted on every launch forever.
    expect(result).toEqual({ status: 'complete', generated: 1, failed: 1 });
    expect(mockSetThumbnail).toHaveBeenCalledWith('corrupt', undefined);
    expect(written.get('corrupt')).toBeUndefined();
  });

  it('should mark a row whose photo file no longer resolves', async () => {
    const pending = new Map([['gone', 'missing/photo.png']]);
    mockListCandidates.mockImplementation(() =>
      [...pending.entries()].map(([id, photoUri]) => ({ id, photoUri })),
    );
    mockSetThumbnail.mockImplementation((id: string) => pending.delete(id));

    const result = await runThumbnailBackfill({ chunkSize: 5 });

    expect(result).toEqual({ status: 'complete', generated: 0, failed: 1 });
    expect(mockEncode).not.toHaveBeenCalled();
  });

  it('should keep completed work when a pass blows up mid-flight', async () => {
    const written = givenPeopleNeedingThumbnails(['a', 'b', 'c', 'd']);
    let calls = 0;
    mockEncode.mockImplementation((uri: string) => {
      calls += 1;
      if (calls > 2) throw new Error('encoder died');
      return Promise.resolve(`data:image/jpeg;base64,${uri}`);
    });

    const result = await runThumbnailBackfill({ chunkSize: 2, concurrency: 1 });

    // Interrupt-safety: each row was its own committed write, so the pass ends
    // with the finished rows intact and the rest still queued for next time.
    expect(result.status).toBe('partial');
    expect(written.size).toBe(2);
  });

  it('should collapse an overlapping call into the run already in progress', async () => {
    givenPeopleNeedingThumbnails(['a', 'b', 'c']);
    let releaseFirstEncode: (() => void) | undefined;
    mockEncode.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirstEncode = () => resolve('data:image/jpeg;base64,x'))),
    );

    const firstRun = runThumbnailBackfill({ chunkSize: 1 });
    const overlapping = await runThumbnailBackfill({ chunkSize: 1 });
    releaseFirstEncode?.();
    await firstRun;

    expect(overlapping).toEqual({ status: 'partial', generated: 0, failed: 0 });
  });
});
