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
  infoRequestSubject,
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

describe('buildFriendUpdateUrl', () => {
  it('should build the public friend-update link for a token', () => {
    const url = buildFriendUpdateUrl('abc123');

    expect(url).toBe('https://thedunbar.app/friend-update/abc123');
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

  it('should keep the {firstname} token for per-friend personalization', () => {
    const message = buildInfoRequestMessage({
      userName: 'Ryan',
      fields,
      link: 'https://thedunbar.app/friend-update/tok',
    });

    expect(message).toContain('{firstname}');
  });
});

describe('infoRequestSubject', () => {
  it('should include the requester name', () => {
    const subject = infoRequestSubject('Ryan');

    expect(subject).toContain('Ryan');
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
