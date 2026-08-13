import type { CircleKey } from '@/constants/theme';

export type Cadence = 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';

/**
 * Canonical field keys shared with the website backend for the "information
 * assistant" flow. These exact strings travel in the friend-update link
 * payload, the mint request, and the friend's submitted answers, so they must
 * never drift from the backend spec.
 */
export type InfoField = 'mailing_address' | 'birthday' | 'email' | 'phone';

/** Birthday value shape shared with the backend: month 1-12, day 1-31, year optional. */
export type BirthdayValue = { month: number; day: number; year: number | null };

/**
 * A friend's submitted answers as they travel back from the backend: the
 * canonical requested `InfoField`s plus always-allowed extras. `name` (the
 * friend's own display name) and `photo` (a shared-vCard avatar as a `data:`
 * URI) are deliberately NOT `InfoField`s — they are never "requested fields"
 * and must not affect the missing-fields candidate logic; they only flow
 * through to update the person on apply (`photo` is fill-empty only, so a shared
 * card never clobbers an existing avatar).
 */
export type InfoAnswers = Partial<Record<InfoField, unknown>> & { name?: unknown; photo?: unknown };

/** An outbound info request (mirrors the `info_requests` row, decoded for app use). */
export type InfoRequest = {
  id: string;
  personId: string;
  token: string;
  fields: InfoField[];
  medium: 'text' | 'email';
  /**
   * `pending`  — awaiting the friend's answer (the poll watches it);
   * `received` — the friend answered (applied + purged);
   * `dead`     — the backend has no record of the token (a legacy link minted
   *              while the desktop build was dormant, so it 404s forever). The
   *              poll marks it `dead` after a failed re-mint so it stops polling
   *              and drops out of the "Waiting on…" badge — a dead link the user
   *              must re-send.
   * `expired`  — the link's `expiresAt` has passed (aged out locally) or the
   *              backend reported it expired (410). Distinct from `dead` so we
   *              can tell "never-registered" apart from "timed out". Also retired
   *              from the poll + the "Waiting on…" badge.
   */
  status: 'pending' | 'received' | 'dead' | 'expired';
  /**
   * Whether a real send was CONFIRMED. A preview-minted row (link generated but
   * never sent) stays `false`: its token is live and the poll still watches it,
   * but the "Waiting on…" pending badge only renders when this is `true`.
   */
  sent: boolean;
  sentAt: number;
  expiresAt: number;
  receivedAt?: number;
  /** the friend's submitted answers (canonical field keys + optional `name`), once received */
  answers?: InfoAnswers;
};

export type Channel = 'text' | 'call' | 'email' | 'plan' | 'voice';

/**
 * Origin of a touchpoint row (mirrors the `touchpoints.source` column).
 *
 * The phone app writes `'seed' | 'manual' | 'calendar' | 'skip' | 'import'`. The
 * remaining values are written by the Dunbar DESKTOP self-update poll and land in
 * this table on the phone via the paired sync merge (`db-merge.ts` carries the
 * `source` verbatim): `'self-update'` is the desktop's stored source for mined
 * iMessage/WhatsApp interaction touchpoints (NB: `'imessage'`/`'whatsapp'` are the
 * deterministic-id HASH namespaces, not stored source values — see the desktop's
 * `touchpointId.js`), and `'callhistory-import'` is a mined phone-call touchpoint.
 * `'linkedin-import'` is the desktop LinkedIn archive importer's stored source — one
 * row per attributed 1:1 LinkedIn message (see `linkedinImport.js`).
 */
export type TouchpointSource =
  | 'seed'
  | 'manual'
  | 'calendar'
  | 'skip'
  | 'import'
  | 'self-update'
  | 'callhistory-import'
  | 'linkedin-import';

export type Touchpoint = {
  id: string;
  /**
   * `Skipped` is a NEUTRAL, non-engagement touchpoint written by a Today-deck
   * Skip: it only resets the rhythm anchor and is excluded from every stat,
   * rep counter, and the visible history/timeline (see `recordSkip`). `Imported`
   * is likewise NEUTRAL — it records the real last-contact/last-message date an
   * import resolved (so the timeline explains why the card reads "Last
   * connected") but bumps no rep counter and is excluded from the engagement
   * stats (see the `import` source). All other kinds are real reach-outs /
   * meet-ups. `Messaged` is written by the desktop LinkedIn importer for an
   * off-platform (LinkedIn) message — the app itself never logs it.
   */
  kind:
    | 'Texted'
    | 'Phone call'
    | 'Met up'
    | 'Voice note'
    | 'Email'
    | 'Skipped'
    | 'Imported'
    | 'Messaged';
  detail: string;
  /** Days ago since last contact, for display + sorting */
  daysAgo: number;
  whenLabel: string;
  /** where this touchpoint came from; drives source-aware labelling (e.g. Calendar meet-ups) */
  source?: TouchpointSource;
  /**
   * Raw stored `touchpoints.channel`. Widened past {@link Channel} because importers write
   * off-platform markers the app can't log itself (the LinkedIn importer writes `'linkedin'`),
   * and the timeline reads it to badge those rows. Absent when the row carries no channel.
   */
  channel?: string;
  /** free-text place for a calendar meet-up (event `location`), when known */
  location?: string;
  /** event title for a calendar meet-up (event `summary`), when known */
  title?: string;
  /** event description/notes for a calendar meet-up (event `description`), when known */
  description?: string;
};

export type Person = {
  id: string;
  name: string;
  initials: string;
  circle: CircleKey;
  cadence: Cadence;
  /** effective days between reach-outs (user override of the cadence), if set */
  intervalDays?: number;
  /** preferred channel verb, e.g. "usually texts" */
  channelLabel: string;
  /** contact details used to launch the dialer / Messages / Mail, when known */
  phone?: string;
  email?: string;
  /**
   * The photo to DISPLAY, already resolved to the best available source: the
   * inline `data:` thumbnail when the row has one, otherwise the stored
   * reference to the on-disk original. Every avatar/list/card renders this, so
   * a synced device — which received the database but none of the image files —
   * still shows real photos.
   *
   * @see photoFullUri for the full-size original behind the enlarged viewer.
   */
  photoUri?: string;
  /**
   * The full-size original as stored on the row (a `contact-avatars/…` reference
   * to this device's document directory, or an inline `data:` uri). Present only
   * for the enlarged/detail viewer, which wants real resolution rather than the
   * 96px thumbnail. Resolves to nothing on web/desktop when it names a file, so
   * that viewer must fall back to {@link photoUri}.
   */
  photoFullUri?: string;
  /** how many days since last contact */
  lastContactDays: number;
  /**
   * Raw ms timestamp of the last-contact anchor. Feeds calendar-day display
   * labels (`relativeDayLabel`) so "Today / Yesterday / N days ago" respect the
   * local calendar date rather than elapsed 24h blocks.
   */
  lastContactAt: number;
  /**
   * true when `lastContactDays` is anchored on a REAL contact date (a logged
   * touchpoint, calendar meeting, etc.); false when it's a placeholder import
   * stamp (mirrors `people.contactAnchorReal`). Drives whether the UI says
   * "Last contact Nd ago" vs "Added Nd ago".
   */
  hasRealContact: boolean;
  /**
   * Raw ms timestamp the person was added (mirrors `people.createdAt`). Drives
   * the "Added …" label for placeholder anchors — the true add date, NOT the
   * rhythm anchor, which a neutral Skip can bump forward. Optional so lightweight
   * mock/ghost Person literals don't have to supply it; the DB path always does.
   */
  createdAt?: number;
  /**
   * Raw ms timestamp the person ENTERED the intake ("New") circle (mirrors
   * `people.entered_new_at`), or undefined when never routed there. Drives the
   * intake-card "Added N days ago" label so a contact re-filed into intake reads its
   * time-in-intake, not its original import age. Only meaningful for intake-circle
   * placeholders; other cards keep using {@link createdAt}.
   */
  enteredNewAt?: number;
  /** progress toward the next reach-out, 0..1 (1 = overdue) */
  rhythmProgress: number;
  /** short status note shown as a pill on Today */
  note?: string;
  /** tone of the note pill: 'warm' (overdue) or 'calm' */
  noteTone?: 'warm' | 'calm';
  /** user-authored freeform note (imported from the contact card / edited in the detail view) */
  contactNote?: string;
  /**
   * The per-friend channel the user chose for the "Text" action — 'messages'
   * (Apple Messages / SMS) or 'whatsapp'. Undefined when not chosen yet, which
   * drives the one-time contextual chooser on the first "Text" tap.
   */
  preferredTextChannel?: 'messages' | 'whatsapp';
  /** postal/mailing address, when known (net-new, editable on the detail view) */
  mailingAddress?: string;
  /** normalized LinkedIn profile URL (e.g. `linkedin.com/in/<slug>`), when known — filled from the LinkedIn import */
  linkedinUrl?: string;
  /** birthday, when known (month 1-12, day 1-31, year optional) — surfaced + editable on the detail view */
  birthday?: BirthdayValue;
  touchpoints: Touchpoint[];
  reps: { texts: number; calls: number; inPerson: number };
  /** unified cross-source closeness score (used to rank the triage inbox) */
  score?: number;
  /** true when this person was found in the device address book (contacts connector) */
  inContacts?: boolean;
  /** true when this person has any imported message volume (messages connector) */
  hasMessages?: boolean;
  /**
   * true when this person has ≥1 calendar-sourced touchpoint (calendar connector).
   * Populated by the list query (`listPeople`) via a single grouped scan; other
   * `rowToPerson` callers leave it undefined since only the Circles list filters on it.
   */
  hasMeetings?: boolean;
  /**
   * true when this person was connected via a social network (social connector) —
   * i.e. their `people.source` is a Meta import label (instagram / messenger /
   * facebook). Derived from the person row alone, so every `rowToPerson` caller
   * populates it.
   */
  hasSocial?: boolean;
  /** true when the user permanently removed this person (defaults to false) */
  hidden?: boolean;
  /**
   * true when the contact completed an Assistant info request within the last
   * 7 days (derived from `people.infoUpdatedAt` at query time, same as the other
   * time-based fields). Drives their appearance in the "New and Updated" view
   * WITHOUT moving their stored `circle`. Undefined for `rowToPerson` callers
   * that don't need it.
   */
  recentlyUpdated?: boolean;
  /**
   * Epoch ms the contact last completed a friend-update REQUEST (mirrors
   * `people.infoRequestAnsweredAt`). Independent of `infoUpdatedAt`: only the
   * request paths (`applyInfoRequestAnswer` / `applyInfoRequestAnswerByToken`)
   * stamp it, so the desktop "Recently updated" section can list request
   * completions only. Undefined/null for callers that don't need it.
   */
  infoRequestAnsweredAt?: number | null;
};

/**
 * A single contact point (phone or email) for a person, as surfaced to the UI.
 * `isPrimary` marks the canonical value the person row holds (the one the
 * dialer / Messages / Mail actions launch); extras are additional numbers/emails
 * the friend owns. Read-only in v1 — editing multiple points is a follow-up.
 */
export type ContactPoint = {
  id: string;
  kind: 'phone' | 'email';
  /** original stored value: E.164 phone or lowercased email (for display + launch) */
  value: string;
  /** stable match key: last-10 digits for a phone, lowercased email */
  normalizedKey: string;
  isPrimary: boolean;
  /** optional user-facing label ("Work", "Mobile"), when known */
  label?: string;
};

export type NewFriend = {
  id: string;
  name: string;
  initials: string;
  meta: string;
};
