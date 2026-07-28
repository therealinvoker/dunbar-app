import { FALLBACK_FIRST_NAME, FIRST_NAME_TOKEN } from '@/lib/broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  type StarterCategoryKey,
} from '@/lib/conversation-starters';
import { buildInviteUrl, inviteMessage } from '@/lib/invite-copy';

/**
 * Build-time bridge that mirrors the conversation-starter library into a plain
 * JSON resource the native iMessage extension bundles and reads. The Swift
 * `MSMessagesAppViewController` can't import the TS module, so this pure builder
 * is the SINGLE SOURCE the generation script (`scripts/generate-imessage-starters.mjs`)
 * serializes — the starter text/categories always trace back to
 * `conversation-starters.ts`, never a hand-retyped copy that can drift.
 *
 * The extension is identity-free: it never knows the recipient, so the
 * `{firstname}` token resolves to the shared no-name fallback ("there") exactly
 * like `personalizeStarter(template, '')`. We carry the RAW templates (tokens
 * intact) plus the token + fallback word so the Swift side performs the same
 * literal, case-insensitive swap `personalize` does — keeping this file the one
 * place the copy lives.
 */

/**
 * Extension-only category key. The extension mirrors the app's shared
 * `StarterCategoryKey` categories AND appends an `'invite'` section (sourced from
 * `invite-copy.ts`) that the in-app picker deliberately does NOT surface — so the
 * key type is broadened here only, never in `conversation-starters.ts`.
 */
export type ImessageStarterCategoryKey = StarterCategoryKey | 'invite';

/** One category as serialized into the extension's JSON resource. */
export type ImessageStarterCategory = {
  key: ImessageStarterCategoryKey;
  label: string;
  /** Raw templates — the `{firstname}` token is left intact (substituted in Swift). */
  starters: string[];
};

/** The full JSON resource the extension reads at runtime. */
export type ImessageStartersResource = {
  /** Provenance breadcrumb so the generated file is self-documenting. */
  generatedFrom: string;
  /** The literal token the extension replaces (mirrors `FIRST_NAME_TOKEN`). */
  firstNameToken: string;
  /** The no-name fallback word the token resolves to (mirrors `FALLBACK_FIRST_NAME`). */
  fallbackFirstName: string;
  categories: ImessageStarterCategory[];
};

/** Path (repo-relative) of the source of truth, embedded for traceability. */
export const IMESSAGE_STARTERS_SOURCE = 'src/lib/conversation-starters.ts';

/** Stable key/label for the extension-only "Invite" section. */
export const IMESSAGE_INVITE_CATEGORY_KEY = 'invite' as const;
export const IMESSAGE_INVITE_CATEGORY_LABEL = 'Invite';

/**
 * Channel `ref` baked into the extension's invite link so shared installs can
 * later be attributed to the iMessage entry point.
 */
export const IMESSAGE_INVITE_REF = 'imessage';

/**
 * The extension-only "Invite" category. Reuses the shared invite copy from
 * `invite-copy.ts` (single source of truth) with the iMessage channel `ref`
 * baked into the link. These are complete notes (they carry the invite URL), so
 * unlike most starters they intentionally do NOT end in the fill-in-the-blank
 * ellipsis marker. Deliberately absent from the in-app picker
 * (`CONVERSATION_STARTER_CATEGORIES`).
 */
export function buildImessageInviteCategory(): ImessageStarterCategory {
  return {
    key: IMESSAGE_INVITE_CATEGORY_KEY,
    label: IMESSAGE_INVITE_CATEGORY_LABEL,
    starters: [inviteMessage(buildInviteUrl(IMESSAGE_INVITE_REF))],
  };
}

/**
 * Serialize the conversation-starter library into the extension resource shape,
 * then append the extension-only "Invite" category (§ see docs). Deep-copies the
 * readonly source arrays into mutable JSON-friendly structures.
 */
export function buildImessageStartersResource(): ImessageStartersResource {
  return {
    generatedFrom: IMESSAGE_STARTERS_SOURCE,
    firstNameToken: FIRST_NAME_TOKEN,
    fallbackFirstName: FALLBACK_FIRST_NAME,
    categories: [
      ...CONVERSATION_STARTER_CATEGORIES.map((category) => ({
        key: category.key,
        label: category.label,
        starters: [...category.starters],
      })),
      buildImessageInviteCategory(),
    ],
  };
}
