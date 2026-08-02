/// <reference types="jest" />
import {
  autoSyncContactsWriteback,
  enableContactsWriteback,
  isContactsWritebackEnabled,
} from './contacts-writeback-bridge';

let mockIsDesktop = true;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktop,
}));

type WritebackWindow = typeof globalThis & {
  __dunbarEnableContactsWriteback?: unknown;
  __dunbarContactsWritebackState?: unknown;
  __dunbarSyncContactsWriteback?: unknown;
};

const w = globalThis as WritebackWindow;

beforeEach(() => {
  mockIsDesktop = true;
  delete w.__dunbarEnableContactsWriteback;
  delete w.__dunbarContactsWritebackState;
  delete w.__dunbarSyncContactsWriteback;
});

describe('enableContactsWriteback', () => {
  it('should turn write-back on and report the desktop result', async () => {
    w.__dunbarEnableContactsWriteback = jest
      .fn()
      .mockResolvedValue({ enabled: true, authStatus: 'authorized' });

    const result = await enableContactsWriteback();

    expect(result).toEqual({ ok: true, enabled: true, authStatus: 'authorized' });
  });

  it('should no-op to { ok:false, enabled:false } off-desktop (never on mobile)', async () => {
    mockIsDesktop = false;
    w.__dunbarEnableContactsWriteback = jest.fn().mockResolvedValue({ enabled: true });

    const result = await enableContactsWriteback();

    expect(result).toEqual({ ok: false, enabled: false });
    expect(w.__dunbarEnableContactsWriteback).not.toHaveBeenCalled();
  });

  it('should swallow a thrown channel and return { ok:false, enabled:false }', async () => {
    w.__dunbarEnableContactsWriteback = jest.fn().mockRejectedValue(new Error('boom'));

    const result = await enableContactsWriteback();

    expect(result).toEqual({ ok: false, enabled: false });
  });
});

describe('isContactsWritebackEnabled', () => {
  it('should report true when the desktop state says enabled', async () => {
    w.__dunbarContactsWritebackState = jest
      .fn()
      .mockResolvedValue({ enabled: true, authStatus: 'authorized' });

    const enabled = await isContactsWritebackEnabled();

    expect(enabled).toBe(true);
  });

  it('should report false when the desktop state says disabled', async () => {
    w.__dunbarContactsWritebackState = jest.fn().mockResolvedValue({ enabled: false });

    const enabled = await isContactsWritebackEnabled();

    expect(enabled).toBe(false);
  });

  it('should fail closed to false off-desktop', async () => {
    mockIsDesktop = false;
    w.__dunbarContactsWritebackState = jest.fn().mockResolvedValue({ enabled: true });

    const enabled = await isContactsWritebackEnabled();

    expect(enabled).toBe(false);
    expect(w.__dunbarContactsWritebackState).not.toHaveBeenCalled();
  });

  it('should fail closed to false when the channel throws', async () => {
    w.__dunbarContactsWritebackState = jest.fn().mockRejectedValue(new Error('down'));

    const enabled = await isContactsWritebackEnabled();

    expect(enabled).toBe(false);
  });
});

describe('autoSyncContactsWriteback', () => {
  it('should call the desktop channel with the personId on desktop', async () => {
    const channel = jest.fn().mockResolvedValue({ scheduled: true });
    w.__dunbarSyncContactsWriteback = channel;

    await autoSyncContactsWriteback('p1');

    expect(channel).toHaveBeenCalledWith('p1');
  });

  it('should no-op off-desktop (never fires the channel)', async () => {
    mockIsDesktop = false;
    const channel = jest.fn().mockResolvedValue({ scheduled: true });
    w.__dunbarSyncContactsWriteback = channel;

    await autoSyncContactsWriteback('p1');

    expect(channel).not.toHaveBeenCalled();
  });

  it('should no-op when the channel is missing (mobile / standalone web)', async () => {
    const result = await autoSyncContactsWriteback('p1');

    expect(result).toBeUndefined();
  });

  it('should swallow a thrown channel and never reject', async () => {
    w.__dunbarSyncContactsWriteback = jest.fn().mockRejectedValue(new Error('boom'));

    await expect(autoSyncContactsWriteback('p1')).resolves.toBeUndefined();
  });
});
