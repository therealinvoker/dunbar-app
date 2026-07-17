/// <reference types="jest" />
import committedJson from '../../targets/imessage/ConversationStarters.json';

import { FALLBACK_FIRST_NAME, FIRST_NAME_TOKEN } from './broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  personalizeStarter,
  totalStarterCount,
} from './conversation-starters';
import {
  buildImessageStartersResource,
  IMESSAGE_STARTERS_SOURCE,
  type ImessageStartersResource,
} from './imessage-starters';

// Import the committed resource directly (resolveJsonModule) so the test is the
// consumer's view of the bundled file and needs no Node fs/path builtins.
function readCommittedResource(): ImessageStartersResource {
  return committedJson as ImessageStartersResource;
}

describe('buildImessageStartersResource', () => {
  it('should mirror every category key, label, and starter from the source library', () => {
    const resource = buildImessageStartersResource();

    const expected = CONVERSATION_STARTER_CATEGORIES.map((category) => ({
      key: category.key,
      label: category.label,
      starters: [...category.starters],
    }));

    expect(resource.categories).toEqual(expected);
  });

  it('should carry the shared token and no-name fallback so Swift can substitute identically', () => {
    const resource = buildImessageStartersResource();

    expect(resource.firstNameToken).toBe(FIRST_NAME_TOKEN);
    expect(resource.fallbackFirstName).toBe(FALLBACK_FIRST_NAME);
    expect(resource.generatedFrom).toBe(IMESSAGE_STARTERS_SOURCE);
  });

  it('should total the same starter count as the source library', () => {
    const resource = buildImessageStartersResource();

    const total = resource.categories.reduce((sum, category) => sum + category.starters.length, 0);

    expect(total).toBe(totalStarterCount());
  });
});

describe('committed ConversationStarters.json resource', () => {
  it('should be in sync with the generator (regenerate if this fails)', () => {
    const committed = readCommittedResource();

    const generated = buildImessageStartersResource();

    expect(committed).toEqual(generated);
  });

  it('should preserve the seven categories and 70 starters bundled into the extension', () => {
    const committed = readCommittedResource();

    const perCategory = committed.categories.map((category) => category.starters.length);
    const total = perCategory.reduce((sum, count) => sum + count, 0);

    expect(committed.categories).toHaveLength(7);
    expect(total).toBe(70);
  });

  it('should keep the {firstname} tokens intact in the resource (Swift substitutes at insert time)', () => {
    const committed = readCommittedResource();

    const tokenized = committed.categories
      .flatMap((category) => category.starters)
      .filter((starter) => starter.includes(FIRST_NAME_TOKEN));

    expect(tokenized.length).toBeGreaterThan(0);
  });
});

describe('fallback personalization for the identity-free extension', () => {
  it('should leave no literal {firstname} once the no-name fallback is applied to any starter', () => {
    const allStarters = CONVERSATION_STARTER_CATEGORIES.flatMap((category) => category.starters);

    const withToken = allStarters
      .map((starter) => personalizeStarter(starter, ''))
      .filter((text) => /\{firstname\}/i.test(text));

    expect(withToken).toEqual([]);
  });

  it('should substitute the token with the "there" fallback word', () => {
    const template = `Hey ${FIRST_NAME_TOKEN}, thinking of you…`;

    const result = personalizeStarter(template, '');

    expect(result).toBe('Hey there, thinking of you…');
    expect(result).not.toContain(FIRST_NAME_TOKEN);
  });
});
