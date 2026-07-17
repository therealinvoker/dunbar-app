/// <reference types="jest" />
import {
  matchSelf,
  parseWhatsAppDate,
  parseWhatsAppExport,
  parseWhatsAppTranscript,
  sendersToRows,
} from './whatsapp-import';

// whatsapp-import re-exports from the repository (for importSpreadsheetPeople),
// which opens the SQLite-backed db at module load. Stub it to the no-db path so
// these pure-helper tests run without a native binding. `jest.mock` is hoisted
// above the imports by babel-plugin-jest-hoist.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// A representative 1:1 iOS export: an end-to-end-encryption notice (no sender),
// 24h + 12h times, DD/MM + MM/DD dates, and a multi-line message body.
const DYAD_TRANSCRIPT = [
  '\u200e[15/05/2024, 14:30:05] Messages and calls are end-to-end encrypted.',
  '[15/05/2024, 14:31:00] Me: Hey John, how are you?',
  "[15/05/2024, 14:32:10] John Smith: Doing well!",
  "This is a second line of John's message.",
  'And a third line.',
  '[16/05/2024, 9:15:00] Me: Great to hear.',
  "[20/05/2024, 8:05:00] John Smith: Let's catch up: coffee tomorrow?",
  '[05/21/2024, 2:45:30 PM] John Smith: See you then',
].join('\n');

const JOHN_LAST = new Date(2024, 4, 21, 14, 45, 30).getTime();

describe('parseWhatsAppDate', () => {
  it('should parse a DD/MM 24-hour stamp (day-first)', () => {
    const ms = parseWhatsAppDate('15/05/2024, 14:32:10');

    expect(ms).toBe(new Date(2024, 4, 15, 14, 32, 10).getTime());
  });

  it('should parse an MM/DD 12-hour PM stamp (month-first)', () => {
    const ms = parseWhatsAppDate('05/21/2024, 2:45:30 PM');

    expect(ms).toBe(new Date(2024, 4, 21, 14, 45, 30).getTime());
  });

  it('should treat a first field > 12 as the day', () => {
    const ms = parseWhatsAppDate('20/05/2024, 8:05:00');

    expect(ms).toBe(new Date(2024, 4, 20, 8, 5, 0).getTime());
  });

  it('should return undefined for an unparseable stamp', () => {
    const ms = parseWhatsAppDate('not a date');

    expect(ms).toBeUndefined();
  });
});

describe('parseWhatsAppTranscript', () => {
  it('should accumulate per-sender message counts and the newest timestamp', () => {
    const senders = parseWhatsAppTranscript(DYAD_TRANSCRIPT);
    const john = senders.find((s) => s.raw === 'John Smith');

    expect(john).toEqual({
      raw: 'John Smith',
      isPhone: false,
      messageCount: 3,
      lastContactAt: JOHN_LAST,
    });
  });

  it('should skip system/notice lines that have a timestamp but no sender', () => {
    const senders = parseWhatsAppTranscript(DYAD_TRANSCRIPT);
    const names = senders.map((s) => s.raw).sort();

    expect(names).toEqual(['John Smith', 'Me']);
  });

  it('should not count multi-line continuation lines as separate messages', () => {
    const senders = parseWhatsAppTranscript(DYAD_TRANSCRIPT);
    const me = senders.find((s) => s.raw === 'Me');

    expect(me?.messageCount).toBe(2);
  });

  it('should flag a bare-number sender as a phone', () => {
    const transcript = [
      '[01/06/2024, 10:00:00] Me: hi',
      '[01/06/2024, 10:01:00] +1 (604) 555-1234: hello there',
    ].join('\n');

    const senders = parseWhatsAppTranscript(transcript);
    const number = senders.find((s) => s.raw === '+1 (604) 555-1234');

    expect(number?.isPhone).toBe(true);
  });

  it('should return an empty list for empty or timestamp-free input', () => {
    const empty = parseWhatsAppTranscript('');
    const garbage = parseWhatsAppTranscript('just some text\nno timestamps here');

    expect(empty).toEqual([]);
    expect(garbage).toEqual([]);
  });
});

describe('matchSelf', () => {
  it('should match self by normalized display name', () => {
    const senders = parseWhatsAppTranscript(DYAD_TRANSCRIPT);
    const self = matchSelf(senders, { name: 'me' });

    expect(self?.raw).toBe('Me');
  });

  it('should match a bare-number self by E.164 phone', () => {
    const senders = parseWhatsAppTranscript(
      ['[01/06/2024, 10:00:00] +1 (604) 555-1234: hi', '[01/06/2024, 10:01:00] Alex: yo'].join('\n'),
    );

    const self = matchSelf(senders, { phone: '604-555-1234' });

    expect(self?.raw).toBe('+1 (604) 555-1234');
  });

  it('should return undefined when no hint matches', () => {
    const senders = parseWhatsAppTranscript(DYAD_TRANSCRIPT);
    const self = matchSelf(senders, { name: 'Nobody' });

    expect(self).toBeUndefined();
  });
});

describe('sendersToRows', () => {
  it('should emit a phone (E.164) row for a bare-number sender and a name row for a saved sender', () => {
    const senders = parseWhatsAppTranscript(
      [
        '[01/06/2024, 10:00:00] Me: hi',
        '[01/06/2024, 10:01:00] John Smith: hey',
        '[01/06/2024, 10:02:00] +1 (604) 555-1234: yo',
      ].join('\n'),
    );

    const rows = sendersToRows(senders, 'Me');
    const john = rows.find((r) => r.name === 'John Smith');
    const number = rows.find((r) => r.name === '+1 (604) 555-1234');

    expect(john?.phone).toBeUndefined();
    expect(number?.phone).toBe('+16045551234');
    expect(rows.map((r) => r.source)).toEqual(['whatsapp', 'whatsapp']);
  });
});

describe('parseWhatsAppExport', () => {
  it('should exclude self and emit the other person in a 1:1 chat', () => {
    const result = parseWhatsAppExport(DYAD_TRANSCRIPT, { name: 'Me' });
    const names = result.people.map((p) => p.name);

    expect(result.isGroup).toBe(false);
    expect(result.needsSelfChoice).toBe(false);
    expect(names).toEqual(['John Smith']);
  });

  it('should carry the imported person messageCount, lastContactAt, and whatsapp source', () => {
    const result = parseWhatsAppExport(DYAD_TRANSCRIPT, { name: 'Me' });
    const [john] = result.people;

    expect(john).toEqual({
      name: 'John Smith',
      phone: undefined,
      messageCount: 3,
      lastContactAt: JOHN_LAST,
      source: 'whatsapp',
    });
  });

  it('should flag a group export (>2 senders) and emit no rows by default', () => {
    const transcript = [
      '[01/06/2024, 10:00:00] Me: hi all',
      '[01/06/2024, 10:01:00] John Smith: hey',
      '[01/06/2024, 10:02:00] Jane Doe: hello',
    ].join('\n');

    const result = parseWhatsAppExport(transcript, { name: 'Me' });

    expect(result.isGroup).toBe(true);
    expect(result.people).toEqual([]);
    expect(result.senders).toHaveLength(3);
  });

  it('should ask for a self choice when a 2-person chat is ambiguous', () => {
    const result = parseWhatsAppExport(DYAD_TRANSCRIPT, {});

    expect(result.needsSelfChoice).toBe(true);
    expect(result.candidates.map((c) => c.raw).sort()).toEqual(['John Smith', 'Me']);
    expect(result.people).toEqual([]);
  });

  it('should be safe on empty input', () => {
    const result = parseWhatsAppExport('');

    expect(result.isGroup).toBe(false);
    expect(result.needsSelfChoice).toBe(false);
    expect(result.people).toEqual([]);
    expect(result.senders).toEqual([]);
  });
});
