import {
  isLinkedinTouchpoint,
  linkedinNameKey,
  linkedinProfileHref,
  normalizeLinkedinUrl,
} from './linkedin';

describe('normalizeLinkedinUrl', () => {
  it('should collapse scheme, host, locale subdomain, query, fragment and trailing slash to one key', () => {
    const canonical = 'linkedin.com/in/ada-lovelace';

    const withWww = normalizeLinkedinUrl('https://www.linkedin.com/in/ada-lovelace');
    const withTrailingSlash = normalizeLinkedinUrl('http://linkedin.com/in/ada-lovelace/');
    const withLocaleAndQuery = normalizeLinkedinUrl('https://ca.linkedin.com/in/ada-lovelace?trk=abc');
    const withCaseAndFragment = normalizeLinkedinUrl('LINKEDIN.COM/IN/Ada-Lovelace#section');

    expect(withWww).toBe(canonical);
    expect(withTrailingSlash).toBe(canonical);
    expect(withLocaleAndQuery).toBe(canonical);
    expect(withCaseAndFragment).toBe(canonical);
  });

  it('should return an empty string for blank or nullish input', () => {
    const empty = normalizeLinkedinUrl('');
    const nullish = normalizeLinkedinUrl(null);

    expect(empty).toBe('');
    expect(nullish).toBe('');
  });
});

describe('linkedinProfileHref', () => {
  it('should build an https link from a bare normalized key', () => {
    const href = linkedinProfileHref('linkedin.com/in/ada');

    expect(href).toBe('https://www.linkedin.com/in/ada');
  });

  it('should pass an already-absolute url through unchanged and return empty for blank', () => {
    const absolute = linkedinProfileHref('https://www.linkedin.com/in/ada');
    const blank = linkedinProfileHref('');

    expect(absolute).toBe('https://www.linkedin.com/in/ada');
    expect(blank).toBe('');
  });
});

// `linkedinNameKey` is a CROSS-REPO CONTRACT: the desktop LinkedIn importer keys existing Dunbar
// people with its own copy and matches them against connections keyed here, so the two must produce
// byte-identical output. Drift is SILENT — records that should match simply stop matching, with no
// error — so both suites pin the algorithm against the SAME vectors: this array and
// `NAME_KEY_VECTORS` in dunbar-desktop's `test/linkedinImport.test.js`. Keep them identical: add a
// vector here, add it there. (Same arrangement as the snapshot digest's `DIGEST_VECTORS`.)
//
// Non-Latin scripts are pinned deliberately. An ASCII-only fold blanked them, so every Cyrillic,
// CJK, Arabic and Greek name keyed as '' and was invisible to name matching — and a MIXED name was
// worse than invisible, collapsing "Anna Иванова" to the bare token `anna`.
/** [name, expected key] — MUST match dunbar-desktop's `NAME_KEY_VECTORS` byte-for-byte. */
const NAME_KEY_VECTORS: [string, string][] = [
  ['', ''],
  ['   ', ''],
  ['Bob Smith', 'robert\u0000smith'],
  ['Robert Smith', 'robert\u0000smith'],
  ['José García Jr.', 'jose\u0000garcia'],
  ['Jose Garcia', 'jose\u0000garcia'],
  ['Michael Blond\u00e9', 'michael\u0000blonde'],
  ['Michael Blonde\u0301', 'michael\u0000blonde'],
  ["Erin O'Reilly", 'erin\u0000reilly'],
  ['Zoë Ångström', 'zoe\u0000angstrom'],
  ['Nguyễn Việt', 'nguyen\u0000viet'],
  ['Anna Иванова', 'anna\u0000иванова'],
  ['Анна Иванова', 'анна\u0000иванова'],
  ['Иванова', 'иванова'],
  ['李雷', '李雷'],
  ['小明 王', '小明\u0000王'],
  ['محمد علي', 'محمد\u0000علي'],
  ['Δημήτριος Παπαδόπουλος', 'δημητριος\u0000παπαδοπουλος'],
  ['Ada 👩‍💻 Lovelace', 'ada\u0000lovelace'],
  ['Fabien ROCHETTE ✅\uFE0F', 'fabien\u0000rochette'],
];

describe('linkedinNameKey', () => {
  it('should reproduce the shared cross-repo name-key vectors', () => {
    const keys = NAME_KEY_VECTORS.map(([name]) => linkedinNameKey(name));

    const expected = NAME_KEY_VECTORS.map(([, key]) => key);

    expect(keys).toEqual(expected);
  });

  it('should canonicalize a first-name nickname while keeping the last name exact', () => {
    const bob = linkedinNameKey('Bob Smith');
    const robert = linkedinNameKey('Robert Smith');

    expect(bob).toBe(robert);
  });

  it('should fold diacritics and drop suffixes', () => {
    const withSuffixAndDiacritics = linkedinNameKey('José García Jr.');
    const plain = linkedinNameKey('Jose Garcia');

    expect(withSuffixAndDiacritics).toBe(plain);
  });

  it('should keep different last names distinct and return empty for blank', () => {
    const smith = linkedinNameKey('Bob Smith');
    const jones = linkedinNameKey('Bob Jones');
    const blank = linkedinNameKey('');

    expect(smith).not.toBe(jones);
    expect(blank).toBe('');
  });

  // An empty key means "unmatchable by name". That is right for a blank name and wrong for a name
  // that is simply not written in Latin script — an ASCII-only fold emptied all of these.
  it('should give a wholly non-Latin name a real key instead of an unmatchable empty one', () => {
    const cyrillic = linkedinNameKey('Анна Иванова');
    const han = linkedinNameKey('李雷');
    const arabic = linkedinNameKey('محمد علي');

    expect(cyrillic).not.toBe('');
    expect(han).not.toBe('');
    expect(arabic).not.toBe('');
  });

  // The MIXED case was worse than empty: dropping the non-Latin surname left a one-token key that
  // collided with every unrelated person sharing the Latin given name.
  it('should not collapse a mixed-script name onto its bare Latin given name', () => {
    const mixed = linkedinNameKey('Anna Иванова');
    const bareGivenName = linkedinNameKey('Anna');

    expect(mixed).not.toBe(bareGivenName);
  });

  // Two different non-Latin people must still key apart — the fold must not flatten a whole script.
  it('should keep two different non-Latin names distinct', () => {
    const ivanova = linkedinNameKey('Анна Иванова');
    const petrova = linkedinNameKey('Анна Петрова');

    expect(ivanova).not.toBe(petrova);
  });

  // A trailing emoji leaves a variation selector behind; it must not become the "last name".
  it('should drop mark-only debris rather than key on an invisible token', () => {
    const withEmoji = linkedinNameKey('Fabien ROCHETTE ✅\uFE0F');
    const withoutEmoji = linkedinNameKey('Fabien Rochette');

    expect(withEmoji).toBe(withoutEmoji);
  });
});

describe('isLinkedinTouchpoint', () => {
  it('should match on either marker the importer writes', () => {
    const both = isLinkedinTouchpoint({ channel: 'linkedin', source: 'linkedin-import' });
    const channelOnly = isLinkedinTouchpoint({ channel: 'linkedin', source: 'manual' });
    const sourceOnly = isLinkedinTouchpoint({ channel: null, source: 'linkedin-import' });

    expect(both).toBe(true);
    expect(channelOnly).toBe(true);
    expect(sourceOnly).toBe(true);
  });

  it('should not match a touchpoint from any other source', () => {
    const calendar = isLinkedinTouchpoint({ channel: null, source: 'calendar' });
    const text = isLinkedinTouchpoint({ channel: 'text', source: 'manual' });
    const bare = isLinkedinTouchpoint({});

    expect(calendar).toBe(false);
    expect(text).toBe(false);
    expect(bare).toBe(false);
  });
});
