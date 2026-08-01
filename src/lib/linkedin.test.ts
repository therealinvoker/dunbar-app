import {
  linkedinNameKey,
  linkedinProfileHref,
  linkedinRowSummary,
  normalizeLinkedinUrl,
} from './linkedin';

describe('normalizeLinkedinUrl', () => {
  it('should collapse scheme, host, locale subdomain, query, fragment and trailing slash to one key', () => {
    const canonical = 'linkedin.com/in/ada-lovelace';

    const withWww = normalizeLinkedinUrl('https://www.linkedin.com/in/ada-lovelace');
    const withTrailingSlash = normalizeLinkedinUrl('http://linkedin.com/in/ada-lovelace/');
    const withLocaleAndQuery = normalizeLinkedinUrl('https://ca.linkedin.com/in/ada-lovelace?trk=abc');
    const withCaseAndFragment = normalizeLinkedinUrl('LINKEDIN.COM/IN/Ada-Lovelace#section');

    expect(withWww).toBe(canonical);
    expect(withTrailingSlash).toBe(canonical);
    expect(withLocaleAndQuery).toBe(canonical);
    expect(withCaseAndFragment).toBe(canonical);
  });

  it('should return an empty string for blank or nullish input', () => {
    const empty = normalizeLinkedinUrl('');
    const nullish = normalizeLinkedinUrl(null);

    expect(empty).toBe('');
    expect(nullish).toBe('');
  });
});

describe('linkedinProfileHref', () => {
  it('should build an https link from a bare normalized key', () => {
    const href = linkedinProfileHref('linkedin.com/in/ada');

    expect(href).toBe('https://www.linkedin.com/in/ada');
  });

  it('should pass an already-absolute url through unchanged and return empty for blank', () => {
    const absolute = linkedinProfileHref('https://www.linkedin.com/in/ada');
    const blank = linkedinProfileHref('');

    expect(absolute).toBe('https://www.linkedin.com/in/ada');
    expect(blank).toBe('');
  });
});

describe('linkedinNameKey', () => {
  it('should canonicalize a first-name nickname while keeping the last name exact', () => {
    const bob = linkedinNameKey('Bob Smith');
    const robert = linkedinNameKey('Robert Smith');

    expect(bob).toBe(robert);
  });

  it('should fold diacritics and drop suffixes', () => {
    const withSuffixAndDiacritics = linkedinNameKey('José García Jr.');
    const plain = linkedinNameKey('Jose Garcia');

    expect(withSuffixAndDiacritics).toBe(plain);
  });

  it('should keep different last names distinct and return empty for blank', () => {
    const smith = linkedinNameKey('Bob Smith');
    const jones = linkedinNameKey('Bob Jones');
    const blank = linkedinNameKey('');

    expect(smith).not.toBe(jones);
    expect(blank).toBe('');
  });
});

describe('linkedinRowSummary', () => {
  it('should include the message count and last date when there are touchpoints', () => {
    const summary = linkedinRowSummary(4, Date.parse('2020-01-02T10:00:00Z'));

    expect(summary).toContain('LinkedIn');
    expect(summary).toContain('4 messages');
    expect(summary).toContain('last on');
  });

  it('should render just "LinkedIn" when there are no messages', () => {
    const summary = linkedinRowSummary(0, null);

    expect(summary).toBe('LinkedIn');
  });

  it('should use the singular for exactly one message', () => {
    const summary = linkedinRowSummary(1, null);

    expect(summary).toContain('1 message');
    expect(summary).not.toContain('messages');
  });
});
