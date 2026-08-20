/**
 * The denylist test. Two halves, and the second matters more:
 *
 *   1. a sanitized event still carries what makes a report diagnosable (the
 *      exception type, the code locations, the tags); and
 *   2. it carries NOTHING ELSE — asserted by serializing the whole payload and
 *      searching it for user data, and by pinning the forbidden keys.
 *
 * The fixture is a realistic Sentry event for THIS app: an error message that
 * interpolated a person's name, email and phone; a stack rooted in a developer
 * home directory and an OTA bundle URL; console and fetch breadcrumbs; a request
 * block with a relay URL carrying a circle id; a device named after its owner;
 * and local variables holding a person record. Every one of those is a leak
 * vector the SDK would collect by default.
 */

import type { Breadcrumb, Event } from '@sentry/react-native';

import { FORBIDDEN_EVENT_KEYS, sanitizeBreadcrumb, sanitizeEvent } from './sanitize';
import { clearRedactionVocabulary, setRedactionVocabulary } from './scrub';

/** Every string that must not survive, in any field, in any casing. */
const SECRETS = [
  'Jane',
  'Smith',
  'jane.smith@example.com',
  '4155550123',
  '415-555-0123',
  '9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70',
  'jane.smith',
  's3cret',
  "Jane's iPhone",
  'dinner on Thursday',
];

function assertNoSecrets(payload: unknown): void {
  const serialized = JSON.stringify(payload).toLowerCase();
  for (const secret of SECRETS) {
    expect(serialized).not.toContain(secret.toLowerCase());
  }
}

function dirtyEvent(): Event {
  return {
    event_id: 'a'.repeat(32),
    level: 'error',
    release: 'dunbar-app@1.4.16',
    dist: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
    message: 'relay push failed for Jane Smith (jane.smith@example.com, 415-555-0123)',
    user: {
      id: 'apple-account-42',
      email: 'jane.smith@example.com',
      username: 'jane.smith',
      ip_address: '203.0.113.7',
    },
    tags: { origin: 'global', circle_owner: 'Jane Smith' },
    extra: { person: { name: 'Jane Smith', phone: '4155550123' } },
    server_name: 'Jane-Smith-MacBook-Pro.local',
    modules: { 'react-native': '0.85.3' },
    request: {
      url: 'https://thedunbar.app/api/circle/9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70/members?token=s3cret',
      headers: { Cookie: 'session=s3cret' },
    },
    breadcrumbs: [
      { category: 'console', message: 'syncing Jane Smith <jane.smith@example.com>' },
      { category: 'fetch', data: { url: 'https://thedunbar.app/api/circle/9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70/ops' } },
    ],
    contexts: {
      device: { name: "Jane's iPhone", model: 'iPhone15,2', memory_size: 6_000_000_000 },
      os: { name: 'iOS', version: '18.2' },
      lastMessage: { preview: 'dinner on Thursday?' },
    },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: 'no cadence for Jane Smith (jane.smith@example.com)',
          stacktrace: {
            frames: [
              {
                filename: '/Users/jane.smith/Workspace/Dunbar/dunbar-app/src/lib/shared-circles/relay.ts',
                function: 'pushCircle',
                lineno: 88,
                colno: 11,
                in_app: true,
                vars: { person: { name: 'Jane Smith', phone: '4155550123' } },
                pre_context: ['const person = await loadPerson(id);'],
                context_line: 'throw new Error(`no cadence for ${person.name}`);',
                post_context: ['}'],
              },
              {
                filename:
                  'https://u.expo.dev/ac60ac08-22f5-4dce-bcd1-db4be6d31408/bundles/ios-abc.js?token=s3cret',
                function: 'fetchRelay',
                lineno: 1,
                colno: 1,
                in_app: false,
              },
            ],
          },
        },
      ],
    },
  };
}

afterEach(() => {
  clearRedactionVocabulary();
});

describe('sanitizeEvent — what it must never carry', () => {
  it('deletes every forbidden key', () => {
    const out = sanitizeEvent(dirtyEvent(), 'dev_abc123');
    for (const key of FORBIDDEN_EVENT_KEYS) {
      expect(out).not.toHaveProperty(key);
    }
  });

  it('leaves no user data anywhere in the whole serialized payload', () => {
    assertNoSecrets(sanitizeEvent(dirtyEvent(), 'dev_abc123'));
  });

  it('replaces any SDK-collected identity with the anonymous install id', () => {
    const out = sanitizeEvent(dirtyEvent(), 'dev_abc123');
    expect(out.user).toEqual({ id: 'dev_abc123', ip_address: null });
  });

  it('falls back to an unknown id rather than inventing one', () => {
    expect(sanitizeEvent(dirtyEvent(), null).user).toEqual({ id: 'unknown', ip_address: null });
  });

  it('scrubs the interpolated name, email and phone out of the exception value', () => {
    const out = sanitizeEvent(dirtyEvent(), 'dev_abc');
    const value = out.exception?.values?.[0]?.value ?? '';
    expect(value).toContain('[name]');
    expect(value).toContain('[email]');
    expect(value).not.toContain('Jane');
  });

  it('drops local variables and source context from every frame', () => {
    const frames = sanitizeEvent(dirtyEvent(), 'dev_abc').exception?.values?.[0]?.stacktrace?.frames ?? [];
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame).not.toHaveProperty('vars');
      expect(frame).not.toHaveProperty('pre_context');
      expect(frame).not.toHaveProperty('context_line');
      expect(frame).not.toHaveProperty('post_context');
    }
  });

  it('redacts the device name but keeps the device class', () => {
    const device = sanitizeEvent(dirtyEvent(), 'dev_abc').contexts?.device as Record<string, unknown>;
    expect(device).not.toHaveProperty('name');
    expect(device.model).toBe('iPhone15,2');
  });

  it('scrubs a free-form context a caller parked on the event', () => {
    const contexts = sanitizeEvent(dirtyEvent(), 'dev_abc').contexts as Record<
      string,
      Record<string, unknown>
    >;
    expect(contexts.lastMessage.preview).not.toContain('Thursday');
  });

  it('scrubs tag values', () => {
    const out = sanitizeEvent(dirtyEvent(), 'dev_abc');
    expect(out.tags?.origin).toBe('global');
    expect(out.tags?.circle_owner).toBe('[name]');
  });

  it('drops logentry params, where the interpolation arguments live', () => {
    const out = sanitizeEvent(
      { logentry: { message: 'failed for %s', params: ['Jane Smith'] } },
      'dev_abc',
    );
    expect(out.logentry).toEqual({ message: 'failed for %s' });
    assertNoSecrets(out);
  });

  it('applies the registered name vocabulary the heuristics would miss', () => {
    setRedactionVocabulary(['Jane Smith']);
    const out = sanitizeEvent(
      { message: 'cadence recompute skipped: jane had no touchpoints' },
      'dev_abc',
    );
    expect(out.message).toContain('[name]');
  });

  // REGRESSION PIN for the leak dunbar-desktop observed in a DELIVERED event
  // (614ff71): a frame whose location was a mail attachment reached Sentry with
  // the contact's name intact. Sentry parses every line of a `stack` string, so a
  // line that merely looks like a frame becomes one — and this app opens files
  // the user picked (a WhatsApp export, a shared `.vcf`, a photo), which are
  // named after people. Asserted on the WIRE shape, not on the scrubber, because
  // `sanitizeFrame` is the last thing that runs before transmission.
  it('never transmits a frame location naming a contact, however it got there', () => {
    const out = sanitizeEvent(
      {
        exception: {
          values: [
            {
              type: 'Error',
              value: 'import failed',
              stacktrace: {
                frames: [
                  { filename: 'app:///main.jsbundle', function: 'importChat', lineno: 1, colno: 42 },
                  {
                    filename:
                      '/var/mobile/Containers/Data/Application/9F2C/Documents/Jane Smith.vcf',
                    function: '?',
                  },
                  { filename: 'app:///WhatsApp Chat with Jane Smith.txt', function: '?' },
                ],
              },
            },
          ],
        },
      },
      'dev_abc',
    );
    const frames = out.exception?.values?.[0]?.stacktrace?.frames ?? [];
    assertNoSecrets(out);
    // The directory shape survives — "it died on something under Documents/" is
    // the diagnostic value, and it names nobody.
    expect(frames[1].filename).toBe('/var/mobile/Containers/Data/Application/9F2C/Documents/[file]');
    expect(frames[2].filename).toBe('app:///[file]');
    // …and the real frame is untouched, so the report is still symbolicable.
    expect(frames[0]).toMatchObject({ filename: 'app:///main.jsbundle', lineno: 1, colno: 42 });
  });
});

describe('sanitizeEvent — what it keeps', () => {
  it('keeps the fields a report is useless without', () => {
    const out = sanitizeEvent(dirtyEvent(), 'dev_abc');
    expect(out.event_id).toBe('a'.repeat(32));
    expect(out.level).toBe('error');
    // The release/dist pair is the source-map contract — see docs/diagnostics.md.
    expect(out.release).toBe('dunbar-app@1.4.16');
    expect(out.dist).toBe('019fd3c1-95dd-7b00-bf16-9dc1733ecde4');
    expect(out.exception?.values?.[0]?.type).toBe('TypeError');
  });

  it('keeps frame positions, which are what a source map is matched against', () => {
    const frame = sanitizeEvent(dirtyEvent(), 'dev_abc').exception?.values?.[0]?.stacktrace?.frames?.[0];
    expect(frame).toMatchObject({ function: 'pushCircle', lineno: 88, colno: 11, in_app: true });
  });

  it('keeps our own filenames readable while replacing the home directory', () => {
    const frames = sanitizeEvent(dirtyEvent(), 'dev_abc').exception?.values?.[0]?.stacktrace?.frames ?? [];
    expect(frames[0].filename).toBe(
      '/Users/[user]/Workspace/Dunbar/dunbar-app/src/lib/shared-circles/relay.ts',
    );
  });

  it('keeps the bundle host but drops the signed query string', () => {
    const frames = sanitizeEvent(dirtyEvent(), 'dev_abc').exception?.values?.[0]?.stacktrace?.frames ?? [];
    expect(frames[1].filename).toContain('https://u.expo.dev/');
    expect(frames[1].filename).not.toContain('s3cret');
  });

  /**
   * The symbolication contract, and the reason it is asserted here rather than
   * left to `scrub.test.ts`.
   *
   * A released bundle is minified Hermes bytecode, so Sentry can only name a
   * frame by pairing the bundle with its source map. The pairing key is the
   * debug ID, which the SDK reports in `debug_meta.images[]` — each image naming
   * the file it identifies in `code_file`. Sentry then matches an image to a
   * frame by comparing `code_file` against the frame's `filename`, as STRINGS.
   *
   * `beforeSend` runs after `debug_meta` is populated, so it can break that
   * match from one side only: rewrite `filename` and the frame no longer claims
   * any image, leaving it minified. That is not hypothetical — the basename rule
   * used to turn `index.android.bundle` into `[id]` (20 characters trips the
   * "long segment is an id" heuristic), so every Android frame silently lost its
   * debug image while iOS, whose `main.jsbundle` is short enough to survive, was
   * fine. Both halves are asserted below.
   */
  it('leaves the debug_meta ↔ filename pairing that symbolication matches on', () => {
    const withImages: Event = {
      debug_meta: {
        images: [
          { type: 'sourcemap', code_file: 'app:///index.android.bundle', debug_id: 'c061553a-906a-4fc6-8ae8-b2f8aacc6f24' },
          { type: 'sourcemap', code_file: 'app:///main.jsbundle', debug_id: 'd172664b-a17b-5b07-9bf9-c3e9bbd0e735' },
        ],
      },
      exception: {
        values: [
          {
            type: 'TypeError',
            stacktrace: {
              frames: [
                { filename: 'app:///index.android.bundle', lineno: 1, colno: 452710 },
                { filename: 'app:///main.jsbundle', lineno: 1, colno: 88214 },
              ],
            },
          },
        ],
      },
    };

    const out = sanitizeEvent(withImages, 'dev_abc');
    const frames = out.exception?.values?.[0]?.stacktrace?.frames ?? [];
    const images = out.debug_meta?.images ?? [];

    // The images survive with their debug IDs — without these the maps are unreachable.
    expect(images.map((image) => image.debug_id)).toEqual([
      'c061553a-906a-4fc6-8ae8-b2f8aacc6f24',
      'd172664b-a17b-5b07-9bf9-c3e9bbd0e735',
    ]);
    // And every frame still names an image, which is what makes them usable.
    const codeFiles = new Set(images.map((image) => 'code_file' in image && image.code_file));
    for (const frame of frames) expect(codeFiles).toContain(frame.filename);
  });

  it('does not throw on a minimal event', () => {
    const empty: Event = {};
    expect(() => sanitizeEvent(empty, null)).not.toThrow();
    expect(sanitizeEvent(empty, null).user).toEqual({ id: 'unknown', ip_address: null });
  });
});

describe('sanitizeBreadcrumb', () => {
  it.each(['console', 'fetch', 'xhr', 'http', 'navigation', 'ui.click', 'sentry.event', 'touch'])(
    'drops a %s breadcrumb outright',
    (category) => {
      expect(sanitizeBreadcrumb({ category, message: 'Jane Smith' })).toBeNull();
    },
  );

  it('drops a null or absent breadcrumb rather than throwing', () => {
    expect(sanitizeBreadcrumb(null)).toBeNull();
    expect(sanitizeBreadcrumb(undefined)).toBeNull();
  });

  it('scrubs the message of a breadcrumb it keeps, and drops its data', () => {
    const crumb: Breadcrumb = {
      category: 'app.lifecycle',
      level: 'info',
      message: 'resumed sync for Jane Smith',
      data: { personId: '9f2c8a1b-4d5e-4f60-9a71-2b3c4d5e6f70', phone: '4155550123' },
    };
    const out = sanitizeBreadcrumb(crumb);
    expect(out).not.toBeNull();
    expect(out?.category).toBe('app.lifecycle');
    expect(out?.message).toBe('resumed sync for [name]');
    expect(out).not.toHaveProperty('data');
    assertNoSecrets(out);
  });
});
