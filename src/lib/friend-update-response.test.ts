/// <reference types="jest" />
import type { UserProfile } from '@/hooks/use-user-profile';

import { buildSubmitBody, prefillDrafts, prefillFieldValue } from './friend-update-response';

const profile: UserProfile = {
  phone: '+1 604 555 0100',
  email: 'me@example.com',
  mailingAddress: '123 Main St, Vancouver BC',
  birthday: '3/14/1990',
  image: '',
};

describe('prefillFieldValue', () => {
  it('should map each requested field to its Profile value', () => {
    const phone = prefillFieldValue('phone', profile);
    const email = prefillFieldValue('email', profile);
    const mailing = prefillFieldValue('mailing_address', profile);
    const birthday = prefillFieldValue('birthday', profile);

    expect(phone).toBe('+1 604 555 0100');
    expect(email).toBe('me@example.com');
    expect(mailing).toBe('123 Main St, Vancouver BC');
    expect(birthday).toBe('3/14/1990');
  });

  it('should return an empty string for an unset Profile field', () => {
    const empty: UserProfile = { phone: '', email: '', mailingAddress: '', birthday: '', image: '' };

    const value = prefillFieldValue('phone', empty);

    expect(value).toBe('');
  });
});

describe('prefillDrafts', () => {
  it('should pre-fill a draft for every requested field', () => {
    const drafts = prefillDrafts(['mailing_address', 'birthday'], profile);

    expect(drafts).toEqual({
      mailing_address: '123 Main St, Vancouver BC',
      birthday: '3/14/1990',
    });
  });
});

describe('buildSubmitBody', () => {
  it('should include only the fields toggled on, with name inside answers', () => {
    const body = buildSubmitBody({
      fields: ['mailing_address', 'birthday', 'email', 'phone'],
      drafts: {
        mailing_address: '123 Main St',
        birthday: '3/14/1990',
        email: 'me@example.com',
        phone: '+1 604 555 0100',
      },
      includes: { mailing_address: true, birthday: true, email: false, phone: false },
      name: 'Alex Rivera',
    });

    expect(body).toEqual({
      answers: {
        mailing_address: '123 Main St',
        birthday: { month: 3, day: 14, year: 1990 },
        name: 'Alex Rivera',
      },
    });
  });

  it('should parse the birthday draft into a { month, day, year } object', () => {
    const body = buildSubmitBody({
      fields: ['birthday'],
      drafts: { birthday: '12/25' },
      includes: { birthday: true },
      name: '',
    });

    expect(body.answers.birthday).toEqual({ month: 12, day: 25, year: null });
  });

  it('should drop an unparseable birthday rather than post garbage', () => {
    const body = buildSubmitBody({
      fields: ['birthday'],
      drafts: { birthday: 'not a date' },
      includes: { birthday: true },
      name: 'Alex',
    });

    expect(body.answers.birthday).toBeUndefined();
    expect(body.answers.name).toBe('Alex');
  });

  it('should skip an included-but-empty field', () => {
    const body = buildSubmitBody({
      fields: ['email', 'phone'],
      drafts: { email: '  ', phone: '+1 604 555 0100' },
      includes: { email: true, phone: true },
      name: '',
    });

    expect(body.answers.email).toBeUndefined();
    expect(body.answers.phone).toBe('+1 604 555 0100');
  });

  it('should omit name when it is empty or whitespace', () => {
    const body = buildSubmitBody({
      fields: ['email'],
      drafts: { email: 'me@example.com' },
      includes: { email: true },
      name: '   ',
    });

    expect('name' in body.answers).toBe(false);
  });
});
