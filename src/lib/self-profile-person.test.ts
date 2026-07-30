import { SELF_COLUMN_KEY } from './circle-column-groups';
import { buildSelfProfilePerson, SELF_PROFILE_PERSON_ID } from './self-profile-person';

describe('buildSelfProfilePerson', () => {
  it('should return null when there is no name and no photo', () => {
    const person = buildSelfProfilePerson({ displayName: '   ', image: '   ' });

    expect(person).toBeNull();
  });

  it('should build a self person from just a display name', () => {
    const person = buildSelfProfilePerson({ displayName: 'Ada Lovelace' });

    expect(person).not.toBeNull();
    expect(person?.name).toBe('Ada Lovelace');
    expect(person?.initials).toBe('AL');
    expect(person?.photoUri).toBeUndefined();
  });

  it('should carry the reserved self id so a tap can route to the profile editor', () => {
    const person = buildSelfProfilePerson({ displayName: 'Ada Lovelace' });

    expect(person?.id).toBe(SELF_PROFILE_PERSON_ID);
    expect(SELF_PROFILE_PERSON_ID).toBe(SELF_COLUMN_KEY);
  });

  it('should surface the profile photo when only a photo is set (no name)', () => {
    const person = buildSelfProfilePerson({ displayName: '', image: 'contact-avatars/me.jpg' });

    expect(person).not.toBeNull();
    expect(person?.name).toBe('You');
    expect(person?.photoUri).toBe('contact-avatars/me.jpg');
  });

  it('should pass through phone and email when present', () => {
    const person = buildSelfProfilePerson({
      displayName: 'Ada',
      phone: '+15551234567',
      email: 'ada@example.com',
    });

    expect(person?.phone).toBe('+15551234567');
    expect(person?.email).toBe('ada@example.com');
  });

  it('should omit blank phone and email', () => {
    const person = buildSelfProfilePerson({ displayName: 'Ada', phone: '  ', email: '' });

    expect(person?.phone).toBeUndefined();
    expect(person?.email).toBeUndefined();
  });
});
