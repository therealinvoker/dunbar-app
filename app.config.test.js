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
