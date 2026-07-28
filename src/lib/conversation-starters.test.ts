/// <reference types="jest" />
import { FIRST_NAME_TOKEN } from './broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  FILL_IN_THE_BLANK_MARKER,
  isFillInTheBlank,
  personalizeStarter,
  STARTER_CATEGORY_KEYS,
  totalStarterCount,
} from './conversation-starters';

const EXPECTED_LABELS = [
  'Funny',
  'Sincere',
  'Reconnect',
  'Checking in',
  'Gratitude',
  'Celebrate',
  'Deep questions',
];

describe('conversation starters data', () => {
  it('should expose all seven required categories in order', () => {
    const labels = CONVERSATION_STARTER_CATEGORIES.map((category) => category.label);

    expect(labels).toEqual(EXPECTED_LABELS);
  });

  it('should keep the category keys in sync with the categories', () => {
    const keysFromCategories = CONVERSATION_STARTER_CATEGORIES.map((category) => category.key);

    expect(STARTER_CATEGORY_KEYS).toEqual(keysFromCategories);
  });

  it('should NOT include the extension-only invite category in the in-app picker', () => {
    const keys = CONVERSATION_STARTER_CATEGORIES.map((category) => category.key);

    expect(keys).not.toContain('invite');
  });

  it('should provide a healthy number of starters per category', () => {
    const counts = CONVERSATION_STARTER_CATEGORIES.map((category) => category.starters.length);

    counts.forEach((count) => {
      expect(count).toBeGreaterThanOrEqual(8);
      expect(count).toBeLessThanOrEqual(12);
    });
  });

  it('should total every starter across categories', () => {
    const total = totalStarterCount();

    const manualTotal = CONVERSATION_STARTER_CATEGORIES.reduce(
      (sum, category) => sum + category.starters.length,
      0,
    );

    expect(total).toBe(manualTotal);
    expect(total).toBeGreaterThanOrEqual(56);
  });

  it('should include many fill-in-the-blank starters marked with a trailing ellipsis', () => {
    const allStarters = CONVERSATION_STARTER_CATEGORIES.flatMap((category) => category.starters);
    const blanks = allStarters.filter((starter) => starter.endsWith(FILL_IN_THE_BLANK_MARKER));

    expect(blanks.length).toBeGreaterThan(allStarters.length / 2);
  });

  it('should lead the "proud of lately" deep question with the "Hi" greeting so it never renders "there,"', () => {
    const deep = CONVERSATION_STARTER_CATEGORIES.find((category) => category.key === 'deep');
    const proudStarter = deep?.starters.find((starter) =>
      starter.includes("proud of lately that you haven't told anyone"),
    );

    const preview = personalizeStarter(proudStarter ?? '', '');

    expect(preview).toBe("Hi there, what's something you're proud of lately that you haven't told anyone…");
  });

  it('should never lead a starter with the bare no-name fallback so none render "there …"', () => {
    const allStarters = CONVERSATION_STARTER_CATEGORIES.flatMap((category) => category.starters);

    const brokenGreetings = allStarters
      .map((starter) => personalizeStarter(starter, ''))
      .filter((preview) => /^there\b/i.test(preview));

    expect(brokenGreetings).toEqual([]);
  });

  it('should not begin any starter with the bare name token (name-leading greetings use "Hi …")', () => {
    const allStarters = CONVERSATION_STARTER_CATEGORIES.flatMap((category) => category.starters);

    const bareTokenLeads = allStarters.filter((starter) => starter.startsWith(FIRST_NAME_TOKEN));

    expect(bareTokenLeads).toEqual([]);
  });

  it('should prefix the previously ungreeted starters with "Hi [name],"', () => {
    const funny = CONVERSATION_STARTER_CATEGORIES.find((category) => category.key === 'funny');
    const scaleStarter = funny?.starters.find((starter) => starter.includes('on a scale of 1'));

    const preview = personalizeStarter(scaleStarter ?? '', 'Tara');

    expect(scaleStarter?.startsWith(`Hi ${FIRST_NAME_TOKEN},`)).toBe(true);
    expect(preview).toBe('Hi Tara, on a scale of 1 to "left on read," how alive are you these days…');
  });

  it('should not contain stray spaced-hyphen or trailing dash artifacts in any starter', () => {
    const allStarters = CONVERSATION_STARTER_CATEGORIES.flatMap((category) => category.starters);

    const withStrayDash = allStarters.filter(
      (starter) => / - /.test(starter) || /[-–—]\s*$/.test(starter.trimEnd()),
    );

    expect(withStrayDash).toEqual([]);
  });

  it('should render the "checking in" prompt as clean sentences without a stray leading dash', () => {
    const checkingIn = CONVERSATION_STARTER_CATEGORIES.find((category) => category.key === 'checking-in');
    const starter = checkingIn?.starters.find((text) => text.startsWith('Checking in'));

    expect(starter).toBe('Checking in. Last we talked you had a lot going on with…');
  });
});

describe('isFillInTheBlank', () => {
  it('should detect a trailing-ellipsis starter as fill-in-the-blank', () => {
    const result = isFillInTheBlank('Something I admire about you is…');

    expect(result).toBe(true);
  });

  it('should treat a fully punctuated starter as complete', () => {
    const result = isFillInTheBlank('No agenda, just wanted to say hi.');

    expect(result).toBe(false);
  });
});

describe('personalizeStarter', () => {
  it('should substitute the first name for the {firstname} token', () => {
    const template = `Hey ${FIRST_NAME_TOKEN}, thinking of you…`;

    const result = personalizeStarter(template, 'Tara Finnegan');

    expect(result).toBe('Hey Tara, thinking of you…');
    expect(result).not.toContain(FIRST_NAME_TOKEN);
  });

  it('should fall back to a friendly greeting when the name has no usable token', () => {
    const template = `Hi ${FIRST_NAME_TOKEN}!`;

    const result = personalizeStarter(template, '   ');

    expect(result).toBe('Hi there!');
  });

  it('should leave templates without a token untouched', () => {
    const template = 'Random, but you popped into my head today.';

    const result = personalizeStarter(template, 'Noel');

    expect(result).toBe(template);
  });
});
