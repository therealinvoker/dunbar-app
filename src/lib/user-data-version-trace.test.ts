import {
  readUserDataVersionTrace,
  resetUserDataVersionTraceForTests,
} from './user-data-version-record';
import { beginUserDataVersionSpan, traceUserDataVersion } from './user-data-version-trace';

jest.mock('@/data/store', () => ({ getUserDataVersion: jest.fn(() => 0) }));
jest.mock('@/lib/debug-flag', () => ({ isDebugLoggingEnabled: jest.fn(() => false) }));

const { getUserDataVersion } = jest.requireMock('@/data/store') as { getUserDataVersion: jest.Mock };
const { isDebugLoggingEnabled } = jest.requireMock('@/lib/debug-flag') as {
  isDebugLoggingEnabled: jest.Mock;
};

describe('user-data-version-trace', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    getUserDataVersion.mockReturnValue(0);
    isDebugLoggingEnabled.mockReturnValue(false);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    resetUserDataVersionTraceForTests();
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  describe('when the debug flag is off', () => {
    it('should still run the work', async () => {
      const job = jest.fn();

      await traceUserDataVersion('job', job);

      expect(job).toHaveBeenCalledTimes(1);
    });

    it('should log nothing at all', async () => {
      await traceUserDataVersion('job', () => undefined);

      expect(logSpy).not.toHaveBeenCalled();
    });

    it('should never read the version counter, so an off build pays nothing', async () => {
      await traceUserDataVersion('job', () => undefined);

      expect(getUserDataVersion).not.toHaveBeenCalled();
    });

    it('should NOT wait for the job, so the production battery stays concurrent', async () => {
      let settled = false;
      const slow = () => new Promise<void>((resolve) => setTimeout(() => ((settled = true), resolve()), 50));

      await traceUserDataVersion('slow', slow);

      expect(settled).toBe(false);
    });

    it('should swallow a rejecting job rather than surface an unhandled rejection', async () => {
      const rejecting = () => Promise.reject(new Error('boom'));

      const result = await traceUserDataVersion('rejecting', rejecting);

      expect(result).toBeUndefined();
    });

    it('should return a no-op span closer', () => {
      const end = beginUserDataVersionSpan('span');
      end();

      expect(logSpy).not.toHaveBeenCalled();
    });
  });

  describe('when the debug flag is on', () => {
    beforeEach(() => {
      isDebugLoggingEnabled.mockReturnValue(true);
    });

    it('should report the delta a writing job caused', async () => {
      getUserDataVersion.mockReturnValueOnce(4).mockReturnValueOnce(7);

      await traceUserDataVersion('churner', () => undefined);

      expect(logSpy).toHaveBeenCalledWith('[udv] churner +3');
    });

    it('should stay silent for a job that wrote nothing', async () => {
      getUserDataVersion.mockReturnValue(4);

      await traceUserDataVersion('quiet', () => undefined);

      expect(logSpy).not.toHaveBeenCalled();
    });

    it('should report the delta even when the job throws', async () => {
      getUserDataVersion.mockReturnValueOnce(1).mockReturnValueOnce(2);

      await expect(
        traceUserDataVersion('thrower', () => Promise.reject(new Error('boom'))),
      ).rejects.toThrow('boom');

      expect(logSpy).toHaveBeenCalledWith('[udv] thrower +1');
    });

    it('should wait for the job so the delta is genuinely its own', async () => {
      let settled = false;
      const slow = () => new Promise<void>((resolve) => setTimeout(() => ((settled = true), resolve()), 5));

      await traceUserDataVersion('slow', slow);

      expect(settled).toBe(true);
    });

    it('should return the job result untouched', async () => {
      const result = await traceUserDataVersion('valued', () => 42);

      expect(result).toBe(42);
    });

    it('should log the start and net movement of a span', () => {
      getUserDataVersion.mockReturnValueOnce(10).mockReturnValueOnce(13);

      const end = beginUserDataVersionSpan('battery');
      end();

      expect(logSpy.mock.calls.map((c) => c[0])).toEqual([
        '[udv] battery start v=10',
        '[udv] battery end v=13 (+3)',
      ]);
    });

    it('should append a caller note to the span end line', () => {
      getUserDataVersion.mockReturnValue(0);

      const end = beginUserDataVersionSpan('battery');
      end('probe=armed');

      expect(logSpy).toHaveBeenCalledWith('[udv] battery end v=0 (+0) probe=armed');
    });

    it('should report movement that arrives AFTER the span closed, which would mean the synchronous suppression scopes are leaking', async () => {
      getUserDataVersion.mockReturnValueOnce(5).mockReturnValueOnce(5).mockReturnValue(9);

      const end = beginUserDataVersionSpan('battery');
      end();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(logSpy).toHaveBeenCalledWith('[udv] battery deferred +4 (async change events)');
    });

    it('should stay silent about deferred movement when nothing arrived late', async () => {
      getUserDataVersion.mockReturnValue(5);

      const end = beginUserDataVersionSpan('battery');
      end();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const deferredLines = logSpy.mock.calls.filter((c) => String(c[0]).includes('deferred'));

      expect(deferredLines).toEqual([]);
    });
  });

  describe('recording for the sync-debug header', () => {
    beforeEach(() => {
      isDebugLoggingEnabled.mockReturnValue(true);
    });

    it('should record a mover so the header can name it', async () => {
      getUserDataVersion.mockReturnValueOnce(0).mockReturnValueOnce(2);

      await traceUserDataVersion('autoSyncContacts', () => undefined);

      const { movers } = readUserDataVersionTrace();

      expect(movers).toEqual([{ name: 'autoSyncContacts', delta: 2 }]);
    });

    it('should not record a job that wrote nothing', async () => {
      getUserDataVersion.mockReturnValue(5);

      await traceUserDataVersion('quiet', () => undefined);

      const { movers } = readUserDataVersionTrace();

      expect(movers).toEqual([]);
    });

    it('should record the foreground span inline delta under its own field', () => {
      getUserDataVersion.mockReturnValueOnce(1).mockReturnValueOnce(4);

      beginUserDataVersionSpan('foregroundSync')();

      const { foregroundInline } = readUserDataVersionTrace();

      expect(foregroundInline).toBe(3);
    });

    it('should record deferred movement separately once the re-read lands', async () => {
      getUserDataVersion.mockReturnValueOnce(1).mockReturnValueOnce(1).mockReturnValue(6);

      beginUserDataVersionSpan('foregroundSync')();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const { foregroundDeferred } = readUserDataVersionTrace();

      expect(foregroundDeferred).toBe(5);
    });

    it('should leave the deferred delta null until the re-read happens, so unmeasured never reads as zero', () => {
      getUserDataVersion.mockReturnValue(1);

      beginUserDataVersionSpan('foregroundSync')();

      const { foregroundDeferred } = readUserDataVersionTrace();

      expect(foregroundDeferred).toBeNull();
    });

    it('should record a non-foreground span against the init field', () => {
      getUserDataVersion.mockReturnValueOnce(0).mockReturnValueOnce(2);

      beginUserDataVersionSpan('initDatabaseSync')();

      const { initInline, foregroundInline } = readUserDataVersionTrace();

      expect(initInline).toBe(2);
      expect(foregroundInline).toBeNull();
    });

    it('should clear movers when a new battery starts, so the header describes the latest foreground', async () => {
      getUserDataVersion.mockReturnValueOnce(0).mockReturnValueOnce(1);
      await traceUserDataVersion('stale', () => undefined);

      getUserDataVersion.mockReturnValue(1);
      beginUserDataVersionSpan('foregroundSync');

      const { movers } = readUserDataVersionTrace();

      expect(movers).toEqual([]);
    });

    it('should cap the mover list so the header stays short enough for the socket push head', async () => {
      for (let i = 0; i < 10; i++) {
        getUserDataVersion.mockReturnValueOnce(0).mockReturnValueOnce(1);
        await traceUserDataVersion(`job${i}`, () => undefined);
      }

      const { movers } = readUserDataVersionTrace();

      expect(movers).toHaveLength(6);
    });
  });
});