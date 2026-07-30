/// <reference types="jest" />
import { buildImessageUrl } from './imessage';

describe('buildImessageUrl', () => {
  it('should build an imessage: deep link for a phone handle', () => {
    const url = buildImessageUrl('+15551234567');

    expect(url).toBe('imessage:+15551234567');
  });

  it('should build an imessage: deep link for an email handle', () => {
    const url = buildImessageUrl('ada@example.com');

    expect(url).toBe('imessage:ada@example.com');
  });

  it('should hand the handle to Messages verbatim (no mutation)', () => {
    const url = buildImessageUrl('+1 (555) 123-4567');

    expect(url).toBe('imessage:+1 (555) 123-4567');
  });
});
