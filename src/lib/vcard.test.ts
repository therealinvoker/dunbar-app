/// <reference types="jest" />
import { isVCardUrl, parseVCard, parseVCards } from './vcard';

describe('parseVCard', () => {
  it('should read a simple vCard 3.0 with FN, TEL, and EMAIL', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Jane Doe',
      'TEL;TYPE=CELL:+1 (604) 555-0198',
      'EMAIL;TYPE=HOME:jane@example.com',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card).toEqual({
      name: 'Jane Doe',
      phones: ['+1 (604) 555-0198'],
      emails: ['jane@example.com'],
      org: undefined,
      note: undefined,
      photoUri: undefined,
    });
  });

  it('should assemble the display name from N when FN is missing', () => {
    const text = ['BEGIN:VCARD', 'VERSION:3.0', 'N:Doe;Jane;;;', 'TEL:5551234567', 'END:VCARD'].join(
      '\n',
    );

    const card = parseVCard(text);

    expect(card?.name).toBe('Jane Doe');
  });

  it('should prefer FN over N for the display name', () => {
    const text = [
      'BEGIN:VCARD',
      'N:Doe;Jane;;;',
      'FN:Jane Q. Doe',
      'EMAIL:jane@example.com',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.name).toBe('Jane Q. Doe');
  });

  it('should collect multiple phones and emails in file order', () => {
    const text = [
      'BEGIN:VCARD',
      'FN:Multi Contact',
      'TEL;TYPE=CELL:111-111-1111',
      'TEL;TYPE=WORK:222-222-2222',
      'EMAIL;TYPE=HOME:home@example.com',
      'EMAIL;TYPE=WORK:work@example.com',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.phones).toEqual(['111-111-1111', '222-222-2222']);
    expect(card?.emails).toEqual(['home@example.com', 'work@example.com']);
  });

  it('should join a folded line (leading-space continuation)', () => {
    const text = [
      'BEGIN:VCARD',
      'FN:Folded Name',
      'NOTE:This note is quite long and has been',
      '  folded across two physical lines.',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.note).toBe('This note is quite long and has been folded across two physical lines.');
  });

  it('should strip an item group prefix and the tel:/mailto: schemes', () => {
    const text = [
      'BEGIN:VCARD',
      'FN:Prefixed',
      'item1.TEL:tel:+15551230000',
      'item2.EMAIL:mailto:PERSON@Example.COM',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.phones).toEqual(['+15551230000']);
    expect(card?.emails).toEqual(['person@example.com']);
  });

  it('should read the first ORG component and unescape a NOTE', () => {
    const text = [
      'BEGIN:VCARD',
      'FN:Org Person',
      'ORG:Acme Inc.;Engineering',
      'NOTE:Line one\\nLine two\\, still going',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.org).toBe('Acme Inc.');
    expect(card?.note).toBe('Line one\nLine two, still going');
  });

  it('should keep a vCard 4.0 data: PHOTO URI as-is', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:4.0',
      'FN:Photo Person',
      'PHOTO:data:image/jpeg;base64,QUJD',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.photoUri).toBe('data:image/jpeg;base64,QUJD');
  });

  it('should wrap a vCard 3.0 base64 PHOTO as a data: URI', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Photo Person',
      'PHOTO;ENCODING=b;TYPE=PNG:QUJD',
      'END:VCARD',
    ].join('\n');

    const card = parseVCard(text);

    expect(card?.photoUri).toBe('data:image/png;base64,QUJD');
  });

  it('should parse a vCard 2.1 bare-parameter TEL', () => {
    const text = ['BEGIN:VCARD', 'VERSION:2.1', 'FN:Old Format', 'TEL;HOME;VOICE:5559990000', 'END:VCARD'].join(
      '\n',
    );

    const card = parseVCard(text);

    expect(card?.phones).toEqual(['5559990000']);
  });

  it('should tolerate CRLF line endings', () => {
    const text = 'BEGIN:VCARD\r\nFN:CRLF Person\r\nTEL:5550001111\r\nEND:VCARD\r\n';

    const card = parseVCard(text);

    expect(card?.name).toBe('CRLF Person');
    expect(card?.phones).toEqual(['5550001111']);
  });

  it('should return undefined for empty or garbage input', () => {
    const empty = parseVCard('');
    const garbage = parseVCard('not a vcard at all');

    expect(empty).toBeUndefined();
    expect(garbage).toBeUndefined();
  });
});

describe('parseVCards', () => {
  it('should read every contact in a multi-card file', () => {
    const text = [
      'BEGIN:VCARD',
      'FN:First Person',
      'TEL:1111111111',
      'END:VCARD',
      'BEGIN:VCARD',
      'FN:Second Person',
      'EMAIL:second@example.com',
      'END:VCARD',
    ].join('\n');

    const cards = parseVCards(text);

    expect(cards).toHaveLength(2);
    expect(cards[0].name).toBe('First Person');
    expect(cards[1].name).toBe('Second Person');
  });

  it('should drop a card with no name, phone, or email', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'ORG:Just an org',
      'END:VCARD',
      'BEGIN:VCARD',
      'FN:Real Person',
      'TEL:5551112222',
      'END:VCARD',
    ].join('\n');

    const cards = parseVCards(text);

    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('Real Person');
  });
});

describe('isVCardUrl', () => {
  it('should be true for a .vcf file URL', () => {
    const result = isVCardUrl('file:///var/mobile/.../Inbox/John%20Doe.vcf');

    expect(result).toBe(true);
  });

  it('should be true for a .vcard file URL and ignore a query string', () => {
    const result = isVCardUrl('file:///tmp/contact.vcard?copy=1');

    expect(result).toBe(true);
  });

  it('should be false for the app deep-link scheme', () => {
    const result = isVCardUrl('dunbar://person/abc123');

    expect(result).toBe(false);
  });

  it('should be false for empty / nullish input', () => {
    expect(isVCardUrl('')).toBe(false);
    expect(isVCardUrl(null)).toBe(false);
    expect(isVCardUrl(undefined)).toBe(false);
  });
});
