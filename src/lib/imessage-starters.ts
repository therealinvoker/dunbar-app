import { FALLBACK_FIRST_NAME, FIRST_NAME_TOKEN } from '@/lib/broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  type StarterCategoryKey,
} from '@/lib/conversation-starters';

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

/** One category as serialized into the extension's JSON resource. */
export type ImessageStarterCategory = {
  key: StarterCategoryKey;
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

/**
 * Serialize the conversation-starter library into the extension resource shape.
 * Deep-copies the readonly source arrays into mutable JSON-friendly structures.
 */
export function buildImessageStartersResource(): ImessageStartersResource {
  return {
    generatedFrom: IMESSAGE_STARTERS_SOURCE,
    firstNameToken: FIRST_NAME_TOKEN,
    fallbackFirstName: FALLBACK_FIRST_NAME,
    categories: CONVERSATION_STARTER_CATEGORIES.map((category) => ({
      key: category.key,
      label: category.label,
      starters: [...category.starters],
    })),
  };
}
