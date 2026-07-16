/// <reference types="jest" />
import { DEFAULT_REACH_OUT_TEMPLATE, defaultReachOutMessage } from './reach-out-message';

describe('defaultReachOutMessage', () => {
  it('should resolve the {firstname} token to the person first name', () => {
    const message = defaultReachOutMessage('Tara Finnegan');

    expect(message).toBe('Hi Tara, thinking of you…');
  });

  it('should fall back to a friendly greeting when the name has no usable token', () => {
    const message = defaultReachOutMessage('');

    expect(message).toBe('Hi there, thinking of you…');
  });

  it('should keep the raw template addressed by the shared first-name token', () => {
    const template = DEFAULT_REACH_OUT_TEMPLATE;

    expect(template).toContain('{firstname}');
  });
});
