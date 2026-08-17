/// <reference types="jest" />
const appConfig = require('./app.config');

describe('app.config.js mintApiSecret injection', () => {
  const originalSecret = process.env.MINT_API_SECRET;

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.MINT_API_SECRET;
    } else {
      process.env.MINT_API_SECRET = originalSecret;
    }
  });

  it('should inject MINT_API_SECRET from process.env into extra', () => {
    process.env.MINT_API_SECRET = 'test-injection-value';

    const resolved = appConfig({ config: { extra: { mintApiSecret: '', other: 'keep' } } });

    expect(resolved.extra.mintApiSecret).toBe('test-injection-value');
    expect(resolved.extra.other).toBe('keep');
  });

  it('should fall back to the static app.json value when the env var is unset', () => {
    delete process.env.MINT_API_SECRET;

    const resolved = appConfig({ config: { extra: { mintApiSecret: '' } } });

    expect(resolved.extra.mintApiSecret).toBe('');
  });

  it('should preserve all other config fields unchanged', () => {
    delete process.env.MINT_API_SECRET;
    const config = { extra: { mintApiSecret: '' }, ios: { bundleIdentifier: 'com.dunbarapp.mobile' } };

    const resolved = appConfig({ config });

    expect(resolved.ios).toEqual(config.ios);
  });
});

// The on-device PERF/undo diagnostic is armed by CONFIGURATION, not by editing source, because five
// capture attempts were lost to hand-edited probe state — a stale IP, a flag left on, a flag left off.
// That only helps if the default is genuinely off, so the default is what these tests pin.
describe('app.config.js probe arming', () => {
  const original = { probe: process.env.DUNBAR_PROBE, url: process.env.DEBUG_LOG_URL };

  afterEach(() => {
    for (const [key, value] of [
      ['DUNBAR_PROBE', original.probe],
      ['DEBUG_LOG_URL', original.url],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('should leave the diagnostic disarmed when DUNBAR_PROBE is unset — a normal release', () => {
    delete process.env.DUNBAR_PROBE;

    const resolved = appConfig({ config: { extra: {} } });

    expect(resolved.extra.undoDebug).toBe(false);
  });

  it('should arm the diagnostic for a probe publish', () => {
    process.env.DUNBAR_PROBE = '1';

    const resolved = appConfig({ config: { extra: {} } });

    expect(resolved.extra.undoDebug).toBe(true);
  });

  it('should ignore a non-truthy DUNBAR_PROBE rather than arming on any value at all', () => {
    process.env.DUNBAR_PROBE = '0';

    const resolved = appConfig({ config: { extra: {} } });

    expect(resolved.extra.undoDebug).toBe(false);
  });

  it('should leave the LAN sink empty so the mDNS fallback is used, unless pinned', () => {
    delete process.env.DEBUG_LOG_URL;
    expect(appConfig({ config: { extra: {} } }).extra.debugLogUrl).toBe('');

    process.env.DEBUG_LOG_URL = 'http://192.168.1.87:19999/log';
    expect(appConfig({ config: { extra: {} } }).extra.debugLogUrl).toBe(
      'http://192.168.1.87:19999/log',
    );
  });
});
