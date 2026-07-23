/// <reference types="jest" />
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { strToU8, zipSync } from 'fflate';

import { importSpreadsheetPeople } from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
import { rescoreInBackground } from '@/lib/scoring';

import {
  combineAndDedupe,
  detectArchiveFormat,
  detectSelf,
  fixMojibake,
  isDateLike,
  metaImportToast,
  parseFacebookFriends,
  parseFacebookFriendsHtml,
  parseHtmlThread,
  parseInbox,
  parseMetaHtmlDate,
  readArchive,
  resetMetaImport,
  startMetaImport,
  type MetaPerson,
  type MetaThreadFile,
} from './meta-import';

// meta-import re-exports from the repository (for importSpreadsheetPeople), which
// opens the SQLite-backed db at module load. Stub it to the no-db path so these
// pure-helper tests run without a native binding. (jest.mock is hoisted above the
// imports at runtime.) The startMetaImport() orchestration test drives the real
// readArchive (pure JS) but stubs the picker, file read, DB write, rescore, and
// completion hook so we can prove the IG path wires the correct source into
// notifyImportComplete.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system', () => ({ File: jest.fn() }));
jest.mock('@/data/repository', () => ({ importSpreadsheetPeople: jest.fn() }));
jest.mock('@/lib/circle-resort', () => ({ notifyImportComplete: jest.fn(() => Promise.resolve()) }));
jest.mock('@/lib/scoring', () => ({ rescoreInBackground: jest.fn() }));

const mockGetDocumentAsync = getDocumentAsync as jest.MockedFunction<typeof getDocumentAsync>;
const MockedFile = File as unknown as jest.Mock;
const mockImportSpreadsheetPeople = importSpreadsheetPeople as jest.MockedFunction<
  typeof importSpreadsheetPeople
>;
const mockNotifyImportComplete = notifyImportComplete as jest.MockedFunction<
  typeof notifyImportComplete
>;
const mockRescoreInBackground = rescoreInBackground as jest.MockedFunction<
  typeof rescoreInBackground
>;
const mockFileBytes = jest.fn<Promise<Uint8Array>, []>();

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

// ── HTML export (Meta's DEFAULT format) ──────────────────────────────────────

/** One Meta-style message block (obfuscated classes, [sender, content, date footer]). */
const htmlMessageBlock = (sender: string, content: string, date: string): string =>
  '<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder"><div class="_a6-p"><div>' +
  `<div class="_2ph_ _a6-h _a6-i">${sender}</div>` +
  `<div class="_2ph_ _a6-h _a6-j"><div><div></div><div>${content}</div></div></div>` +
  `<div class="_a6-o"><div class="_2lem"></div><div class="_3-94 _a72d">${date}</div></div>` +
  '</div></div></div>';

/** A full Meta-style message_N.html document (title carries the dyad's other participant). */
const htmlThreadDoc = (title: string, messages: { sender: string; content: string; date: string }[]): string =>
  '<!DOCTYPE html><html><head><meta charset="utf-8">' +
  `<title>${title}</title></head><body>` +
  `<div class="_3-8y"><div class="_2ph_ _a70a">${title}</div></div>` +
  `<div class="_4t5n">${messages.map((m) => htmlMessageBlock(m.sender, m.content, m.date)).join('')}</div>` +
  '</body></html>';

const htmlFriendsDoc = (friends: { name: string; date: string }[]): string =>
  '<!DOCTYPE html><html><head><title>Friends</title></head><body><div class="_4t5n">' +
  friends
    .map(
      (f) =>
        '<div class="pam _2pi0"><div class="_2pin">' +
        `<a href="#">${f.name}</a></div><div class="_a72d">${f.date}</div></div>`,
    )
    .join('') +
  '</div></body></html>';

describe('detectArchiveFormat', () => {
  it('should prefer JSON, flag HTML-only, and default to json when neither is present', () => {
    const jsonOnly = detectArchiveFormat(['messages/inbox/a/message_1.json']);
    const htmlOnly = detectArchiveFormat(['messages/inbox/a/message_1.html']);
    const both = detectArchiveFormat([
      'messages/inbox/a/message_1.html',
      'messages/inbox/a/message_1.json',
    ]);
    const neither = detectArchiveFormat(['about.txt']);

    expect(jsonOnly).toBe('json');
    expect(htmlOnly).toBe('html');
    expect(both).toBe('json');
    expect(neither).toBe('json');
  });
});

describe('isDateLike / parseMetaHtmlDate', () => {
  it('should detect English + localized dates and reject names', () => {
    const english = isDateLike('Jan 3, 2023 9:30:00 AM');
    const localized = isDateLike('3 février 2023 à 09:30');
    const name = isDateLike('Alice Anderson');

    expect(english).toBe(true);
    expect(localized).toBe(true);
    expect(name).toBe(false);
  });

  it('should parse English dates (tolerating glued am/pm) and skip locales it cannot parse', () => {
    const parsed = parseMetaHtmlDate('Feb 2, 2023 8:05:00\u202fpm');
    const skipped = parseMetaHtmlDate('3 février 2023 à 09:30');

    expect(parsed).toBe(Date.parse('Feb 2, 2023 8:05:00 pm'));
    expect(skipped).toBeUndefined();
  });
});

describe('parseHtmlThread', () => {
  it('should extract participants + count + parseable timestamps, class-agnostically', () => {
    const html = htmlThreadDoc('Alice Anderson', [
      { sender: 'Me', content: 'Hey!', date: 'Jan 1, 2023 10:00:00 AM' },
      { sender: 'Alice Anderson', content: 'yo', date: '3 février 2023 à 09:30' }, // counted, no ts
    ]);

    const parsed = parseHtmlThread(html);

    expect(parsed.participants.sort()).toEqual(['Alice Anderson', 'Me']);
    expect(parsed.messageCount).toBe(2);
    expect(parsed.timestamps).toEqual([Date.parse('Jan 1, 2023 10:00:00 AM')]);
  });
});

describe('parseFacebookFriendsHtml', () => {
  it('should read name rows (mojibake repaired) and skip the date column', () => {
    const html = htmlFriendsDoc([
      { name: 'Sam Carter', date: 'Jan 2, 2020 9:00:00 AM' },
      { name: mojibake('Renée Léon'), date: 'Feb 3, 2020 9:00:00 AM' },
    ]);

    const names = parseFacebookFriendsHtml(html)
      .map((p) => p.name)
      .sort();

    expect(names).toEqual(['Renée Léon', 'Sam Carter']);
  });
});

describe('readArchive (end-to-end zip round-trip)', () => {
  const igHtmlFiles = {
    'your_instagram_activity/messages/inbox/alice_123/message_1.html': strToU8(
      htmlThreadDoc('Alice Anderson', [
        { sender: 'Me', content: 'Hey Alice!', date: 'Jan 1, 2023 10:00:00 AM' },
        { sender: 'Alice Anderson', content: 'Salut', date: '3 février 2023 à 09:30' },
      ]),
    ),
    'your_instagram_activity/messages/inbox/alice_123/message_2.html': strToU8(
      htmlThreadDoc('Alice Anderson', [
        { sender: 'Alice Anderson', content: 'See you', date: 'Jan 3, 2023 9:30:00 AM' },
      ]),
    ),
    'your_instagram_activity/messages/inbox/jose_456/message_1.html': strToU8(
      htmlThreadDoc(mojibake('José Muñoz'), [
        { sender: 'Me', content: 'Hola', date: 'Feb 2, 2023 8:00:00 PM' },
        { sender: mojibake('José Muñoz'), content: 'Buenas', date: 'Feb 2, 2023 8:05:00 PM' },
      ]),
    ),
    'your_instagram_activity/messages/inbox/group_789/message_1.html': strToU8(
      htmlThreadDoc('Trip Crew', [
        { sender: 'Me', content: 'who?', date: 'Mar 1, 2023 1:00:00 PM' },
        { sender: 'Pat', content: 'me', date: 'Mar 1, 2023 1:05:00 PM' },
        { sender: 'Sam', content: 'same', date: 'Mar 1, 2023 1:06:00 PM' },
      ]),
    ),
  };

  it('should parse an HTML archive (format=html), merging batches and excluding groups', async () => {
    const bytes = zipSync(igHtmlFiles);

    const { rows, format } = await readArchive(bytes, 'instagram', () => {});
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));

    expect(format).toBe('html');
    // Group (Pat/Sam) excluded; self ("Me") never emitted.
    expect(byName['Pat']).toBeUndefined();
    expect(byName['Sam']).toBeUndefined();
    expect(byName['Me']).toBeUndefined();
    // Alice: 2 + 1 messages merged; newest PARSEABLE date wins (the localized one is skipped).
    expect(byName['Alice Anderson'].messageCount).toBe(3);
    expect(byName['Alice Anderson'].lastContactAt).toBe(Date.parse('Jan 3, 2023 9:30:00 AM'));
    expect(byName['Alice Anderson'].source).toBe('instagram');
    // Mojibake repaired through the HTML + zip round-trip.
    expect(byName['José Muñoz']).toBeDefined();
  });

  it('should report format=json for a JSON archive (no warning)', async () => {
    const bytes = zipSync({
      'messages/inbox/alice/message_1.json': strToU8(
        JSON.stringify({
          participants: [{ name: 'Me' }, { name: 'Alice Anderson' }],
          messages: [{ timestamp_ms: 1_700_000_000_000 }],
        }),
      ),
    });

    const { rows, format } = await readArchive(bytes, 'instagram', () => {});

    expect(format).toBe('json');
    expect(rows.map((r) => r.name)).toEqual(['Alice Anderson']);
  });
});

describe('metaImportToast', () => {
  it('should append the HTML "re-request JSON" warning ONLY for HTML imports', () => {
    const html = metaImportToast({ imported: 3, updated: 1, format: 'html' });
    const json = metaImportToast({ imported: 3, updated: 1, format: 'json' });
    const noFormat = metaImportToast({ imported: 2, updated: 0 });

    expect(html).toContain('Sorted 4 people from your messages');
    expect(html).toContain('HTML archives may have issues');
    expect(html).toContain('JSON');
    expect(json).toBe('Sorted 4 people from your messages');
    expect(json).not.toContain('HTML');
    expect(noFormat).toBe('Sorted 2 people from your messages');
  });
});

describe('startMetaImport (IG path wiring)', () => {
  // A minimal but real Instagram JSON archive: one dyad DM thread.
  const igJsonZip = () =>
    zipSync({
      'your_instagram_activity/messages/inbox/alice_1/message_1.json': strToU8(
        JSON.stringify({
          participants: [{ name: 'Me' }, { name: 'Alice Anderson' }],
          messages: [{ timestamp_ms: 1_700_000_000_000 }, { timestamp_ms: 1_700_000_100_000 }],
        }),
      ),
    });

  // A picked-file result shaped like expo-document-picker's DocumentPickerResult.
  const pickedZip = (uri: string) =>
    ({
      canceled: false as const,
      assets: [{ uri, name: uri.split('/').pop() ?? 'archive.zip', size: 1, mimeType: 'application/zip', lastModified: 0 }],
    }) as unknown as Awaited<ReturnType<typeof getDocumentAsync>>;

  // Let the fire-and-forget async IIFE inside startMetaImport settle.
  const waitForNotify = async () => {
    for (let i = 0; i < 50; i++) {
      if (mockNotifyImportComplete.mock.calls.length > 0) return;
      await new Promise((r) => setTimeout(r, 0));
    }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetMetaImport();
    mockFileBytes.mockImplementation(() => Promise.resolve(igJsonZip()));
    // `new File(uri)` returns an object exposing the stubbed async `bytes()`.
    MockedFile.mockImplementation(() => ({ bytes: mockFileBytes }));
  });

  it('should fire notifyImportComplete with source "instagram" and the import counts', async () => {
    mockGetDocumentAsync.mockResolvedValue(pickedZip('file://ig.zip'));
    mockImportSpreadsheetPeople.mockResolvedValue({ added: 1500, updated: 20 });

    startMetaImport('instagram');
    await waitForNotify();

    expect(mockNotifyImportComplete).toHaveBeenCalledWith('instagram', { added: 1500, updated: 20 });
    expect(mockRescoreInBackground).toHaveBeenCalledTimes(1);
  });

  it('should fire notifyImportComplete with source "meta" for a Facebook import', async () => {
    mockGetDocumentAsync.mockResolvedValue(pickedZip('file://fb.zip'));
    mockImportSpreadsheetPeople.mockResolvedValue({ added: 42, updated: 0 });

    startMetaImport('facebook');
    await waitForNotify();

    const [source] = mockNotifyImportComplete.mock.calls[0];

    expect(source).toBe('meta');
  });

  it('should NOT fire notifyImportComplete when nothing was added or updated', async () => {
    mockGetDocumentAsync.mockResolvedValue(pickedZip('file://ig.zip'));
    mockImportSpreadsheetPeople.mockResolvedValue({ added: 0, updated: 0 });

    startMetaImport('instagram');
    // Give the IIFE time to run through to completion.
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));

    expect(mockNotifyImportComplete).not.toHaveBeenCalled();
  });
});
