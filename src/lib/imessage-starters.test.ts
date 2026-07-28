/// <reference types="jest" />
import committedJson from '../../targets/imessage/ConversationStarters.json';

import { FALLBACK_FIRST_NAME, FIRST_NAME_TOKEN } from './broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  FILL_IN_THE_BLANK_MARKER,
  personalizeStarter,
  totalStarterCount,
} from './conversation-starters';
import {
  buildImessageStartersResource,
  IMESSAGE_INVITE_CATEGORY_KEY,
  IMESSAGE_INVITE_CATEGORY_LABEL,
  IMESSAGE_INVITE_REF,
  IMESSAGE_STARTERS_SOURCE,
  type ImessageStartersResource,
} from './imessage-starters';
import { buildInviteUrl, INVITE_URL, inviteMessage } from './invite-copy';

// Import the committed resource directly (resolveJsonModule) so the test is the
// consumer's view of the bundled file and needs no Node fs/path builtins.
function readCommittedResource(): ImessageStartersResource {
  return committedJson as ImessageStartersResource;
}

describe('buildImessageStartersResource', () => {
  it('should mirror every source-library category then append the extension-only invite category', () => {
    const resource = buildImessageStartersResource();

    const mappedSource = CONVERSATION_STARTER_CATEGORIES.map((category) => ({
      key: category.key,
      label: category.label,
      starters: [...category.starters],
    }));
    const inviteCategory = {
      key: IMESSAGE_INVITE_CATEGORY_KEY,
      label: IMESSAGE_INVITE_CATEGORY_LABEL,
      starters: [inviteMessage(buildInviteUrl(IMESSAGE_INVITE_REF))],
    };

    expect(resource.categories).toEqual([...mappedSource, inviteCategory]);
  });

  it('should carry the shared token and no-name fallback so Swift can substitute identically', () => {
    const resource = buildImessageStartersResource();

    expect(resource.firstNameToken).toBe(FIRST_NAME_TOKEN);
    expect(resource.fallbackFirstName).toBe(FALLBACK_FIRST_NAME);
    expect(resource.generatedFrom).toBe(IMESSAGE_STARTERS_SOURCE);
  });

  it('should total the source-library starters plus the extension-only invite starters', () => {
    const resource = buildImessageStartersResource();

    const total = resource.categories.reduce((sum, category) => sum + category.starters.length, 0);
    const invite = resource.categories.find((category) => category.key === IMESSAGE_INVITE_CATEGORY_KEY);
    const inviteCount = invite?.starters.length ?? 0;

    expect(total).toBe(totalStarterCount() + inviteCount);
  });
});

describe('extension-only invite category', () => {
  it('should expose an "Invite" category keyed "invite" that the app picker never surfaces', () => {
    const resource = buildImessageStartersResource();

    const invite = resource.categories.find((category) => category.key === IMESSAGE_INVITE_CATEGORY_KEY);
    const appKeys: string[] = CONVERSATION_STARTER_CATEGORIES.map((category) => category.key);

    expect(invite?.label).toBe('Invite');
    expect(appKeys).not.toContain(IMESSAGE_INVITE_CATEGORY_KEY);
  });

  it('should reuse the shared invite copy with the iMessage channel ref in the link', () => {
    const resource = buildImessageStartersResource();

    const invite = resource.categories.find((category) => category.key === IMESSAGE_INVITE_CATEGORY_KEY);
    const [primary] = invite?.starters ?? [];

    expect(primary).toBe(inviteMessage(buildInviteUrl(IMESSAGE_INVITE_REF)));
    expect(primary).toContain(INVITE_URL);
    expect(primary).toContain('ref=imessage');
  });

  it('should not end invite starters with the fill-in-the-blank marker', () => {
    const resource = buildImessageStartersResource();

    const invite = resource.categories.find((category) => category.key === IMESSAGE_INVITE_CATEGORY_KEY);
    const endsWithMarker = (invite?.starters ?? []).some((starter) =>
      starter.trimEnd().endsWith(FILL_IN_THE_BLANK_MARKER),
    );

    expect(endsWithMarker).toBe(false);
  });
});

describe('committed ConversationStarters.json resource', () => {
  it('should be in sync with the generator (regenerate if this fails)', () => {
    const committed = readCommittedResource();

    const generated = buildImessageStartersResource();

    expect(committed).toEqual(generated);
  });

  it('should preserve the seven source categories plus the invite category bundled into the extension', () => {
    const committed = readCommittedResource();

    const keys = committed.categories.map((category) => category.key);
    const total = committed.categories.reduce((sum, category) => sum + category.starters.length, 0);

    expect(committed.categories).toHaveLength(8);
    expect(keys).toContain(IMESSAGE_INVITE_CATEGORY_KEY);
    expect(total).toBe(71);
  });

  it('should bundle the shared invite link in the committed invite category', () => {
    const committed = readCommittedResource();

    const invite = committed.categories.find((category) => category.key === IMESSAGE_INVITE_CATEGORY_KEY);
    const [primary] = invite?.starters ?? [];

    expect(primary).toContain(INVITE_URL);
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

  it('should leave the token-free invite copy unchanged when personalized', () => {
    const invite = inviteMessage(buildInviteUrl(IMESSAGE_INVITE_REF));

    const result = personalizeStarter(invite, '');

    expect(result).toBe(invite);
  });
});
