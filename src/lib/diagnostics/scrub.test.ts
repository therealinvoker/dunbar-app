/**
 * The scrubber is the safety net under Dunbar's privacy promise, so this suite is
 * written as an ADVERSARY rather than as documentation: each case is a realistic
 * way user data reaches an error string, and the assertion is that the data is
 * GONE — not merely that the output looks plausible.
 *
 * Every `assertClean` call re-checks the whole output against the same forbidden
 * vocabulary, so a rule that regresses (or a new rule that accidentally
 * un-redacts something an earlier rule caught) fails here rather than in
 * production.
 */

import {
  clearRedactionVocabulary,
  redactionVocabularySize,
  scrubFrameLocation,
  scrubStack,
  scrubText,
  scrubUrl,
  scrubValue,
  setRedactionVocabulary,
} from './scrub';

/** Strings that must never survive a scrub, whatever the input shape was. */
const FORBIDDEN = [
  'Jane',
  'Smith',
  'jane.smith',
  'jane.smith@example.com',
  '4155550123',
  '415-555-0123',
  '(415) 555-0123',
  '+14155550123',
  'Bob',
  'Okonkwo',
  'dinner on Thursday',
];

function assertClean(output: string): void {
  for (const secret of FORBIDDEN) {
    expect(output.toLowerCase()).not.toContain(secret.toLowerCase());
  }
}

afterEach(() => {
  clearRedactionVocabulary();
});

describe('scrubText — interpolated person names', () => {
  it('redacts a full name interpolated into an error message', () => {
    const out = scrubText('failed for Jane Smith');
    expect(out).toBe('failed for [name]');
    assertClean(out);
  });

  it('redacts a bare first name after a preposition', () => {
    const out = scrubText('no touchpoint match for Jane');
    expect(out).toContain('[name]');
    assertClean(out);
  });

  it('redacts a mid-sentence capitalized word that is not technical vocabulary', () => {
    const out = scrubText('could not resolve circle owner Okonkwo in the local graph');
    expect(out).toContain('[name]');
    assertClean(out);
  });

  it('redacts a quoted name but keeps a quoted code identifier readable', () => {
    const named = scrubText('missing person "Jane Smith" in circle');
    expect(named).toContain('[redacted]');
    assertClean(named);

    const identifier = scrubText("Cannot read property 'displayName' of undefined");
    expect(identifier).toContain("'displayName'");
  });

  it('keeps a technical first word so the message stays diagnosable', () => {
    expect(scrubText('Network request failed')).toBe('Network request failed');
    expect(scrubText('TypeError: Cannot read property of undefined')).toBe(
      'TypeError: Cannot read property of undefined',
    );
  });

  it('keeps an integration phrase built only from technical words', () => {
    expect(scrubText('Google Calendar sync failed')).toContain('Google Calendar');
  });

  it('keeps ALL-CAPS error codes', () => {
    const out = scrubText('open failed: ENOENT no such file');
    expect(out).toContain('ENOENT');
  });
});

describe('scrubText — contact details', () => {
  it('redacts email addresses', () => {
    const out = scrubText('invite bounced for jane.smith@example.com');
    expect(out).toContain('[email]');
    assertClean(out);
  });

  it('redacts phone numbers in every shape the app handles', () => {
    for (const phone of ['+14155550123', '(415) 555-0123', '415-555-0123', '4155550123']) {
      const out = scrubText(`send failed to ${phone}`);
      expect(out).toMatch(/\[phone\]|\[num\]|\[token\]|\[id\]/);
      assertClean(out);
    }
  });

  it('redacts a message snippet carrying plans and a name', () => {
    const out = scrubText('assistant extraction failed on "dinner on Thursday with Bob Okonkwo"');
    expect(out).toContain('[redacted]');
    assertClean(out);
  });

  it('redacts an inlined data URI (avatar or attachment)', () => {
    const out = scrubText('avatar decode failed data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');
    expect(out).toContain('[data-uri]');
    expect(out).not.toContain('iVBORw0KGgo');
  });
});

describe('scrubUrl — relay URLs embedding circle ids', () => {
  it('replaces the circle id path segment but keeps the route shape', () => {
    const out = scrubUrl('https://thedunbar.app/api/circle/9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70/members');
    expect(out).toBe('https://thedunbar.app/api/circle/[id]/members');
  });

  it('drops the query string wholesale rather than scrubbing per parameter', () => {
    const out = scrubUrl('https://thedunbar.app/friend-update/abc123def456?token=s3cret&email=jane.smith@example.com');
    expect(out).toBe('https://thedunbar.app/friend-update/[id]?[redacted]');
    assertClean(out);
  });

  it('strips basic-auth userinfo but keeps the host', () => {
    expect(scrubUrl('https://jane.smith:pw@relay.example/api/ping')).toBe(
      'https://relay.example/api/ping',
    );
  });

  it('redacts a numeric id segment and a long opaque segment', () => {
    expect(scrubUrl('http://127.0.0.1:19999/person/48210/notes')).toBe(
      'http://127.0.0.1:19999/person/[id]/notes',
    );
    expect(scrubUrl('https://u.expo.dev/ac60ac08-22f5-4dce-bcd1-db4be6d31408')).toBe(
      'https://u.expo.dev/[id]',
    );
  });

  it('scrubs URLs found inside a larger message', () => {
    const out = scrubText(
      'relay POST failed https://thedunbar.app/api/circle/9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70/members?token=abc',
    );
    expect(out).toContain('/api/circle/[id]/members?[redacted]');
    expect(out).not.toContain('9f2c8a1b');
  });

  // A relay path quoted WITHOUT its host never reaches `scrubUrl` (URL_RE needs a
  // `://`), so it used to rely on the generic id rules happening to claim the id.
  // These pin the by-shape rule that replaced that coincidence.
  it('redacts an id in a SCHEMELESS relay path, keeping the route words', () => {
    expect(scrubText('relay POST /api/circle/9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70/members returned 500')).toContain(
      '/api/circle/[id]/members',
    );
  });

  it('redacts a SHORT id no generic rule would have claimed', () => {
    // 9 characters: too short for the token rule (24+), the hex rule (16+) and
    // the digit-run rule, and not UUID-shaped. Only the path rule catches it.
    const out = scrubText('GET /api/circle/abc123def/members failed');
    expect(out).toBe('GET /api/circle/[id]/members failed');
  });

  it('leaves an ordinary source path alone so messages stay readable', () => {
    const out = scrubText('could not resolve /src/lib/shared-circles/relay.ts');
    expect(out).toContain('/src/lib/shared-circles/relay.ts');
  });

  it('is idempotent — re-scrubbing an already-scrubbed path changes nothing', () => {
    const once = scrubText('GET /api/circle/abc123def/members failed');
    expect(scrubText(once)).toBe(once);
  });
});

describe('scrubFrameLocation / scrubStack — file paths', () => {
  it('replaces a home directory carrying the account holder name', () => {
    expect(scrubFrameLocation('/Users/jane.smith/Workspace/Dunbar/dunbar-app/src/app/profile.tsx')).toBe(
      '/Users/[user]/Workspace/Dunbar/dunbar-app/src/app/profile.tsx',
    );
    expect(scrubFrameLocation('C:\\Users\\Jane Smith\\dunbar\\index.js')).toContain('[user]');
  });

  it('keeps our own filenames intact — a component name is code, not a person', () => {
    const out = scrubFrameLocation('/var/containers/Bundle/Application/app/src/components/ConversationSection/index.tsx');
    expect(out).toContain('ConversationSection');
  });

  it('scrubs each frame of a stack and caps the frame count', () => {
    const stack = [
      'Error: failed for Jane Smith',
      '    at loadPerson (/Users/jane.smith/Workspace/Dunbar/dunbar-app/src/data/repository.ts:120:9)',
      '    at fetchIt (http://127.0.0.1:8081/_expo/bundle.js?platform=ios&token=abc:44:1)',
      ...Array.from({ length: 40 }, (_, i) => `    at frame${i} (bundle.js:${i}:1)`),
    ].join('\n');
    const out = scrubStack(stack, 6);
    expect(out.split('\n')).toHaveLength(6);
    expect(out).toContain('/Users/[user]/');
    expect(out).toContain('?[redacted]');
    assertClean(out);
  });

  it('drops the non-frame message line so it cannot bypass the message rules', () => {
    const out = scrubStack(
      ['Error: no cadence for Jane Smith', 'at loadPerson (repository.ts:1:1)'].join('\n'),
    );
    expect(out).toBe('at loadPerson (repository.ts:1:1)');
    assertClean(out);
  });

  it('keeps a Hermes-style frame', () => {
    expect(scrubStack('loadPerson@/Users/jane.smith/app/src/data/repository.ts:12:3')).toBe(
      'loadPerson@/Users/[user]/app/src/data/repository.ts:12:3',
    );
  });

  it('returns an empty string for absent input rather than throwing', () => {
    expect(scrubStack(undefined)).toBe('');
    expect(scrubStack('   ')).toBe('');
    expect(scrubFrameLocation(null)).toBe('');
    expect(scrubText(null)).toBe('');
  });
});

// ── The attachment-filename leak ──────────────────────────────────────────────
// REGRESSION PIN, ported from dunbar-desktop 614ff71 where the leak was OBSERVED
// in a delivered event: a report whose stack carried
// `/Users/<me>/Library/Mail/.../Jane Smith CV.pdf` reached Sentry with the
// contact's name intact, because the home-dir rule fired but frame locations skip
// the name rules and nothing looked at the last segment.
//
// The phone reaches the same shape by its own routes. Sentry parses EVERY line of
// a `stack` string, not only the ones the engine wrote, so any line carrying an
// absolute path becomes a frame with that path as its `filename`; and outside
// Expo, `@sentry/react-native`'s RewriteFrames rewrites that frame by dropping
// the directory and KEEPING the filename (`app:///Jane Smith CV.pdf`). The files
// are real: this app opens a picked WhatsApp export, a shared `.vcf` card and
// contact photo uris, all by path. An attachment is named by a person; a script
// is not.
describe('scrubFrameLocation — a frame path that names a person', () => {
  it('drops the filename of a shared contact card on the iOS container path', () => {
    const out = scrubFrameLocation(
      '/var/mobile/Containers/Data/Application/9F2C/Documents/Jane Smith.vcf',
    );
    expect(out).toBe('/var/mobile/Containers/Data/Application/9F2C/Documents/[file]');
    assertClean(out);
  });

  it('drops the filename after the SDK has rewritten the frame to an app:/// url', () => {
    // What RewriteFrames actually hands `beforeSend` off-Expo: directory gone,
    // the personal half kept. A scheme is not evidence that a location is code.
    const out = scrubFrameLocation('app:///WhatsApp Chat with Jane Smith.txt');
    expect(out).toBe('app:///[file]');
    assertClean(out);
  });

  it('drops the filename of a shared file uri, keeping the directory shape', () => {
    const out = scrubFrameLocation(
      'file:///private/var/mobile/Containers/Shared/AppGroup/7A/Inbox/Jane Smith CV.pdf',
    );
    expect(out).toContain('[file]');
    expect(out).toContain('/Inbox/');
    assertClean(out);
  });

  it('drops the filename of the desktop mirror’s Mail attachment shape too', () => {
    const out = scrubFrameLocation(
      '/Users/jane.smith/Library/Mail/V10/INBOX.mbox/Attachments/Jane Smith CV.pdf',
    );
    expect(out).toBe('/Users/[user]/Library/Mail/V10/INBOX.mbox/Attachments/[file]');
    assertClean(out);
  });

  it('applies the name vocabulary to a path, not just to prose', () => {
    setRedactionVocabulary(['Okonkwo']);
    // A DIRECTORY named after a contact: not the last segment, so the basename
    // rule cannot help and only an exact-match rule can.
    const out = scrubFrameLocation('/var/mobile/Containers/Data/Okonkwo/src/data/repository.ts');
    expect(out).not.toContain('Okonkwo');
    expect(out).toContain('repository.ts');
  });

  it('is inert for every frame the engine actually produces', () => {
    // A release frame, a Metro dev frame, a symbolicated dev frame, the app's own
    // database, and the frames that are not paths at all. None may lose anything.
    expect(scrubFrameLocation('app:///main.jsbundle')).toBe('app:///main.jsbundle');
    // `index.android.bundle` is 20 characters, so the generic "long path segment
    // is an id" rule used to claim it and this asserted `app:///[id]` — on the
    // reasoning that the fidelity loss cost nothing, since every Android frame
    // names the same bundle. That reasoning was wrong. Symbolication matches a
    // frame to its source map through `debug_meta.images[].code_file`, which is
    // recorded from the filename BEFORE `beforeSend` scrubs it, so a rewritten
    // filename no longer matches its own debug image and every Android report
    // stayed minified. The filename is kept now; see `preservedFrameBasename`.
    expect(scrubFrameLocation('app:///index.android.bundle')).toBe('app:///index.android.bundle');
    expect(scrubFrameLocation('/var/containers/Bundle/Application/2B1C/Dunbar.app/main.jsbundle')).toBe(
      '/var/containers/Bundle/Application/2B1C/Dunbar.app/main.jsbundle',
    );
    expect(scrubFrameLocation('http://192.168.1.20:8081/index.bundle?platform=ios&dev=true')).toBe(
      'http://192.168.1.20:8081/index.bundle?[redacted]',
    );
    expect(scrubFrameLocation('/Users/jane.smith/dunbar-app/src/data/repository.ts')).toBe(
      '/Users/[user]/dunbar-app/src/data/repository.ts',
    );
    expect(scrubFrameLocation('/InternalBytecode.js')).toBe('/InternalBytecode.js');
    expect(scrubFrameLocation('[native code]')).toBe('[native code]');
    expect(scrubFrameLocation('<anonymous>')).toBe('<anonymous>');
    expect(
      scrubFrameLocation('/var/mobile/Containers/Data/Application/9F2C/SQLite/dunbar.db'),
    ).toContain('dunbar.db');
  });

  it('keeps a frame position so symbolication still works', () => {
    expect(
      scrubFrameLocation('/var/mobile/Containers/Data/Application/9F2C/Documents/Jane Smith.vcf:12:3'),
    ).toBe('/var/mobile/Containers/Data/Application/9F2C/Documents/[file]:12:3');
  });

  /**
   * Keeping a bundle filename intact means exempting it from the id rule, and an
   * exemption is where a leak hides. The licence is narrow — it covers a basename
   * that is a known data file or carries a code extension, and it buys that
   * basename nothing except escape from the id rule. Names and emails still fall,
   * an unlicensed basename is still dropped whole, and the rest of the path
   * (directories, and any query string) is scrubbed exactly as before.
   */
  it('does not let a preserved filename smuggle anything past the other rules', () => {
    setRedactionVocabulary(['Jane Smith']);

    // A code extension is not a licence to keep a person's name…
    expect(scrubFrameLocation('app:///Jane Smith.json')).toBe('app:///[name] [name].json');
    expect(scrubFrameLocation('app:///jane.smith@example.com.js')).toBe('app:///[email]');
    // …and an unlicensed basename is still dropped whole, name or not.
    expect(scrubFrameLocation('app:///Jane Smith CV.pdf')).toBe('app:///[file]');
    // The directories around a kept filename are scrubbed as they always were.
    expect(scrubFrameLocation('/Users/jane.smith/dunbar-app/src/data/repository.ts')).toBe(
      '/Users/[user]/dunbar-app/src/data/repository.ts',
    );
    // And a signed OTA URL keeps only the parts that identify the bundle. The
    // hashed filename is the debug image's `code_file`, so it has to survive the
    // id rule too; the signature must not.
    expect(
      scrubFrameLocation('https://u.expo.dev/ac60/bundles/ios-9f2c3d4e5a6b7c8d9e0f.js?sig=s3cretvalue'),
    ).toBe('https://u.expo.dev/ac60/bundles/ios-9f2c3d4e5a6b7c8d9e0f.js?[redacted]');
  });
});

describe('setRedactionVocabulary — exact known names', () => {
  it('redacts a known name the heuristics would otherwise miss (lowercase, no preposition)', () => {
    const before = scrubText('sort key collision: jane and bob tied');
    expect(before).toContain('jane');

    setRedactionVocabulary(['Jane Smith', 'Bob Okonkwo']);
    const after = scrubText('sort key collision: jane and bob tied');
    expect(after).toContain('[name]');
    expect(after).not.toContain('jane');
    expect(after).not.toContain('bob');
  });

  it('splits multi-word names so a first name alone still matches', () => {
    setRedactionVocabulary(['Jane Smith']);
    const out = scrubText('reminder build failed: smith had no cadence');
    expect(out).toContain('[name]');
    assertClean(out);
  });

  it('drops entries shorter than three characters so initials do not shred messages', () => {
    setRedactionVocabulary(['Al', 'B', 'Jo']);
    expect(redactionVocabularySize()).toBe(0);
    expect(scrubText('to be or not to be')).toBe('to be or not to be');
  });

  it('caps the vocabulary so a huge address book cannot stall a report', () => {
    setRedactionVocabulary(Array.from({ length: 5000 }, (_, i) => `person${i}name`));
    expect(redactionVocabularySize()).toBeLessThanOrEqual(2000);
  });

  it('clears back to mechanical rules only', () => {
    setRedactionVocabulary(['Jane']);
    clearRedactionVocabulary();
    expect(redactionVocabularySize()).toBe(0);
  });
});

// ── Non-ASCII / accented / non-Latin names ───────────────────────────────────
// The original rules were ASCII-only: the vocabulary wrapped each entry in `\b…\b`
// and the capitalization regexes started at `[A-Z]` with no `u` flag, so a name
// carrying an accent, a combining mark or a non-Latin script walked straight through
// (`for José García` used to leak the trailing `é`/`ía`, and `Владимир` was not
// touched at all). These pin the Unicode-aware forms.
//
// A combining-mark fixture built by hand so the assertion actually exercises `\p{M}`
// rather than a precomposed single codepoint: `e` + COMBINING CIRCUMFLEX + COMBINING
// TILDE spells the `ễ` of `Nguyễn`.
const NGUYEN_DECOMPOSED = 'Nguye\u0302\u0303n';
const COMBINING_MARK_RE = /[\u0300-\u036f]/;

describe('scrubText — accented and non-Latin names (capitalization heuristic)', () => {
  it('redacts an accented Latin name after a preposition, with no accented tail leaking', () => {
    const out = scrubText('no touchpoint match for José');
    expect(out).toBe('no touchpoint match for [name]');
    expect(out).not.toContain('José');
    expect(out).not.toMatch(/os[eé]/i);
  });

  it('redacts BOTH tokens of an accented full name fully (the reported leak)', () => {
    const out = scrubText('invalid address for José García');
    expect(out).toBe('invalid address for [name]');
    // The bug this fixes: the ASCII tail stopped at the accent, leaking `é`/`ía`.
    expect(out).not.toMatch(/[éí]/);
    expect(out).not.toMatch(/os|arc/i);
  });

  it('redacts a combining-mark name without leaving the combining marks behind', () => {
    const out = scrubText(`no cadence for ${NGUYEN_DECOMPOSED}`);
    expect(out).toBe('no cadence for [name]');
    expect(out).not.toMatch(COMBINING_MARK_RE);
  });

  it('redacts a Cyrillic capitalized name mid-sentence', () => {
    const out = scrubText('could not resolve circle owner Владимир in the local graph');
    expect(out).toBe('could not resolve circle owner [name] in the local graph');
    expect(out).not.toContain('Владимир');
  });

  it('redacts a French-accented name and a two-word accented run', () => {
    expect(scrubText('sync failed for François')).toBe('sync failed for [name]');
    // A capitalized run of two accented words is caught as one `[name]`.
    expect(scrubText('assistant note: José García declined')).not.toMatch(/José|García/);
  });
});

describe('setRedactionVocabulary — accented and non-Latin entries', () => {
  it('redacts accented and non-Latin vocabulary entries however they are cased', () => {
    // A CJK entry must be ≥3 characters to survive the existing length rule (`山田`
    // alone is two and is dropped by design — out of scope here), so a full given +
    // family name is used. Arabic and Cyrillic clear the length rule on their own.
    setRedactionVocabulary(['José García', 'Владимир', '山田太郎', 'محمد', NGUYEN_DECOMPOSED]);
    const out = scrubText('owner 山田太郎, resend to josé and владимир and محمد failed');
    expect(out).not.toContain('山田太郎');
    expect(out).not.toMatch(/jos[eé]/i);
    expect(out).not.toContain('владимир');
    expect(out).not.toContain('محمد');
    expect(out.match(/\[name\]/g)?.length).toBeGreaterThanOrEqual(4);

    expect(scrubText(`resend to ${NGUYEN_DECOMPOSED} now`)).toBe('resend to [name] now');
  });

  it('matches an accented/non-Latin entry only as a whole word, not inside a larger one', () => {
    setRedactionVocabulary(['José', '山田太郎']);
    // The entry is embedded inside a longer run of letters, so the whole-word boundary
    // must decline it. The embeddings are lowercase/caseless on purpose — a capitalized
    // `Josése` would be redacted by the capitalization heuristic regardless, which would
    // not prove the vocabulary boundary itself held.
    const out = scrubText('build tag josése and marker 山田太郎さん stayed');
    expect(out).toContain('josése');
    expect(out).toContain('山田太郎さん');
  });
});

describe('scrubText — ASCII behavior is unchanged by the Unicode rules', () => {
  it('still keeps technical words, ALL-CAPS codes and code-shaped tokens', () => {
    expect(scrubText('Network request failed')).toBe('Network request failed');
    expect(scrubText('Google Calendar sync failed')).toContain('Google Calendar');
    expect(scrubText('open failed: ENOENT no such file')).toContain('ENOENT');
    // A letter immediately followed by digits is a code/codec token, not a name —
    // the single-word rule's trailing boundary must still decline it (mid-sentence,
    // no preposition) exactly as the ASCII `\b` version did.
    expect(scrubText('codec H264 mismatch detected')).toContain('H264');
  });

  it('still redacts an ASCII interpolated name (no regression)', () => {
    expect(scrubText('failed for Jane Smith')).toBe('failed for [name]');
    setRedactionVocabulary(['Bob Okonkwo']);
    expect(scrubText('sort key collision: bob tied')).toContain('[name]');
  });
});

describe('scrubValue — never walks an object', () => {
  it('reports the shape of an object instead of its contents', () => {
    const person = { id: 'p1', name: 'Jane Smith', email: 'jane.smith@example.com' };
    const out = scrubValue(person);
    expect(out).toBe('(Object keys=3)');
    assertClean(out);
  });

  it('reports an array length rather than its items', () => {
    expect(scrubValue(['Jane Smith', 'Bob Okonkwo'])).toBe('(array length=2)');
  });

  it('scrubs primitives and names the exotic types', () => {
    expect(scrubValue('failed for Jane Smith')).toBe('failed for [name]');
    expect(scrubValue(4155550123)).toContain('[');
    expect(scrubValue(7)).toBe('7');
    expect(scrubValue(true)).toBe('true');
    expect(scrubValue(null)).toBe('null');
    expect(scrubValue(undefined)).toBe('undefined');
    expect(scrubValue(Symbol('s'))).toBe('(symbol)');
    expect(scrubValue(() => {})).toBe('(function)');
  });

  it('reports the shape of a thrown Error subclass without reading its fields', () => {
    class RelayError extends Error {
      constructor(readonly circleId: string) {
        super('relay failed');
      }
    }
    const out = scrubValue(new RelayError('9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70'));
    expect(out).toContain('RelayError');
    expect(out).not.toContain('9f2c8a1b');
  });
});

describe('bounds', () => {
  it('truncates a pathological string', () => {
    const out = scrubText('failed step '.repeat(500));
    expect(out.length).toBeLessThanOrEqual(513);
    expect(out.endsWith('…')).toBe(true);
  });

  it('collapses one enormous unbroken token instead of carrying it', () => {
    expect(scrubText('x'.repeat(5000))).toBe('[token]');
  });

  it('truncates a pathological URL', () => {
    const out = scrubUrl(`https://thedunbar.app/${'a'.repeat(2000)}`);
    expect(out.length).toBeLessThanOrEqual(257);
  });
});
