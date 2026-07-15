/// <reference types="jest" />
import { strToU8 } from 'fflate';

// meta-import re-exports from the repository (for importSpreadsheetPeople), which
// opens the SQLite-backed db at module load. Stub it to the no-db path so these
// pure-helper tests run without a native binding. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

import {
  combineAndDedupe,
  detectSelf,
  fixMojibake,
  parseFacebookFriends,
  parseInbox,
  type MetaPerson,
  type MetaThreadFile,
} from './meta-import';

/** Build the latin1 double-encoding Meta produces from a real UTF-8 string. */
const mojibake = (s: string) => String.fromCharCode(...strToU8(s));

describe('fixMojibake', () => {
  it('should decode double-encoded UTF-8 back to the original', () => {
    const encoded = mojibake('José Muñoz');

    const result = fixMojibake(encoded);

    expect(result).toBe('José Muñoz');
  });

  it('should leave plain ASCII unchanged', () => {
    const result = fixMojibake('John Appleseed');

    expect(result).toBe('John Appleseed');
  });

  it('should leave strings that already carry real Unicode (char code > 0xFF) untouched', () => {
    const original = '田中さん';

    const result = fixMojibake(original);

    expect(result).toBe(original);
  });

  it('should return an empty string unchanged', () => {
    const result = fixMojibake('');

    expect(result).toBe('');
  });
});

describe('detectSelf', () => {
  it('should pick the participant present in every thread', () => {
    const threads = [
      { participants: ['Me', 'John'] },
      { participants: ['Me', 'Jane'] },
      { participants: ['Me', 'John', 'Jane'] },
    ];

    const result = detectSelf(threads);

    expect(result).toBe('Me');
  });

  it('should fall back to the most frequent participant when none spans all threads', () => {
    const threads = [
      { participants: ['Me', 'John'] },
      { participants: ['Me', 'Jane'] },
      { participants: ['Jane', 'Kate'] },
    ];

    const result = detectSelf(threads);

    expect(result).toBe('Me');
  });

  it('should return undefined when there are no participants', () => {
    const result = detectSelf([]);

    expect(result).toBeUndefined();
  });
});

describe('parseInbox', () => {
  it('should merge multi-batch threads and sum counts / take the newest timestamp', () => {
    const files: MetaThreadFile[] = [
      {
        path: 'messages/inbox/john_1/message_1.json',
        thread: {
          participants: [{ name: 'Me' }, { name: 'John' }],
          messages: [{ timestamp_ms: 100 }, { timestamp_ms: 200 }],
        },
      },
      {
        path: 'messages/inbox/john_1/message_2.json',
        thread: {
          participants: [{ name: 'Me' }, { name: 'John' }],
          messages: [{ timestamp_ms: 300 }],
        },
      },
      {
        path: 'messages/inbox/jane_2/message_1.json',
        thread: {
          participants: [{ name: 'Me' }, { name: 'Jane' }],
          messages: [{ timestamp_ms: 50 }],
        },
      },
    ];

    const result = parseInbox(files, 'instagram');
    const john = result.find((p) => p.name === 'John');

    expect(john).toEqual({
      name: 'John',
      messageCount: 3,
      lastContactAt: 300,
      source: 'instagram',
    });
  });

  it('should exclude group chats (more than two participants)', () => {
    const files: MetaThreadFile[] = [
      {
        path: 'messages/inbox/me_john/message_1.json',
        thread: { participants: [{ name: 'Me' }, { name: 'John' }], messages: [{ timestamp_ms: 1 }] },
      },
      {
        path: 'messages/inbox/me_jane/message_1.json',
        thread: { participants: [{ name: 'Me' }, { name: 'Jane' }], messages: [{ timestamp_ms: 2 }] },
      },
      {
        path: 'messages/inbox/group/message_1.json',
        thread: {
          participants: [{ name: 'Me' }, { name: 'John' }, { name: 'Jane' }],
          messages: [{ timestamp_ms: 3 }],
        },
      },
    ];

    const result = parseInbox(files, 'messenger');
    const names = result.map((p) => p.name).sort();

    expect(names).toEqual(['Jane', 'John']);
  });

  it('should subtract self so only the other participant is emitted', () => {
    const files: MetaThreadFile[] = [
      {
        path: 'messages/inbox/a/message_1.json',
        thread: { participants: [{ name: 'Me' }, { name: 'John' }], messages: [{ timestamp_ms: 1 }] },
      },
      {
        path: 'messages/archived_threads/b/message_1.json',
        thread: { participants: [{ name: 'Me' }, { name: 'Jane' }], messages: [{ timestamp_ms: 2 }] },
      },
    ];

    const result = parseInbox(files, 'instagram');
    const containsSelf = result.some((p) => p.name === 'Me');

    expect(containsSelf).toBe(false);
  });

  it('should repair mojibake in participant names', () => {
    const files: MetaThreadFile[] = [
      {
        path: 'messages/inbox/a/message_1.json',
        thread: {
          participants: [{ name: 'Me' }, { name: mojibake('José') }],
          messages: [{ timestamp_ms: 1 }],
        },
      },
      {
        path: 'messages/inbox/b/message_1.json',
        thread: { participants: [{ name: 'Me' }, { name: 'Jane' }], messages: [{ timestamp_ms: 2 }] },
      },
    ];

    const result = parseInbox(files, 'instagram');
    const names = result.map((p) => p.name).sort();

    expect(names).toEqual(['Jane', 'José']);
  });
});

describe('parseFacebookFriends', () => {
  it('should parse the documented { friends: [...] } shape name-only, repairing mojibake', () => {
    const json = {
      friends: [
        { name: mojibake('Renée'), timestamp: 111 },
        { name: 'Sam Carter', timestamp: 222 },
      ],
    };

    const result = parseFacebookFriends(json);

    expect(result).toEqual([
      { name: 'Renée', messageCount: 0, source: 'facebook' },
      { name: 'Sam Carter', messageCount: 0, source: 'facebook' },
    ]);
  });

  it('should tolerate a bare array root', () => {
    const result = parseFacebookFriends([{ name: 'Ann' }]);

    expect(result).toEqual([{ name: 'Ann', messageCount: 0, source: 'facebook' }]);
  });

  it('should return an empty list for malformed input', () => {
    const result = parseFacebookFriends({ nope: true });

    expect(result).toEqual([]);
  });
});

describe('combineAndDedupe', () => {
  it('should dedupe by normalized name, summing counts and keeping the newest contact', () => {
    const inbox: MetaPerson[] = [
      { name: 'John Smith', messageCount: 5, lastContactAt: 100, source: 'messenger' },
      { name: 'john smith', messageCount: 3, lastContactAt: 400, source: 'messenger' },
    ];

    const result = combineAndDedupe([inbox]);

    expect(result).toEqual([
      { name: 'John Smith', messageCount: 8, lastContactAt: 400, source: 'messenger' },
    ]);
  });

  it('should fold a name-only friend into the message-bearing person and prefer the message source', () => {
    const inbox: MetaPerson[] = [
      { name: 'Jane Doe', messageCount: 4, lastContactAt: 200, source: 'messenger' },
    ];
    const friends: MetaPerson[] = [{ name: 'Jane Doe', messageCount: 0, source: 'facebook' }];

    const result = combineAndDedupe([friends, inbox]);

    expect(result).toEqual([
      { name: 'Jane Doe', messageCount: 4, lastContactAt: 200, source: 'messenger' },
    ]);
  });

  it('should keep a friend with no messages as an undefined messageCount row', () => {
    const friends: MetaPerson[] = [{ name: 'Solo Friend', messageCount: 0, source: 'facebook' }];

    const result = combineAndDedupe([friends]);

    expect(result).toEqual([
      { name: 'Solo Friend', messageCount: undefined, lastContactAt: undefined, source: 'facebook' },
    ]);
  });
});
