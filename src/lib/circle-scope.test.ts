/// <reference types="jest" />
import {
  type CircleScope,
  defaultCircleIncluded,
  isCircleIncluded,
  parseScope,
  serializeScope,
} from './circle-scope';

describe('defaultCircleIncluded', () => {
  it('should include every ring and custom circle', () => {
    const inner = defaultCircleIncluded('inner');
    const custom = defaultCircleIncluded('circle_123_abc');

    expect(inner).toBe(true);
    expect(custom).toBe(true);
  });

  it('should exclude the terminal Network group and the intake New inbox by default', () => {
    const network = defaultCircleIncluded('network');
    const intake = defaultCircleIncluded('new');

    expect(network).toBe(false);
    expect(intake).toBe(false);
  });
});

describe('isCircleIncluded', () => {
  it('should honour an explicit override over the default', () => {
    const networkOn = isCircleIncluded('network', { network: true });
    const innerOff = isCircleIncluded('inner', { inner: false });

    expect(networkOn).toBe(true);
    expect(innerOff).toBe(false);
  });

  it('should fall back to the default when there is no override', () => {
    const inner = isCircleIncluded('inner', {});
    const network = isCircleIncluded('network', {});

    expect(inner).toBe(true);
    expect(network).toBe(false);
  });
});

describe('parseScope / serializeScope', () => {
  it('should round-trip boolean overrides', () => {
    const raw = serializeScope({ inner: true, network: false });

    const parsed = parseScope(raw);

    expect(parsed).toEqual({ inner: true, network: false });
  });

  it('should ignore non-boolean and malformed input', () => {
    const fromUndefined = parseScope(undefined);
    const fromJunk = parseScope('not json');
    const fromArray = parseScope(JSON.stringify(['a']));
    const fromMixed = parseScope(JSON.stringify({ inner: true, bad: 'x' }));

    expect(fromUndefined).toEqual({});
    expect(fromJunk).toEqual({});
    expect(fromArray).toEqual({});
    expect(fromMixed).toEqual({ inner: true } as CircleScope);
  });
});
