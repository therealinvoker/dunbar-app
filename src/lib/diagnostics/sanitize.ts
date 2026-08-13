/**
 * THE DENYLIST — what `beforeSend` / `beforeBreadcrumb` strip out of a Sentry
 * event before the SDK is allowed to transmit it.
 *
 * This is the structural half of the privacy guarantee described in ./scrub.ts.
 * A hosted error SDK works by COLLECTION: breadcrumbs, console output, network
 * requests, request bodies, device identifiers and local scope are gathered by
 * default, and you are expected to subtract what you don't want. On a product
 * whose promise is that contacts and messages never leave the device, that
 * default is the liability — so everything below is subtracted here, in one pure
 * function, rather than trusted to SDK configuration that must be re-audited on
 * every upgrade.
 *
 * Two layers, because configuration alone is not enough:
 *
 *   1. `Sentry.init` in ./index.ts sets `sendDefaultPii: false`, drops the
 *      breadcrumb-producing integrations and sets `maxBreadcrumbs: 0`.
 *   2. This module runs anyway, on every event, and deletes the same fields by
 *      name. If a future SDK version adds a default-on integration, or an
 *      `init` option is renamed and silently ignored, layer 2 still holds.
 *
 * PURE and SDK-shaped: it takes a Sentry `Event` and returns one, with no clock,
 * randomness, network or module state, so ./sanitize.test.ts can assert the exact
 * payload that would leave the device — and, more importantly, assert that the
 * forbidden fields are absent.
 */

import type { Breadcrumb, Event, StackFrame } from '@sentry/react-native';

import { scrubText, scrubFrameLocation, scrubValue } from './scrub';

/**
 * Event fields deleted outright, whatever they contain.
 *
 * Exported so the test suite can assert their absence directly, and so a future
 * contributor who wants one of them has to consciously step around this list.
 *
 *   - `breadcrumbs`  — console, fetch/XHR, navigation and tap trails. On this app
 *                      a console breadcrumb is the single likeliest carrier of a
 *                      contact name, and a fetch breadcrumb carries relay URLs.
 *   - `request`      — URLs, headers, cookies, bodies.
 *   - `server_name`  — a device hostname is very often the owner's real name.
 *   - `extra`        — free-form, unreviewable by construction.
 *   - `modules`      — the dependency list; noise, and it fingerprints a build.
 *   - `threads`      — carries a second, unscrubbed copy of the stack.
 *   - `user_report`  — free-text the user typed.
 */
export const FORBIDDEN_EVENT_KEYS = [
  'breadcrumbs',
  'request',
  'server_name',
  'extra',
  'modules',
  'threads',
  'user_report',
] as const;

/**
 * Breadcrumb categories dropped wholesale by {@link sanitizeBreadcrumb}.
 *
 * `maxBreadcrumbs: 0` already means the SDK should never offer one; this is the
 * belt to that braces. Categories are matched by PREFIX so the whole `ui.*` and
 * `sentry.*` families are covered without enumerating them.
 */
const DROPPED_BREADCRUMB_CATEGORIES = [
  'console',
  'fetch',
  'xhr',
  'http',
  'navigation',
  'ui',
  'sentry',
  'device.event',
  'touch',
] as const;

/** Depth cap for the context walker, so a cyclic or vast context can't stall a report. */
const MAX_CONTEXT_DEPTH = 3;

/**
 * Device-context fields that identify a PERSON rather than a device class.
 *
 * `device.name` is the reason this exists: on iOS it defaults to "Jane's iPhone",
 * so the single most identifying string in a crash report arrives inside the
 * context block that otherwise holds genuinely useful triage facts (model,
 * architecture, memory). Those are kept; these are not.
 */
const IDENTIFYING_DEVICE_FIELDS = ['name', 'device_unique_identifier'] as const;

/**
 * Scrub the string leaves of an arbitrary context object.
 *
 * Contexts are the one remaining place a caller could park free-form text (via
 * `Sentry.setContext`), so every string is put through {@link scrubText}. Nested
 * objects are walked to {@link MAX_CONTEXT_DEPTH}; anything deeper is replaced by
 * its SHAPE, which is what {@link scrubValue} reports.
 */
function scrubContextValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  if (depth >= MAX_CONTEXT_DEPTH) return scrubValue(value);
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrubContextValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = scrubContextValue(inner, depth + 1);
    }
    return out;
  }
  return scrubValue(value);
}

/**
 * Scrub one stack frame.
 *
 * Frames are the most valuable thing in a report and usually the least likely to
 * carry user data — they name OUR files — so the location goes through
 * {@link scrubFrameLocation} (home directories, bundle URLs, the name
 * vocabulary, non-script filenames) rather than the message rules, which would
 * rewrite `ConversationSection.tsx` as a person. "Usually" is doing real work
 * there: Sentry parses every line of a `stack` string, so a line that is not
 * really a frame but parses like one can put an on-device file path in this
 * field. That is why `scrubFrameLocation` drops a non-script filename.
 *
 * `vars` is deleted because local variables at the throw site are, on this app,
 * frequently a person record. The source-context trio is deleted because Sentry
 * reconstructs it server-side from the uploaded source map (see
 * `docs/diagnostics.md`), so carrying it costs payload for nothing.
 */
function sanitizeFrame(frame: StackFrame): StackFrame {
  const out: StackFrame = { ...frame };
  if (typeof out.filename === 'string') out.filename = scrubFrameLocation(out.filename);
  if (typeof out.abs_path === 'string') out.abs_path = scrubFrameLocation(out.abs_path);
  if (typeof out.module === 'string') out.module = scrubFrameLocation(out.module);
  delete out.vars;
  delete out.pre_context;
  delete out.context_line;
  delete out.post_context;
  return out;
}

/**
 * Drop or scrub one breadcrumb.
 *
 * Returns `null` to drop it, which is what `beforeBreadcrumb` treats as "discard".
 * Everything whose category is a known content/network carrier goes; whatever
 * survives keeps only its category, level, type, timestamp and a scrubbed
 * message, and loses `data` entirely — `data` is where a fetch breadcrumb's URL
 * and a console breadcrumb's formatted arguments live.
 */
export function sanitizeBreadcrumb(crumb: Breadcrumb | null | undefined): Breadcrumb | null {
  if (crumb == null) return null;
  const category = typeof crumb.category === 'string' ? crumb.category.toLowerCase() : '';
  if (DROPPED_BREADCRUMB_CATEGORIES.some((dropped) => category.startsWith(dropped))) return null;
  const out: Breadcrumb = {
    ...(crumb.category === undefined ? {} : { category: crumb.category }),
    ...(crumb.level === undefined ? {} : { level: crumb.level }),
    ...(crumb.type === undefined ? {} : { type: crumb.type }),
    ...(crumb.timestamp === undefined ? {} : { timestamp: crumb.timestamp }),
  };
  if (typeof crumb.message === 'string' && crumb.message !== '') out.message = scrubText(crumb.message);
  return out;
}

/**
 * Scrub a whole Sentry event in place of the SDK's own defaults.
 *
 * `installId` is the anonymous, locally-minted id the existing PostHog events
 * already use (see `lib/analytics.ts`). It replaces whatever the SDK put on
 * `user`, and `ip_address: null` opts out of Sentry's server-side IP inference —
 * so a report is attributable to an INSTALL and to nothing else.
 *
 * Generic over the event type so it can be handed straight to `beforeSend`, which
 * requires the narrower `ErrorEvent` back. Only known `Event` fields are deleted
 * or replaced — `type` in particular is never touched — so the narrowing holds.
 */
export function sanitizeEvent<E extends Event>(event: E, installId: string | null): E {
  const out: Event = { ...event };

  for (const key of FORBIDDEN_EVENT_KEYS) {
    delete (out as Record<string, unknown>)[key];
  }

  // No identity beyond the anonymous install id, whatever the SDK collected.
  out.user = { id: installId ?? 'unknown', ip_address: null };

  // `message` is the `captureMessage` path; `logentry.params` is the interpolated
  // form (`"failed for %s", ["Jane"]`), where the arguments ARE the data — so the
  // params are dropped rather than scrubbed.
  if (typeof out.message === 'string') out.message = scrubText(out.message);
  if (out.logentry) {
    const { message } = out.logentry;
    out.logentry = typeof message === 'string' ? { message: scrubText(message) } : {};
  }

  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((value) => ({
        ...value,
        ...(typeof value.value === 'string' ? { value: scrubText(value.value) } : {}),
        ...(value.stacktrace?.frames
          ? { stacktrace: { ...value.stacktrace, frames: value.stacktrace.frames.map(sanitizeFrame) } }
          : {}),
      })),
    };
  }

  // A tag value is short and structured by convention, but nothing enforces that,
  // so each one is scrubbed like any other free-form string.
  if (out.tags) {
    const tags: Record<string, string> = {};
    for (const [key, value] of Object.entries(out.tags)) {
      tags[key] = typeof value === 'string' ? scrubText(value) : String(value);
    }
    out.tags = tags;
  }

  if (out.contexts) {
    const contexts = scrubContextValue(out.contexts) as NonNullable<Event['contexts']>;
    const device = contexts.device as Record<string, unknown> | undefined;
    if (device) {
      for (const field of IDENTIFYING_DEVICE_FIELDS) delete device[field];
    }
    out.contexts = contexts;
  }

  return out as E;
}
