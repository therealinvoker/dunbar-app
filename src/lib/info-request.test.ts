/// <reference types="jest" />
// Under Jest, expo-crypto's getRandomValues is a native no-op (leaves zeroed
// bytes), which would make every token identical. Stub the module out so token
// generation exercises its Math.random fallback — the path used whenever strong
// crypto is unavailable — giving real, distinct tokens.
jest.mock('expo-crypto', () => ({}));

import type { InfoField } from '@/data/types';

import {
  buildFriendUpdateUrl,
  buildInfoRequestMessage,
  fieldList,
  generateFriendUpdateToken,
  hasInfoField,
  infoRequestSubject,
  isMissingAnyField,
  parseFriendUpdateToken,
  parseLockParam,
  parsePresetFields,
} from './info-request';

describe('fieldList', () => {
  it('should render a single field as its bare label', () => {
    const list = fieldList(['birthday']);

    expect(list).toBe('birthday');
  });

  it('should join two fields with "and"', () => {
    const list = fieldList(['birthday', 'mailing_address']);

    expect(list).toBe('birthday and mailing address');
  });

  it('should Oxford-comma three or more fields', () => {
    const list = fieldList(['birthday', 'mailing_address', 'email']);

    expect(list).toBe('birthday, mailing address, and email address');
  });

  it('should return an empty string for no fields', () => {
    const list = fieldList([]);

    expect(list).toBe('');
  });
});

describe('parsePresetFields', () => {
  it('should parse a single field', () => {
    const fields = parsePresetFields('birthday');

    expect(fields).toEqual(['birthday']);
  });

  it('should parse, de-duplicate, and canonically order multiple fields', () => {
    const fields = parsePresetFields('phone,email,phone');

    expect(fields).toEqual(['email', 'phone']);
  });

  it('should drop unknown tokens and trim whitespace', () => {
    const fields = parsePresetFields(' birthday , nickname , phone ');

    expect(fields).toEqual(['birthday', 'phone']);
  });

  it('should return an empty list for undefined, an array, or a blank string', () => {
    const undef = parsePresetFields(undefined);
    const arr = parsePresetFields(['birthday']);
    const blank = parsePresetFields('   ');

    expect(undef).toEqual([]);
    expect(arr).toEqual([]);
    expect(blank).toEqual([]);
  });
});

describe('parseLockParam', () => {
  it('should treat "1" and "true" (any case, trimmed) as locked', () => {
    const one = parseLockParam('1');
    const trueLower = parseLockParam('true');
    const trueUpper = parseLockParam('  TRUE ');

    expect(one).toBe(true);
    expect(trueLower).toBe(true);
    expect(trueUpper).toBe(true);
  });

  it('should default to editable (false) for undefined, an array, or other strings', () => {
    const undef = parseLockParam(undefined);
    const arr = parseLockParam(['1']);
    const zero = parseLockParam('0');
    const other = parseLockParam('false');

    expect(undef).toBe(false);
    expect(arr).toBe(false);
    expect(zero).toBe(false);
    expect(other).toBe(false);
  });
});

describe('buildFriendUpdateUrl', () => {
  it('should build the public friend-update link for a token', () => {
    const url = buildFriendUpdateUrl('abc123');

    expect(url).toBe('https://thedunbar.app/friend-update/abc123');
  });
});

describe('parseFriendUpdateToken', () => {
  // A representative 24-char base62 token (what generateFriendUpdateToken emits).
  const token = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op';

  it('should extract the token from a universal link', () => {
    const parsed = parseFriendUpdateToken(`https://thedunbar.app/friend-update/${token}`);

    expect(parsed).toBe(token);
  });

  it('should extract the token from the custom-scheme deep links', () => {
    const appScheme = parseFriendUpdateToken(`dunbarapp://friend-update/${token}`);
    const shortScheme = parseFriendUpdateToken(`dunbar://friend-update/${token}`);

    expect(appScheme).toBe(token);
    expect(shortScheme).toBe(token);
  });

  it('should extract the token from a bare in-app path', () => {
    const parsed = parseFriendUpdateToken(`/friend-update/${token}`);

    expect(parsed).toBe(token);
  });

  it('should tolerate a trailing slash, query string, and hash', () => {
    const trailing = parseFriendUpdateToken(`https://thedunbar.app/friend-update/${token}/`);
    const query = parseFriendUpdateToken(`https://thedunbar.app/friend-update/${token}?ref=sms`);
    const hash = parseFriendUpdateToken(`https://thedunbar.app/friend-update/${token}#top`);

    expect(trailing).toBe(token);
    expect(query).toBe(token);
    expect(hash).toBe(token);
  });

  it('should return null for a share-intent or unrelated deep link', () => {
    const share = parseFriendUpdateToken('dunbarapp://dataUrl=dunbarappShareKey?nonce=abc');
    const person = parseFriendUpdateToken('dunbarapp://person/42');

    expect(share).toBeNull();
    expect(person).toBeNull();
  });

  it('should return null when the token is missing or malformed', () => {
    const missing = parseFriendUpdateToken('https://thedunbar.app/friend-update/');
    const tooShort = parseFriendUpdateToken('https://thedunbar.app/friend-update/short');
    const empty = parseFriendUpdateToken('');

    expect(missing).toBeNull();
    expect(tooShort).toBeNull();
    expect(empty).toBeNull();
  });
});

describe('buildInfoRequestMessage', () => {
  const fields: InfoField[] = ['birthday', 'mailing_address'];

  it('should name the requester, list the fields, and include the link', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).toContain("Ryan's assistant Dunbar");
    expect(message).toContain('birthday and mailing address');
    expect(message).toContain('https://thedunbar.app/friend-update/tok');
  });

  it('should use the full name only in the opening and the first name everywhere after', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan Holmes',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });
    const splitIdx = message.indexOf('\n\n');
    const opening = message.slice(0, splitIdx);
    const afterOpening = message.slice(splitIdx);

    expect(opening).toContain("this is Ryan Holmes's assistant Dunbar");
    expect(message).toContain('Ryan asked me to reach out');
    expect(message).toContain('Thank you, on behalf of Ryan.');
    expect(afterOpening).not.toContain('Holmes');
  });

  it('should treat a single-word name as both full and first with no regression', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).toContain("this is Ryan's assistant Dunbar");
    expect(message).toContain('Ryan asked me to reach out');
    expect(message).toContain('Thank you, on behalf of Ryan.');
  });

  it('should keep the {firstname} token for per-friend personalization', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).toContain('{firstname}');
  });

  it('should drop the "reply to this message" clause entirely', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).not.toContain('reply to this message');
    expect(message).not.toContain("update it on our side");
  });

  it('should lay out four blank-line-separated paragraphs with the link on its own line', () => {
    const link = 'https://thedunbar.app/friend-update/tok';
    const message = buildInfoRequestMessage({ userName: 'Ryan', fields, link });

    const expected = [
      'Hi {firstname}, this is Ryan\'s assistant Dunbar.',
      "Ryan asked me to reach out so I can help them keep in better touch with you. They were hoping to get your birthday and mailing address.",
      `If you'd be so kind, you can enter it here:\n${link}`,
      'Thank you, on behalf of Ryan.',
    ].join('\n\n');

    expect(message).toBe(expected);
  });

  it('should end the fields sentence cleanly with a period before the new paragraph', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).toContain('birthday and mailing address.\n\nIf you\'d be so kind');
    expect(message).not.toContain(' — ');
  });

  describe('text-back variant (allowTextBack)', () => {
    const link = 'https://thedunbar.app/friend-update/tok';

    it('should invite a plain text reply AND keep the link when allowTextBack is set', () => {
      const message = buildInfoRequestMessage({ userName: 'Ryan', fields, link, allowTextBack: true });

      expect(message).toContain('you can just reply to this message with the info');
      expect(message).toContain(link);
    });

    it('should preserve BOTH Dunbar-outreach signatures so isDunbarOutreach still filters it', () => {
      // These are the exact name-independent phrases dunbar-desktop/lib/dunbarOutreach.js matches on.
      const message = buildInfoRequestMessage({ userName: 'Alex', fields, link, allowTextBack: true });
      const normalized = message.toLowerCase().replace(/\s+/g, ' ');

      expect(normalized).toContain('assistant dunbar');
      expect(normalized).toContain('asked me to reach out so i can help them keep in better touch');
    });

    it('should be identical to the default when allowTextBack is false/omitted', () => {
      const withFlag = buildInfoRequestMessage({ userName: 'Ryan', fields, link, allowTextBack: false });
      const withoutFlag = buildInfoRequestMessage({ userName: 'Ryan', fields, link });

      expect(withFlag).toBe(withoutFlag);
      expect(withFlag).not.toContain('reply to this message');
    });
  });
});

describe('infoRequestSubject', () => {
  it('should include the requester name', () => {
    const subject = infoRequestSubject('Ryan');

    expect(subject).toContain('Ryan');
  });
});

describe('hasInfoField', () => {
  it('should report email present only for a non-empty string', () => {
    const present = hasInfoField({ email: 'a@b.com' }, 'email');
    const empty = hasInfoField({ email: '' }, 'email');
    const blank = hasInfoField({ email: '   ' }, 'email');
    const missing = hasInfoField({}, 'email');

    expect(present).toBe(true);
    expect(empty).toBe(false);
    expect(blank).toBe(false);
    expect(missing).toBe(false);
  });

  it('should report phone present only for a non-empty string', () => {
    const present = hasInfoField({ phone: '+15551234567' }, 'phone');
    const empty = hasInfoField({ phone: '' }, 'phone');
    const missing = hasInfoField({}, 'phone');

    expect(present).toBe(true);
    expect(empty).toBe(false);
    expect(missing).toBe(false);
  });

  it('should report mailing_address present only for a non-empty string', () => {
    const present = hasInfoField({ mailingAddress: '1 Main St' }, 'mailing_address');
    const empty = hasInfoField({ mailingAddress: '' }, 'mailing_address');
    const missing = hasInfoField({}, 'mailing_address');

    expect(present).toBe(true);
    expect(empty).toBe(false);
    expect(missing).toBe(false);
  });

  it('should report birthday present for any non-null value', () => {
    const present = hasInfoField({ birthday: { month: 3, day: 14, year: null } }, 'birthday');
    const missing = hasInfoField({}, 'birthday');

    expect(present).toBe(true);
    expect(missing).toBe(false);
  });
});

describe('isMissingAnyField', () => {
  it('should be false when the person already has every requested field', () => {
    const person = { email: 'a@b.com', phone: '5551234567' };

    const missing = isMissingAnyField(person, ['email', 'phone']);

    expect(missing).toBe(false);
  });

  it('should be true when at least one requested field is absent', () => {
    const person = { email: 'a@b.com' };

    const missing = isMissingAnyField(person, ['email', 'phone']);

    expect(missing).toBe(true);
  });

  it('should be false when no fields are requested (nothing to ask)', () => {
    const person = { email: 'a@b.com' };

    const missing = isMissingAnyField(person, []);

    expect(missing).toBe(false);
  });
});

describe('generateFriendUpdateToken', () => {
  it('should produce a URL-safe token of the requested length', () => {
    const token = generateFriendUpdateToken(24);

    expect(token).toHaveLength(24);
    expect(token).toMatch(/^[0-9A-Za-z]+$/);
  });

  it('should produce distinct tokens across calls', () => {
    const a = generateFriendUpdateToken();
    const b = generateFriendUpdateToken();

    expect(a).not.toBe(b);
  });
});
