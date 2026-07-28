import { FIRST_NAME_TOKEN, personalize } from '@/lib/broadcast';

/**
 * A browsable, categorized library of message "starters" the user can pick to
 * prefill an outgoing text or email. Many are deliberately fill-in-the-blank —
 * they end in an ellipsis (…) so the user completes the thought in the native
 * composer (or before broadcasting). Templates may address the person by first
 * name via the shared `{firstname}` token (see `@/lib/broadcast`), which is
 * substituted per-recipient exactly like the Message-all / info-request flows.
 *
 * This module is pure data + tiny helpers (no React / no side effects) so it can
 * be imported by both the picker UI and the reach-out hook, and unit-tested on
 * its own.
 */

/** Stable category identifiers (used as React keys and in the segmented control). */
export type StarterCategoryKey =
  | 'funny'
  | 'sincere'
  | 'reconnect'
  | 'checking-in'
  | 'gratitude'
  | 'celebrate'
  | 'deep';

/** One category: a stable `key`, a human `label`, and its list of templates. */
export type StarterCategory = {
  key: StarterCategoryKey;
  label: string;
  starters: readonly string[];
};

/** The trailing character that marks a fill-in-the-blank starter. */
export const FILL_IN_THE_BLANK_MARKER = '…';

/**
 * The curated starter library, grouped by category. Templates use the shared
 * `{firstname}` token where addressing the person by name reads naturally; the
 * caller personalizes (single reach-out) or keeps the token for per-recipient
 * personalization (Message-all). Kept warm and natural — short enough to text,
 * with a few longer ones that suit email.
 */
export const CONVERSATION_STARTER_CATEGORIES: readonly StarterCategory[] = [
  {
    key: 'funny',
    label: 'Funny',
    starters: [
      `Okay ${FIRST_NAME_TOKEN}, important question: pineapple on pizza — yes or absolutely not…`,
      'Random, but you popped into my head today and now you have to deal with a text from me.',
      'I just did something that reminded me way too much of you…',
      `Hi ${FIRST_NAME_TOKEN}, on a scale of 1 to "left on read," how alive are you these days…`,
      'Consider this your official reminder that I still exist and think you rule.',
      'I have zero news to report but felt the need to bother you anyway.',
      "Petition to hang out before we're both too old to remember why we like each other…",
      `Quick poll of one: how's life actually treating you, ${FIRST_NAME_TOKEN}…`,
      'I was telling a story about you the other day and realized I miss you.',
      'Breaking news: you crossed my mind, so here we are…',
    ],
  },
  {
    key: 'sincere',
    label: 'Sincere',
    starters: [
      "I was just thinking about you and wanted to let you know you're special to me because…",
      `Hey ${FIRST_NAME_TOKEN}, no reason other than I appreciate you and wanted you to know.`,
      "You've been on my mind lately and I didn't want to let that pass without saying so…",
      "I don't tell you enough how much your friendship means to me. Lately I've been thinking about…",
      'Something I really admire about you is…',
      'I feel lucky to have you in my life, especially when…',
      "Just wanted you to know I'm always in your corner.",
      `Hi ${FIRST_NAME_TOKEN}, you make the world a little warmer, and today I'm grateful for that.`,
      "I've been meaning to tell you that the way you…",
      "You matter to me more than a text can really say, but here's a start…",
    ],
  },
  {
    key: 'reconnect',
    label: 'Reconnect',
    starters: [
      `Hey ${FIRST_NAME_TOKEN}, it's been way too long and that's on me — how have you been…`,
      'I hate that we lost touch. The last thing I remember us talking about was…',
      "You crossed my mind and I realized it's been ages. What's new with you…",
      "I know it's been a while, but I've been thinking we should catch up. Lately I've been…",
      'Long time no talk! The thing that reminded me of you was…',
      'I still think about the time we…',
      "Life got busy and I let too much slip by. I'd love to hear how you're doing with…",
      `Hi ${FIRST_NAME_TOKEN}, picking this right back up like no time has passed — tell me everything about…`,
      'I owe you a proper catch-up. Are you still…',
      "Confession: I've been meaning to message you for months. How are things with…",
    ],
  },
  {
    key: 'checking-in',
    label: 'Checking in',
    starters: [
      `Just checking in on you, ${FIRST_NAME_TOKEN} — how are you really doing…`,
      "Thinking of you today and wondering how you're holding up with…",
      'No agenda, just wanted to see how your week has been.',
      'How did that thing you were nervous about go…',
      "Been wondering how you're feeling about…",
      "Hope today's treating you kindly. What's been on your mind lately…",
      'Checking in. Last we talked you had a lot going on with…',
      `Hi ${FIRST_NAME_TOKEN}, how's your heart these days…`,
      'Just making sure you’re taking care of yourself. How are you…',
      "Wanted to see how you've been since…",
    ],
  },
  {
    key: 'gratitude',
    label: 'Gratitude',
    starters: [
      "I've been feeling grateful for you lately, especially the way you…",
      `Thank you, ${FIRST_NAME_TOKEN}. I keep thinking about how much it meant when you…`,
      "Something you did that I'm still thankful for is…",
      'I was just remembering the time you helped me with…',
      'You showed up for me when I needed it, and I’ve never forgotten it…',
      'Just a note to say thank you for always…',
      'I’m grateful our paths crossed, especially because…',
      `Hi ${FIRST_NAME_TOKEN}, you probably don't realize how much it meant when you…`,
      "Counting my blessings today and you're one of them because…",
      'Thank you for being someone I can always…',
    ],
  },
  {
    key: 'celebrate',
    label: 'Celebrate',
    starters: [
      `Congratulations, ${FIRST_NAME_TOKEN}! I'm so proud of you for…`,
      'I heard your good news and had to reach out — tell me all about…',
      "This calls for a celebration! I'm thrilled about…",
      "You did it! I've been cheering you on since…",
      `So happy for you, ${FIRST_NAME_TOKEN}. What you pulled off with…`,
      'Raising a glass to you today because…',
      "I couldn't be happier for you about…",
      'You deserve every bit of this. Watching you…',
      'Big congrats! When can we celebrate…',
      "This is such wonderful news. I'm celebrating you and…",
    ],
  },
  {
    key: 'deep',
    label: 'Deep questions',
    starters: [
      `Hi ${FIRST_NAME_TOKEN}, what's something you're proud of lately that you haven't told anyone…`,
      "What's been giving your life the most meaning these days…",
      'If nothing were holding you back, what would you be doing right now…',
      "What's something you've changed your mind about recently…",
      'When do you feel most like yourself…',
      "What's a dream you've been quietly holding onto…",
      `What's been the hardest part of this season of your life, ${FIRST_NAME_TOKEN}…`,
      'What are you most hungry to learn or try next…',
      'Who has shaped you the most, and how…',
      'What would make this year feel like a success for you…',
    ],
  },
];

/** Ordered list of category keys, handy for stable iteration in the UI/tests. */
export const STARTER_CATEGORY_KEYS: readonly StarterCategoryKey[] =
  CONVERSATION_STARTER_CATEGORIES.map((category) => category.key);

/**
 * True when a starter is fill-in-the-blank — i.e. it trails off with the ellipsis
 * marker for the user to finish the thought.
 */
export function isFillInTheBlank(starter: string): boolean {
  return starter.trimEnd().endsWith(FILL_IN_THE_BLANK_MARKER);
}

/**
 * Resolve a starter template for a specific person by substituting the
 * `{firstname}` token with their first name. Thin wrapper over the shared
 * `personalize` helper so the reach-out path stays consistent with the
 * info-request / broadcast flows. Message-all deliberately does NOT call this —
 * it keeps the raw token so each recipient is personalized at send time.
 */
export function personalizeStarter(template: string, name: string): string {
  return personalize(template, name);
}

/** Total number of starters across every category (used in tests / analytics). */
export function totalStarterCount(): number {
  return CONVERSATION_STARTER_CATEGORIES.reduce(
    (sum, category) => sum + category.starters.length,
    0,
  );
}
