/// <reference types="jest" />
import { importSpreadsheetPeople, recomputeAllScores } from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
import { parseCsvText } from '@/lib/import-file';

import { HandoffError, importCsvText, importMessagesFromMac } from './messages-handoff';

// messages-handoff imports the repository (which opens SQLite at load) and the
// scoring/circle seams. Mock them so these wiring tests run without a native db
// and let us assert the circle-assignment seam is triggered after an import.
// (jest.mock is hoisted above the imports at runtime.)
jest.mock('@/data/repository', () => ({
  importSpreadsheetPeople: jest.fn(),
  recomputeAllScores: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/lib/circle-resort', () => ({
  notifyImportComplete: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/lib/import-file', () => ({
  parseCsvText: jest.fn(),
}));

const mockedImport = importSpreadsheetPeople as jest.MockedFunction<typeof importSpreadsheetPeople>;
const mockedRecompute = recomputeAllScores as jest.MockedFunction<typeof recomputeAllScores>;
const mockedNotify = notifyImportComplete as jest.MockedFunction<typeof notifyImportComplete>;
const mockedParse = parseCsvText as jest.MockedFunction<typeof parseCsvText>;

const PARAMS = { host: '192.168.1.5', port: '8080', token: 'abc' };

function mockFetchOk(csv = 'name,phone\nAda Lovelace,+15551234567') {
  globalThis.fetch = jest.fn(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(csv),
    }),
  ) as unknown as typeof fetch;
}

describe('importMessagesFromMac — circle-assignment seam', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // A single parsed row is enough; importSpreadsheetPeople is mocked anyway.
    mockedParse.mockReturnValue([{ name: 'Ada Lovelace', phone: '+15551234567' }] as never);
  });

  it('should recompute scores then run the circle-assignment decision after a successful import', async () => {
    mockFetchOk();
    mockedImport.mockResolvedValue({ added: 5, updated: 0 });

    const result = await importMessagesFromMac(PARAMS);

    expect(result).toEqual({ added: 5, updated: 0 });
    expect(mockedRecompute).toHaveBeenCalledTimes(1);
    // The Messages import is a real source seam — without this the imported people
    // are stranded in the "Network" circle and Today shows nobody.
    expect(mockedNotify).toHaveBeenCalledTimes(1);
    expect(mockedNotify).toHaveBeenCalledWith('imessage', { added: 5, updated: 0 });
    // Scores must be recomputed BEFORE the quota sort so it ranks on real scores.
    expect(mockedRecompute.mock.invocationCallOrder[0]!).toBeLessThan(
      mockedNotify.mock.invocationCallOrder[0]!,
    );
  });

  it('should run the seam when only existing people were updated', async () => {
    mockFetchOk();
    mockedImport.mockResolvedValue({ added: 0, updated: 3 });

    await importMessagesFromMac(PARAMS);

    expect(mockedNotify).toHaveBeenCalledWith('imessage', { added: 0, updated: 3 });
  });

  it('should NOT run the seam when the import changed nobody', async () => {
    mockFetchOk();
    mockedImport.mockResolvedValue({ added: 0, updated: 0 });

    await importMessagesFromMac(PARAMS);

    expect(mockedRecompute).not.toHaveBeenCalled();
    expect(mockedNotify).not.toHaveBeenCalled();
  });

  it('should still resolve the import result if the follow-up scoring/sort throws', async () => {
    mockFetchOk();
    mockedImport.mockResolvedValue({ added: 2, updated: 0 });
    mockedRecompute.mockRejectedValueOnce(new Error('rescore blew up'));

    const result = await importMessagesFromMac(PARAMS);

    // The import already succeeded — a best-effort scoring hiccup must not surface
    // as an import failure.
    expect(result).toEqual({ added: 2, updated: 0 });
  });

  it('should throw on an empty export without touching the circle-assignment seam', async () => {
    mockFetchOk('');
    mockedParse.mockReturnValue([] as never);

    await expect(importMessagesFromMac(PARAMS)).rejects.toThrow(HandoffError.empty);
    expect(mockedNotify).not.toHaveBeenCalled();
  });
});

describe('importCsvText — desktop direct-import path (no LAN fetch)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedParse.mockReturnValue([{ name: 'Ada Lovelace', phone: '+15551234567' }] as never);
  });

  it('should import parsed CSV rows and run the circle-assignment seam', async () => {
    mockedImport.mockResolvedValue({ added: 4, updated: 1 });

    const result = await importCsvText('name,phone\nAda Lovelace,+15551234567');

    expect(result).toEqual({ added: 4, updated: 1 });
    expect(mockedImport).toHaveBeenCalledTimes(1);
    expect(mockedNotify).toHaveBeenCalledWith('imessage', { added: 4, updated: 1 });
  });

  it('should throw on an empty CSV without importing', async () => {
    mockedParse.mockReturnValue([] as never);

    await expect(importCsvText('')).rejects.toThrow(HandoffError.empty);
    expect(mockedImport).not.toHaveBeenCalled();
  });
});
