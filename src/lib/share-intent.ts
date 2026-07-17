/**
 * Pure helpers for the iOS Share Sheet integration (expo-share-intent). No I/O:
 * they only reduce a raw share payload to the three things Dunbar consumes — a
 * single shared image uri, plain text, and/or a web url — and shape the values
 * routed between the `/share` modal and the Message-all composer.
 *
 * The native module + the `useShareIntent` hook live behind
 * `@/hooks/use-share-intent-routing`; keeping the extraction/mapping logic here
 * (framework-agnostic) lets it be unit-tested without the native binding.
 */
import type { ShareIntent } from 'expo-share-intent';

/** The normalized content Dunbar accepts from a share: image, text, and/or url. */
export type SharePayload = {
  /** A single shared image's local uri (activation rules cap images at 1). */
  imageUri?: string;
  /** Raw shared plain text (may itself contain a url). */
  text?: string;
  /** A web url extracted from the share (link shares). */
  webUrl?: string;
};

/** True when a payload carries anything usable to open the share modal for. */
export function hasSharePayload(payload: SharePayload): boolean {
  return !!(payload.imageUri || payload.text || payload.webUrl);
}

/**
 * Coerce an Expo Router param (which may arrive as a string, a string[], or
 * undefined) to a single non-empty string, or `undefined`. Shared by the
 * `/share` picker and the composer so both read the forwarded share params the
 * same way.
 */
export function firstParam(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first && first.length > 0 ? first : undefined;
}

/**
 * Reduce a raw expo-share-intent value to a {@link SharePayload}. Accepts only
 * the first image file (images are capped at 1 by the activation rules) and
 * ignores any non-image file defensively, so a stray file share can't smuggle
 * an unsupported attachment into the composer. Blank text/urls are dropped.
 */
export function extractSharePayload(shareIntent: ShareIntent): SharePayload {
  const payload: SharePayload = {};

  const imageFile = shareIntent.files?.find((file) => file.mimeType?.startsWith('image/'));
  if (imageFile?.path) payload.imageUri = imageFile.path;

  const text = shareIntent.text?.trim();
  if (text) payload.text = text;

  const webUrl = shareIntent.webUrl?.trim();
  if (webUrl) payload.webUrl = webUrl;

  return payload;
}

/**
 * The message body to seed the composer with from a share. Prefers the raw
 * shared text (a link share's text often already includes the url plus any note
 * the sharer typed) and falls back to the bare web url. Returns '' when there's
 * nothing to prefill (e.g. an image-only share).
 */
export function shareBodyText(payload: Pick<SharePayload, 'text' | 'webUrl'>): string {
  return payload.text?.trim() || payload.webUrl?.trim() || '';
}
