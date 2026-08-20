/// <reference types="jest" />
import {
  cadenceDaysLabel,
  calendarDaysBetween,
  formatDisplayName,
  formatPhonePretty,
  formatRelative,
  isNumericOnlyName,
  isReachedOutToday,
  nameTokens,
  normalizePhone,
  personNameParts,
  phoneKey,
  prettifyLocalPartName,
  relativeDayLabel,
  toE164,
} from './format';

/** Local-time timestamp for a given calendar date + clock, so tests are deterministic. */
const at = (y: number, mo: number, d: number, h = 0, min = 0): number =>
  new Date(y, mo - 1, d, h, min, 0, 0).getTime();

describe('formatRelative', () => {
  it('should say "today" for an instant earlier on the same calendar day', () => {
    const result = formatRelative(at(2026, 7, 2, 8, 0), at(2026, 7, 2, 21, 0));

    expect(result).toBe('today');
  });

  it('should say "yesterday" for a <24h span that crosses local midnight', () => {
    const result = formatRelative(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('yesterday');
  });

  it('should count LOCAL calendar days, matching relativeDayLabel on the same instant', () => {
    // A touchpoint dated ~2.5 elapsed 24h-blocks ago but spanning 3 local dates:
    // the old daysSince-floor said "2d ago" while the card said "3 days ago".
    // Both must now agree on 3.
    const past = at(2026, 6, 29, 10, 0);
    const now = at(2026, 7, 2, 6, 0);

    const compact = formatRelative(past, now);
    const cardLabel = relativeDayLabel(past, now);

    expect(compact).toBe('3d ago');
    expect(cardLabel).toBe('3 days ago');
    expect(calendarDaysBetween(past, now)).toBe(3);
  });
});

describe('calendarDaysBetween', () => {
  it('should return 0 for two instants on the same calendar day', () => {
    const result = calendarDaysBetween(at(2026, 7, 2, 8, 0), at(2026, 7, 2, 23, 59));

    expect(result).toBe(0);
  });

  it('should return 1 for a <24h span that crosses local midnight', () => {
    const result = calendarDaysBetween(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe(1);
  });

  it('should count whole calendar days regardless of clock time', () => {
    const result = calendarDaysBetween(at(2026, 6, 30, 23, 30), at(2026, 7, 2, 0, 15));

    expect(result).toBe(2);
  });

  it('should treat an exact-midnight boundary as a full calendar day', () => {
    const result = calendarDaysBetween(at(2026, 7, 1, 0, 0), at(2026, 7, 2, 0, 0));

    expect(result).toBe(1);
  });

  it('should clamp a future timestamp to 0', () => {
    const result = calendarDaysBetween(at(2026, 7, 3, 9, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe(0);
  });
});

describe('isReachedOutToday', () => {
  it('should be true for a real contact earlier on the same calendar day', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 8, 0), true, at(2026, 7, 2, 21, 0));

    expect(result).toBe(true);
  });

  it('should be true at an exact-midnight boundary reach-out (start of today)', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 0, 0), true, at(2026, 7, 2, 9, 0));

    expect(result).toBe(true);
  });

  it('should be false for a real contact made yesterday', () => {
    const result = isReachedOutToday(at(2026, 7, 1, 20, 0), true, at(2026, 7, 2, 9, 0));

    expect(result).toBe(false);
  });

  it('should be false for a placeholder anchor added today (no real contact)', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 8, 0), false, at(2026, 7, 2, 21, 0));

    expect(result).toBe(false);
  });
});

describe('relativeDayLabel', () => {
  it('should say "today" for a contact a few minutes ago on the same day', () => {
    const result = relativeDayLabel(at(2026, 7, 2, 8, 30), at(2026, 7, 2, 8, 45));

    expect(result).toBe('today');
  });

  it('should say "yesterday" for a late-yesterday contact seen this morning (the core bug)', () => {
    const result = relativeDayLabel(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('yesterday');
  });

  it('should say "2 days ago" for a two-calendar-day gap', () => {
    const result = relativeDayLabel(at(2026, 6, 30, 12, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('2 days ago');
  });

  it('should say "yesterday" at an exact-midnight boundary', () => {
    const result = relativeDayLabel(at(2026, 7, 1, 0, 0), at(2026, 7, 2, 0, 0));

    expect(result).toBe('yesterday');
  });

  it('should clamp a future timestamp to "today"', () => {
    const result = relativeDayLabel(at(2026, 7, 3, 9, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('today');
  });
});

describe('cadenceDaysLabel', () => {
  it('should say "1 day" (singular) for a 1-day interval', () => {
    const result = cadenceDaysLabel(1);

    expect(result).toBe('1 day');
  });

  it('should normalize a weekly (7-day) interval to "7 days"', () => {
    const result = cadenceDaysLabel(7);

    expect(result).toBe('7 days');
  });

  it('should render a biweekly (14-day) interval as "14 days"', () => {
    const result = cadenceDaysLabel(14);

    expect(result).toBe('14 days');
  });

  it('should render a monthly (30-day) interval as "30 days"', () => {
    const result = cadenceDaysLabel(30);

    expect(result).toBe('30 days');
  });

  it('should render any positive interval uniformly as "N days"', () => {
    const result3 = cadenceDaysLabel(3);
    const result90 = cadenceDaysLabel(90);

    expect(result3).toBe('3 days');
    expect(result90).toBe('90 days');
  });

  it('should say "Never" for a zero or negative interval', () => {
    const resultZero = cadenceDaysLabel(0);
    const resultNegative = cadenceDaysLabel(-5);

    expect(resultZero).toBe('Never');
    expect(resultNegative).toBe('Never');
  });
});

describe('prettifyLocalPartName', () => {
  it('should split a dotted local-part into a spaced, title-cased name', () => {
    const result = prettifyLocalPartName('leah.vanidestine');

    expect(result).toBe('Leah Vanidestine');
  });

  it('should title-case each part of a dotted local-part', () => {
    const result = prettifyLocalPartName('lindsay.staniforth');

    expect(result).toBe('Lindsay Staniforth');
  });

  it('should split on an underscore separator', () => {
    const result = prettifyLocalPartName('first_last');

    expect(result).toBe('First Last');
  });

  it('should drop digits and symbols from each part', () => {
    const result = prettifyLocalPartName('john.doe2024');

    expect(result).toBe('John Doe');
  });

  it('should leave an already-spaced name unchanged', () => {
    const result = prettifyLocalPartName('Sasha Krasnov');

    expect(result).toBe('Sasha Krasnov');
  });

  it('should leave a single-word handle unchanged', () => {
    const result = prettifyLocalPartName('madonna');

    expect(result).toBe('madonna');
  });

  it('should leave a single non-splittable token unchanged', () => {
    const result = prettifyLocalPartName('noreply');

    expect(result).toBe('noreply');
  });

  it('should leave a value containing an "@" unchanged', () => {
    const result = prettifyLocalPartName('leah.vanidestine@example.com');

    expect(result).toBe('leah.vanidestine@example.com');
  });
});

describe('isNumericOnlyName', () => {
  it('should treat a bare phone number as numeric-only', () => {
    const result = isNumericOnlyName('16042395733');

    expect(result).toBe(true);
  });

  it('should treat a formatted phone number as numeric-only', () => {
    const result = isNumericOnlyName('+1 (604) 239-5733');

    expect(result).toBe(true);
  });

  it('should keep a plain name with letters', () => {
    const result = isNumericOnlyName('John');

    expect(result).toBe(false);
  });

  it('should keep a name that mixes letters and digits', () => {
    const result = isNumericOnlyName('John 2');

    expect(result).toBe(false);
  });

  it('should treat an empty string as numeric-only', () => {
    const result = isNumericOnlyName('');

    expect(result).toBe(true);
  });

  it('should treat a whitespace-only string as numeric-only', () => {
    const result = isNumericOnlyName('   ');

    expect(result).toBe(true);
  });

  it('should keep a non-latin name that has no ASCII letters', () => {
    const result = isNumericOnlyName('李伟');

    expect(result).toBe(false);
  });
});

// A name is DISPLAYED verbatim — the cleaning steps drop qualifiers, honorifics and
// punctuation, never a letter. The ASCII-only edge trim these guard against deleted the
// accented edge of a name ("Blondé" → "Blond") and erased a wholly non-Latin token,
// so a Cyrillic surname vanished from the Circles board and the detail modal.
describe('personNameParts / formatDisplayName Unicode safety', () => {
  it('should keep a trailing accent on a precomposed name', () => {
    const result = formatDisplayName('Michael Blondé');

    expect(result).toBe('Michael Blondé');
  });

  it('should keep a trailing accent written as a combining mark', () => {
    const result = formatDisplayName('Michael Blonde\u0301');

    expect(result).toBe('Michael Blonde\u0301');
  });

  it('should render the precomposed and combining spellings identically', () => {
    const precomposed = formatDisplayName('Michael Blond\u00e9');
    const combining = formatDisplayName('Michael Blonde\u0301');

    expect(precomposed.normalize('NFC')).toBe(combining.normalize('NFC'));
  });

  it('should keep a LEADING accent', () => {
    const result = formatDisplayName('Émile Zola');

    expect(result).toBe('Émile Zola');
  });

  it('should keep a Cyrillic surname beside a Latin given name', () => {
    const result = formatDisplayName('Anna Иванова');

    expect(result).toBe('Anna Иванова');
  });

  it('should keep a name written entirely in Han characters', () => {
    const result = personNameParts('小明 王');

    expect(result).toEqual(['小明', '王']);
  });

  it('should keep a one-character Han surname rather than read it as an initial', () => {
    const result = formatDisplayName('小明 王');

    expect(result).toBe('小明 王');
  });

  it('should keep an Arabic name', () => {
    const result = formatDisplayName('محمد علي');

    expect(result).toBe('محمد علي');
  });

  it('should keep Vietnamese stacked diacritics', () => {
    const result = formatDisplayName('Nguyễn Việt');

    expect(result).toBe('Nguyễn Việt');
  });

  it('should keep an astral-plane letter instead of splitting its surrogate pair', () => {
    const result = formatDisplayName('\u{1D4A5}ohn Smith');

    expect(result).toBe('\u{1D4A5}ohn Smith');
  });

  it('should reorder an accented last-first name without losing the accent', () => {
    const result = formatDisplayName('Blondé, Michael', 'first-last');

    expect(result).toBe('Michael Blondé');
  });

  it('should render an accented name last-first on request', () => {
    const result = formatDisplayName('Michael Blondé', 'last-first');

    expect(result).toBe('Blondé, Michael');
  });

  it('should still drop a trailing emoji as edge noise', () => {
    const result = formatDisplayName('Anna 🎉');

    expect(result).toBe('Anna');
  });

  it('should still drop a trailing middle initial', () => {
    const result = formatDisplayName('Jane Doe M');

    expect(result).toBe('Jane Doe');
  });

  it('should still drop a leading honorific', () => {
    const result = formatDisplayName('Dr. Tara Finnegan');

    expect(result).toBe('Tara Finnegan');
  });

  it('should still clean a comma form with a location qualifier', () => {
    const result = formatDisplayName('Finnegan, Tara @ Vancouver');

    expect(result).toBe('Tara Finnegan');
  });
});

// The match key is deliberately lossy, but it must FOLD diacritics rather than delete
// them, and must not reduce a non-Latin name to nothing (which made every such person
// invisible to duplicate detection).
describe('nameTokens Unicode folding', () => {
  it('should fold an accent so it matches the unaccented spelling', () => {
    const accented = nameTokens('José García');
    const plain = nameTokens('Jose Garcia');

    expect(accented).toEqual(plain);
  });

  it('should fold a precomposed and a combining spelling to the same key', () => {
    const precomposed = nameTokens('Michael Blond\u00e9');
    const combining = nameTokens('Michael Blonde\u0301');

    expect(precomposed).toEqual(combining);
  });

  it('should give a Cyrillic name real tokens instead of an empty key', () => {
    const result = nameTokens('Анна Иванова');

    expect(result).toEqual(['анна', 'иванова']);
  });

  it('should give a Han name real tokens instead of an empty key', () => {
    const result = nameTokens('李 雷');

    expect(result).toEqual(['李', '雷']);
  });

  it('should keep folding a comma form to order-independent lowercase tokens', () => {
    const result = nameTokens('Finnegan, Tara');

    expect(result).toEqual(['tara', 'finnegan']);
  });

  it('should still strip digits from a token', () => {
    const result = nameTokens('2Pac');

    expect(result).toEqual(['pac']);
  });
});

// Every representation of the SAME NANP number must canonicalize to one E.164
// value, key to ONE match key, and never lose a digit. The corrupt "+1415844053"
// (the friend-detail bug: a digit-short row) must round-trip untouched AND
// display with every digit visible — never a fake 3-3-3 group.
describe('phone canonicalization + display', () => {
  const NANP_VARIANTS = [
    '+1 415 844 0539',
    '+14158440539',
    '(415) 844-0539',
    '415-844-0539',
  ];

  describe('toE164', () => {
    it.each(NANP_VARIANTS)('should canonicalize NANP variant %s to +14158440539', (raw) => {
      const result = toE164(raw);

      expect(result).toBe('+14158440539');
    });

    it('should keep every digit of a "+" international number', () => {
      const result = toE164('+44 20 7946 0958');

      expect(result).toBe('+442079460958');
    });

    it('should keep every digit of another "+" international number', () => {
      const result = toE164('+91 98765 43210');

      expect(result).toBe('+919876543210');
    });

    it('should convert a "00" international prefix to "+" without dropping a national digit', () => {
      const result = toE164('0044 20 7946 0958');

      expect(result).toBe('+442079460958');
    });

    it('should drop a trailing extension from the canonical number, not a real digit', () => {
      const result = toE164('+1 415 844 0539 x123');

      expect(result).toBe('+14158440539');
    });

    it('should preserve a corrupt digit-short value untouched (never invent a digit)', () => {
      const result = toE164('+1415844053');

      expect(result).toBe('+1415844053');
    });
  });

  describe('phoneKey', () => {
    it('should derive ONE stable match key across every NANP variant', () => {
      const keys = new Set(NANP_VARIANTS.map((raw) => phoneKey(raw)));

      expect([...keys]).toEqual(['4158440539']);
    });

    it('should ignore a trailing extension so the key stays stable', () => {
      const withExt = phoneKey('+1 415 844 0539 x123');
      const withoutExt = phoneKey('+14158440539');

      expect(withExt).toBe('4158440539');
      expect(withoutExt).toBe('4158440539');
    });

    it('should key "+44" and "0044" forms of the same UK number identically', () => {
      const plus = phoneKey('+44 20 7946 0958');
      const zeros = phoneKey('0044 20 7946 0958');

      expect(plus).toBe('2079460958');
      expect(zeros).toBe('2079460958');
    });

    it('should give the corrupt row a DIFFERENT key than the correct number', () => {
      const corrupt = phoneKey('+1415844053');
      const correct = phoneKey('+14158440539');

      expect(corrupt).toBe('1415844053');
      expect(correct).toBe('4158440539');
      expect(corrupt).not.toBe(correct);
    });
  });

  describe('normalizePhone', () => {
    it('should keep the "+" and all digits', () => {
      const result = normalizePhone('+1 (415) 844-0539');

      expect(result).toBe('+14158440539');
    });

    it('should drop a trailing extension rather than merge its digits into the number', () => {
      const result = normalizePhone('+1 415 844 0539 ext. 12');

      expect(result).toBe('+14158440539');
    });
  });

  describe('formatPhonePretty', () => {
    it.each(NANP_VARIANTS)('should render NANP variant %s as +1 (415) 844-0539', (raw) => {
      const result = formatPhonePretty(toE164(raw));

      expect(result).toBe('+1 (415) 844-0539');
    });

    it('should show every digit of an international number without inventing groups', () => {
      const uk = formatPhonePretty(toE164('+44 20 7946 0958'));
      const india = formatPhonePretty(toE164('+91 98765 43210'));
      const ukFromZeros = formatPhonePretty(toE164('0044 20 7946 0958'));

      expect(uk).toBe('+442079460958');
      expect(india).toBe('+919876543210');
      expect(ukFromZeros).toBe('+442079460958');
    });

    it('should display a corrupt "+1415844053" with ALL digits visible, not a fake 3-3-3 group', () => {
      const result = formatPhonePretty('+1415844053');

      expect(result).toBe('+1415844053');
      expect(result).not.toBe('+1415 844 053');
      expect(result).not.toMatch(/\s/);
      expect(result.replace(/\D/g, '')).toBe('1415844053');
    });
  });
});
