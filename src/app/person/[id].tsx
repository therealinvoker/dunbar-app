import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import {
  Image,
  InteractionManager,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated from 'react-native-reanimated';

import { AssistantSparkle } from '@/components/AssistantSparkle';
import { Avatar, normalizePhotoUri } from '@/components/Avatar';
import { BrandLogo } from '@/components/BrandLogo';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConversationSection } from '@/components/ConversationSection';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContactsWritebackPrompt } from '@/components/ContactsWritebackPrompt';
import { Dialog } from '@/components/Dialog';
import { FamilyMemberPicker, type FamilyMemberChoice } from '@/components/FamilyMemberPicker';
import { Grabber } from '@/components/Grabber';
import { InputDialog } from '@/components/InputDialog';
import { Pill } from '@/components/Pill';
import { PersonCirclePicker } from '@/components/PersonCirclePicker';
import { PrimaryEmailPicker } from '@/components/PrimaryEmailPicker';
import { type CircleKey, Fonts, type Palette, Radius, Spacing } from '@/constants/theme';
import { RelationshipLabelPicker } from '@/components/RelationshipLabelPicker';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { SuggestedUpdates } from '@/components/SuggestedUpdates';
import { Body, Display, Eyebrow, Muted } from '@/components/Text';
import {
  addEmail,
  addRelationship,
  addTags,
  addTouchpoint,
  contactPointKey,
  deleteRelationship,
  editEmail,
  editPhone,
  getSetting,
  hideContactWithUndo,
  linkRelationship,
  removeEmail,
  removePhone,
  removeTag,
  setBirthday,
  setCircle,
  setContactDetail,
  setMailingAddress,
  setNote,
  setPersonName,
  setPersonPhoto,
  setPrimaryEmail,
  setRelationshipBirthday,
  setSetting,
  undoHide,
  updateRelationshipType,
} from '@/data/repository';
import { useAssistant } from '@/hooks/use-assistant';
import {
  useContactPoints,
  useInfoRequestsForPerson,
  usePeople,
  usePersonStatus,
  useRelationships,
  useTags,
} from '@/hooks/use-dunbar-data';
import { useFirstRunWiggle } from '@/hooks/use-first-run-wiggle';
import { useDisplayName } from '@/hooks/use-name-order';
import {
  type PersonSharedCircleLink,
  usePersonSharedCircles,
} from '@/hooks/use-person-shared-circles';
import { useReachOut } from '@/hooks/use-reach-out';
import { useCircleColors, useColors, useThemedStyles } from '@/hooks/use-theme';
import { showUndoToast } from '@/hooks/use-undo-toast';
import { persistContactPhoto } from '@/lib/avatar-storage';
import { formatBirthday, formatBirthdayInput, parseBirthdayInput } from '@/lib/birthday-input';
import {
  autoSyncContactsWriteback,
  enableContactsWriteback,
  isContactsWritebackEnabled,
} from '@/lib/contacts-writeback-bridge';
import {
  CONTACTS_WRITEBACK_PROMPT_SEEN_KEY,
  isContactsWritebackPromptSeen,
  shouldPromptContactsWriteback,
} from '@/lib/contacts-writeback-prompt';
import { isDesktopShell } from '@/lib/desktop-shell';
import { FIELD_CHIP_LABELS, hasInfoField, INFO_FIELD_ORDER } from '@/lib/info-request';
import { formatPhonePretty, normalizeEmail, relativeDayLabel } from '@/lib/format';
import {
  isLinkedinTouchpoint,
  LINKEDIN_TOUCHPOINT_TAG,
  linkedinProfileHref,
  normalizeLinkedinUrl,
} from '@/lib/linkedin';
import { personDetailHref } from '@/lib/person-route';
import {
  groupTouchpointsByDay,
  touchpointCountLabel,
  touchpointDeepLink,
} from '@/lib/touchpoint-group';
// TEMPORARY (picker-latency diagnostic): stamps the launcher press so the picker
// can report its open/ready milestones as a delta. Remove with the diagnostic.
import { UNDO_DEBUG, notePerf, notePickerPress } from '@/lib/undo-debug';
import type { Person } from '@/data/types';

/** Diameter of the placeholder avatar shown in the enlarged photo viewer when
 *  the friend has no photo yet. */
const ENLARGED_AVATAR_SIZE = 200;

/**
 * Shared empty index for a friend with no LINKED family members — the common case. Returning one
 * stable instance (rather than a fresh `new Map()`) keeps the rows that read it memo-stable across the
 * store bumps that fire on every write anywhere in the app.
 */
const NO_LINKED_PEOPLE: ReadonlyMap<string, Person> = new Map();

/** Only breadcrumb a render that actually cost something (see the `PERF person render` probe). */
const SLOW_RENDER_MS = 8;

/** How many of the most-recent DAY GROUPS the "Recent touchpoints" list shows before the "more"
 *  toggle. A DISPLAY cap only — the full history stays in the record and is one tap away. The list is
 *  grouped by day (see `groupTouchpointsByDay`), so this caps how many distinct days are shown rather
 *  than raw rows — one busy day of 11 texts is a single "Texted · 11 messages" row, not 11 rows. */
const TOUCHPOINT_DAY_PREVIEW = 5;

/** The inline-editable text fields that get an optimistic display override on save (see
 *  `fieldOverrides` below). `mailing` keys the `mailingAddress` value. */
type OptimisticField = 'name' | 'phone' | 'email' | 'mailing';

/**
 * PURE: label for the "Recent touchpoints" show-more toggle (doubles as its accessibility label).
 * The list is grouped by day, so the toggle counts hidden DAYS: collapsed names how many more days
 * will appear so the tap is informed ("Show 3 more days"); expanded reads as a straight toggle back
 * ("Show fewer"). Mirrors the import-history expander convention.
 */
export function touchpointToggleLabel(hidden: number, expanded: boolean): string {
  if (expanded) return 'Show fewer';
  const noun = hidden === 1 ? 'day' : 'days';
  return `Show ${hidden} more ${noun}`;
}

/**
 * How many shared circles the Circle row NAMES before collapsing the rest into a "+N" pill. The
 * row is a single line shared with the label and the personal-circle pill (and only ~440px wide in
 * the desktop drawer), so naming one and counting the rest keeps it readable while still saying
 * that more exist. The picker — one tap away — is where the full list lives.
 */
export const SHARED_PILL_LIMIT = 1;

/** One shared-circle chip on the Circle row. */
export type SharedCirclePill = {
  /** the shared circle id (React key) */
  id: string;
  /** what the chip reads */
  label: string;
  /** the mapped LOCAL circle key, when there is one, so the chip can wear its ring color */
  circleKey?: string;
};

/**
 * PURE: the shared-circle chips the Circle row should render for a person, plus how many are
 * collapsed behind the "+N" overflow and the full name list for the accessibility label.
 *
 * Only LIVE pooled memberships count. A link the person isn't contributed to is not a fact about
 * them, and a circle flagged `onThisDevice: false` was never joined here — it can hold no
 * contribution at all, so it can never be a membership (the hook already forces `isMember: false`
 * for those; this guards it explicitly so the row can't render a chip for a circle whose only
 * "name" is a local label standing in for one we don't have). A blank/whitespace name falls back
 * to "Shared" so a nameless registry row degrades to the old generic badge rather than an empty
 * chip or "undefined".
 */
export function sharedCirclePills(
  links: readonly PersonSharedCircleLink[],
  limit: number = SHARED_PILL_LIMIT,
): { pills: SharedCirclePill[]; overflow: number; names: string[] } {
  const live = links.filter((link) => link.isMember && link.onThisDevice !== false);
  const named = live.map((link) => ({
    id: link.sharedCircleId,
    label: link.name.trim() || 'Shared',
    circleKey: link.localCircleKey,
  }));
  return {
    pills: named.slice(0, Math.max(0, limit)),
    overflow: Math.max(0, named.length - Math.max(0, limit)),
    names: named.map((pill) => pill.label),
  };
}

/**
 * PURE: the Circle row's accessibility label. Names the personal circle first (the row's primary
 * value), then EVERY shared pool the friend is contributed to — including the ones the visible
 * row collapses behind "+N", so a screen reader is never told less than the eye can see.
 */
export function circleRowLabel(circleLabel: string, sharedNames: readonly string[]): string {
  if (sharedNames.length === 0) return `Circle: ${circleLabel}. Tap to change.`;
  return `Circle: ${circleLabel}. Shared into ${sharedNames.join(', ')}. Tap to change.`;
}

/**
 * PURE: the case-insensitive identity key for an email address — the normalized
 * form when parseable, else a trimmed/lowercased fallback. Used to dedupe and
 * reconcile the optimistic extra-email list against the store (parallels the
 * repository's `contactPointKey`), so a just-added/edited address matches its
 * store row the instant the reactive read lands.
 */
export function emailKey(value: string): string {
  return normalizeEmail(value) ?? value.trim().toLowerCase();
}

/**
 * PURE: the intended EXTRA-email list after an inline edit — replace the row keyed
 * by `currentValue` with `nextValue`, drop blanks, and dedupe (case-insensitively)
 * against the primary and the other extras. Mirrors {@link editEmail}'s server-side
 * merge so the optimistic snapshot converges on exactly what the store will hold
 * (no stuck override when an edit collides with an address already owned).
 */
export function applyExtraEmailEdit(
  extras: readonly string[],
  currentValue: string,
  nextValue: string,
  primary: string | null | undefined,
): string[] {
  const currentKey = emailKey(currentValue);
  const trimmedNext = nextValue.trim();
  const seen = new Set<string>();
  if (primary?.trim()) seen.add(emailKey(primary));
  const out: string[] = [];
  for (const extra of extras) {
    const value = emailKey(extra) === currentKey ? trimmedNext : extra;
    if (!value.trim()) continue; // an edit-to-blank removes the row
    const key = emailKey(value);
    if (seen.has(key)) continue; // collides with the primary or another extra → merge away
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * Pick an image from the library and localize it into the persistent avatars dir,
 * returning the stored URI (or `undefined` if the user cancelled or a step failed).
 *
 * Lives at module scope, OUTSIDE `PersonDetail`, on purpose: the React Compiler's
 * HIR builder bails on `try`/`catch`/`finally` and on value blocks (optional
 * chaining, conditionals) inside them, and any such bail inside a component
 * disables memoization for the ENTIRE component. Keeping this async flow out of the
 * component body lets `PersonDetail` compile and memoize — so opening the circle
 * picker (and every other state change) no longer re-renders the whole screen.
 * Each step guards itself with `.catch()`, so this never throws.
 */
async function pickAndPersistContactPhoto(personId: string): Promise<string | undefined> {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 0.8,
  }).catch(() => null);
  const asset = res && !res.canceled ? res.assets?.[0] : undefined;
  if (!asset) return undefined;
  const persisted = await persistContactPhoto(asset.uri, personId).catch(() => undefined);
  return persisted ?? asset.uri;
}

export default function PersonDetail() {
  // eslint-disable-next-line react-hooks/purity -- diagnostic-only wall-clock read; gated OFF in production and never feeds render output
  const renderStartedAt = UNDO_DEBUG ? Date.now() : 0;
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  // `id` is the person; the optional `thread*` params are the deep-link context threaded from a
  // clicked message-search hit (CirclesBoard results → router.push), so the Conversation section can
  // zero in on the EXACT clicked thread + message. Router params arrive as strings; parse to numbers.
  const {
    id,
    threadChatId,
    threadMessageRowId,
    threadMacSeconds,
  } = useLocalSearchParams<{
    id: string;
    threadChatId?: string;
    threadMessageRowId?: string;
    threadMacSeconds?: string;
  }>();
  const router = useRouter();
  // The route this card is presented at. On desktop the friend drawer runs as a transparent
  // `/person-overlay/<id>` route fronted over the Assistant; links tapped from within it must stay on
  // the overlay route (see personDetailHref) so the shell keeps the webview lifted.
  const pathname = usePathname();
  const toFiniteNumber = (v: string | undefined): number | undefined => {
    if (v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const conversationFocus =
    threadMessageRowId != null || threadChatId != null
      ? {
          chatId: toFiniteNumber(threadChatId),
          messageRowId: toFiniteNumber(threadMessageRowId),
          macSeconds: toFiniteNumber(threadMacSeconds),
        }
      : undefined;
  const { value: person, loading: personLoading } = usePersonStatus(id);
  // The "Waiting on…" badge hinges on a CONFIRMED send (`sent`), not on preview:
  // a link that was previewed (token minted, poll watching) but never sent must
  // not read as pending. Answered rows (`status: 'received'`) still clear it.
  // Only `pending` rows show in "Waiting on…". The poll's age-out sweep flips a
  // timed-out request to `expired` (status, not time) and bumps the reactive
  // store, so an expired link drops out of this badge on the next render — the
  // same status-driven exclusion that already hides `received`/`dead` rows.
  const pendingRequests = useInfoRequestsForPerson(id).filter(
    (r) => r.status === 'pending' && r.sent,
  );
  const displayName = useDisplayName();
  // All contact points for this friend (primary phone/email + any extras stored
  // in contact_points). The primary phone/email already render as editable rows
  // below; we surface only the EXTRA numbers/emails here, read-only (v1).
  const contactPoints = useContactPoints(id);
  const extraPhones = contactPoints.filter((cp) => cp.kind === 'phone' && !cp.isPrimary);
  // Every email the friend owns (primary first, as `getContactPoints` orders
  // them). When there's more than one, the email row becomes a dropdown that
  // lets the user pick which address is the DEFAULT (primary); a lone email
  // keeps the plain inline-editable row.
  const emailPoints = contactPoints.filter((cp) => cp.kind === 'email');
  const emailAddresses = emailPoints.map((cp) => cp.value);
  const hasMultipleEmails = emailPoints.length > 1;
  // The best reachable email for a "Text" reach-out fallback: the primary
  // (`person.email`) when set, otherwise the first contact-point email. Lets a
  // phone-less friend whose only address is a SECONDARY email still route to
  // email instead of the "add a phone" prompt. `getContactPoints` lists the
  // primary email first, so `find` yields the primary when present.
  const reachOutEmail = contactPoints.find((cp) => cp.kind === 'email')?.value;
  // Family / relationships surfaced by the Assistant or added manually: show, link an existing
  // person (auto-creating the reverse row on their card), change the relationship label, set a
  // birthday, and delete (linked deletes remove the paired reverse too).
  const relationships = useRelationships(id);
  // Free-form tags (skills/experience/job title/company/interests) — added manually here or
  // populated by the LinkedIn desktop import. Rendered as removable chips + an add affordance.
  const tags = useTags(id);
  // The full people list backs the "link an existing person" search in the add flow.
  const people = usePeople();
  const { reachOut, reachOutCompose, dialog, textChannel, changeTextChannel } = useReachOut(
    person,
    undefined,
    reachOutEmail,
  );
  // The Assistant launcher: single-contact request for this person (the user
  // picks which fields to ask for). Handles the first-run explanation + the
  // name prompt before opening `/request-info`.
  const { startAssistant, dialog: assistantDialog } = useAssistant();
  // First-run "tap me" nudge on the circle badge under the name — hints it opens
  // the picker.
  const circleWiggle = useFirstRunWiggle();
  // The SHARED (pooled) circles this device belongs to + the copy-to-pool
  // contribution toggle. Folded into the circle picker below so ALL circle
  // membership — personal and shared — is managed in one place. Called with the
  // route `id` (always defined) so the hook count stays stable across the
  // loading→loaded transition (above the early `if (!person)` return).
  const { links: sharedCircleLinks, toggle: toggleSharedCircle } = usePersonSharedCircles(id);
  // The shared pools this friend is contributed to, NAMED on the Circle row so shared membership
  // is legible without opening the picker (see `sharedCirclePills`).
  const {
    pills: sharedPills,
    overflow: sharedOverflow,
    names: sharedNames,
  } = useMemo(() => sharedCirclePills(sharedCircleLinks), [sharedCircleLinks]);

  const [pickerVisible, setPickerVisible] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  // Optimistic circle selection: reflect the tapped circle immediately, before
  // the DB write + store round-trip lands, so the highlighted segment doesn't
  // lag behind the tap. `lastCircle` tracks the last authoritative value so we
  // can drop the override the moment a new store value arrives (see below).
  const [pendingCircle, setPendingCircle] = useState<CircleKey | null>(null);
  const [lastCircle, setLastCircle] = useState<CircleKey | undefined>(person?.circle);
  // Optimistic text-field edits: mirror the circle override above. On save we stash the
  // just-submitted value in `fieldOverrides` so the closed editor shows the NEW value
  // immediately — instead of a one-frame flash of the store's OLD `person.<field>` while the
  // DB write + `bumpVersion` round-trips. `lastFieldValues` snapshots the authoritative store
  // values so each override is dropped the instant a fresh store value lands for that field
  // (exactly like `lastCircle`). One coherent mechanism for name/phone/email/mailing.
  const [fieldOverrides, setFieldOverrides] = useState<Partial<Record<OptimisticField, string>>>(
    {},
  );
  const [lastFieldValues, setLastFieldValues] = useState<
    Record<OptimisticField, string | undefined>
  >({
    name: person?.name,
    phone: person?.phone ?? undefined,
    email: person?.email ?? undefined,
    mailing: person?.mailingAddress ?? undefined,
  });
  const setFieldOverride = (field: OptimisticField, value: string) =>
    setFieldOverrides((prev) => ({ ...prev, [field]: value }));
  const clearFieldOverride = (field: OptimisticField) =>
    setFieldOverrides((prev) => (prev[field] === undefined ? prev : { ...prev, [field]: undefined }));
  const [editingField, setEditingField] = useState<'phone' | 'email' | 'mailing' | null>(null);
  // The primary-email dropdown (only reachable when a friend owns >1 email).
  const [emailPickerOpen, setEmailPickerOpen] = useState(false);
  // Multi-email editing (the friend's EXTRA, non-primary addresses). `pendingExtras`
  // is the optimistic snapshot shown until the store's `contact_points` read catches
  // up (same no-flicker mechanism as the field overrides, list-shaped); `lastExtrasSig`
  // snapshots the authoritative store keys so a landed write drops the override.
  // `editingExtraKey` marks which extra row is inline-editing (by its email key);
  // `addingEmail` reveals the inline "add another email" input.
  const [pendingExtras, setPendingExtras] = useState<string[] | null>(null);
  const [lastExtrasSig, setLastExtrasSig] = useState('');
  const [editingExtraKey, setEditingExtraKey] = useState<string | null>(null);
  const [extraDraft, setExtraDraft] = useState('');
  const [addingEmail, setAddingEmail] = useState(false);
  const [addEmailDraft, setAddEmailDraft] = useState('');
  // Extra (non-primary) PHONE numbers get the exact same optimistic edit/remove
  // machinery as the extra emails above (snapshot + signature + inline-edit key).
  const [pendingExtraPhones, setPendingExtraPhones] = useState<string[] | null>(null);
  const [lastExtraPhonesSig, setLastExtraPhonesSig] = useState('');
  const [editingExtraPhoneKey, setEditingExtraPhoneKey] = useState<string | null>(null);
  const [extraPhoneDraft, setExtraPhoneDraft] = useState('');
  // Whether the Tags add affordance (input + Add button) is revealed. Gated
  // behind a "＋ Tags" link so adding a tag mirrors the email/family add flow:
  // collapsed by default (chips still show), expanded on tap.
  const [addingTag, setAddingTag] = useState(false);
  const [editingName, setEditingName] = useState(false);
  // Last (person, field, value) we fired the desktop auto write-back for. A single save often fires
  // BOTH onSubmitEditing AND onBlur (blurOnSubmit) in the same commit, and a field can be re-saved
  // unchanged — this de-dupes so ONE edit == ONE background sync. Declared with the other hooks (never
  // after an early return) so the hook order stays stable.
  const lastAutoSyncRef = useRef<string>('');
  const [editingNote, setEditingNote] = useState(false);
  const [birthdayOpen, setBirthdayOpen] = useState(false);
  const [showAllTouchpoints, setShowAllTouchpoints] = useState(false);
  // Family flows: the add-member picker, the per-row relationship-label dropdown (by row id), and
  // the per-row birthday dialog (by row id).
  const [familyAddOpen, setFamilyAddOpen] = useState(false);
  const [familyTypeEditId, setFamilyTypeEditId] = useState<string | null>(null);
  const [familyBirthdayId, setFamilyBirthdayId] = useState<string | null>(null);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  // Reflect a freshly-picked photo immediately (before any reload) by overriding
  // the stored `photoUri` for this session. `changingPhoto` guards the picker
  // against double taps while the system sheet is open.
  const [photoOverride, setPhotoOverride] = useState<string | undefined>(undefined);
  const [changingPhoto, setChangingPhoto] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [phoneDraft, setPhoneDraft] = useState('');
  const [emailDraft, setEmailDraft] = useState('');
  const [mailingDraft, setMailingDraft] = useState('');
  // First manual-edit opt-in: the write-back prompt modal (desktop only). Opened once, the FIRST time
  // the user manually edits a write-back field (name/phone/email/mailing address) on desktop.
  const [writebackPromptOpen, setWritebackPromptOpen] = useState(false);

  // Resolve a linked family member's CURRENT name/birthday/avatar from the live people list.
  // MUST stay with the other hooks (above the early `if (!person)` return): it depends only on
  // `people`, so it's safe to compute while `person` is still loading, and hoisting it keeps the
  // hook count stable across the loading→loaded transition (else React #310: "Rendered more hooks
  // than during the previous render").
  // Only the LINKED ids are ever looked up, and `people` is a fresh array on every store bump, so
  // indexing all of it rebuilt an 8,300-entry Map twice per circle pick to answer at most a handful of
  // `get`s — usually none, since most friends have no linked family. Narrowing to the ids the rows
  // actually resolve keeps the common case allocation-free and the linked case one small Map.
  const linkedFamilyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const rel of relationships) if (rel.relatedPersonId) ids.add(rel.relatedPersonId);
    return ids;
  }, [relationships]);
  const peopleById = useMemo(() => {
    if (linkedFamilyIds.size === 0) return NO_LINKED_PEOPLE;
    const out = new Map<string, Person>();
    for (const p of people) if (linkedFamilyIds.has(p.id)) out.set(p.id, p);
    return out;
  }, [people, linkedFamilyIds]);

  // Desktop web presents this route as a right-hand side panel. Wrap BOTH the
  // loading placeholder and the loaded content in the SAME `<SidePanel visible>`
  // so the drawer slides in the instant the card is clicked and then HYDRATES
  // in place once the (async, deferred) person lookup resolves — instead of the
  // panel staying invisible until the data lands, which read as a long open lag.
  // React reconciles the two returns as the same panel element (same tree
  // position + component), so the children swap without re-animating or
  // remounting. On native this is a passthrough (the SidePanel stub is null),
  // preserving the bottom-sheet behaviour unchanged.
  const presentWeb = (node: React.ReactNode) =>
    Platform.OS === 'web' ? (
      <SidePanel visible onClose={() => router.back()} label="Contact">
        {node}
      </SidePanel>
    ) : (
      node
    );

  if (!person) {
    // Distinguish "still loading" from "genuinely missing": while the async
    // lookup is in flight, show a neutral placeholder (just the sheet grabber)
    // instead of flashing "Person not found." before the person resolves. Only
    // once the query has actually resolved to nothing do we show the empty copy.
    return presentWeb(
      <Screen scroll={false}>
        <Grabber />
        {personLoading ? null : <Body>Person not found.</Body>}
      </Screen>,
    );
  }

  // When a new authoritative circle lands from the store (write succeeded, or an
  // external change), drop the optimistic override and trust the store. On a
  // successful tap the store value equals `pendingCircle`, so this clears the
  // override without any flicker. (A failed write reconciles via the `.catch`
  // in `onCirclePress`.) This render-time reset avoids a setState-in-effect.
  if (person.circle !== lastCircle) {
    setLastCircle(person.circle);
    setPendingCircle(null);
  }

  // Mirror the circle reconciliation for the edited text fields: whenever the store reflects a
  // NEW authoritative value for a field (write landed, an external change, or a navigation to a
  // different person), drop that field's optimistic override and trust the store. On a
  // successful save the store value equals the override, so this clears it with no flash back
  // to the old value. This render-time reset avoids a setState-in-effect (same as `lastCircle`).
  const authoritativeFieldValues: Record<OptimisticField, string | undefined> = {
    name: person.name,
    phone: person.phone ?? undefined,
    email: person.email ?? undefined,
    mailing: person.mailingAddress ?? undefined,
  };
  const staleOverrideFields = (Object.keys(authoritativeFieldValues) as OptimisticField[]).filter(
    (field) => authoritativeFieldValues[field] !== lastFieldValues[field],
  );
  if (staleOverrideFields.length > 0) {
    setLastFieldValues(authoritativeFieldValues);
    setFieldOverrides((prev) => {
      if (staleOverrideFields.every((field) => prev[field] === undefined)) return prev;
      const next = { ...prev };
      staleOverrideFields.forEach((field) => {
        next[field] = undefined;
      });
      return next;
    });
  }

  // The friend's EXTRA (non-primary) emails, straight from the reactive store.
  const storeExtras = emailPoints.filter((cp) => !cp.isPrimary).map((cp) => cp.value);
  // Mirror the field reconciliation for the extra-email list: whenever the store's
  // extras change (an add/edit/remove landed, an external sync, or a navigation),
  // drop the optimistic snapshot and trust the store. On a successful mutation the
  // store set equals the pending set, so this clears with no flash. Render-time
  // reset (no setState-in-effect), exactly like `lastCircle` / `lastFieldValues`.
  const storeExtrasSig = storeExtras.map(emailKey).sort().join('|');
  if (storeExtrasSig !== lastExtrasSig) {
    setLastExtrasSig(storeExtrasSig);
    if (pendingExtras !== null) setPendingExtras(null);
  }
  // What the extra-email rows render: the optimistic snapshot while a change is in
  // flight, otherwise the authoritative store extras.
  const displayedExtras = pendingExtras ?? storeExtras;

  // Same optimistic reconciliation for the friend's EXTRA phone numbers. Keyed by
  // the repository's normalized phone key so a reformat ("+1 530…" vs "530…") is
  // still recognized as the same row; falls back to the trimmed literal if the
  // number can't be parsed, so an odd value still renders and stays removable.
  const phoneRowKey = (value: string) => contactPointKey('phone', value) ?? value.trim();
  const storeExtraPhones = extraPhones.map((cp) => cp.value);
  const storeExtraPhonesSig = storeExtraPhones.map(phoneRowKey).sort().join('|');
  if (storeExtraPhonesSig !== lastExtraPhonesSig) {
    setLastExtraPhonesSig(storeExtraPhonesSig);
    if (pendingExtraPhones !== null) setPendingExtraPhones(null);
  }
  const displayedExtraPhones = pendingExtraPhones ?? storeExtraPhones;

  const circle = circleColors[person.circle] ?? { color: '#9C948A', tint: '#E3DDD2' };
  // What the circle button shows: the optimistic pick if a change is in flight,
  // otherwise the real stored circle.
  const selectedCircle = pendingCircle ?? person.circle;
  const selectedMeta = circleColors[selectedCircle] ?? { label: selectedCircle };
  // The family row whose birthday dialog is open (for prefilling the M/D input).
  const familyBirthdayRow = relationships.find((r) => r.id === familyBirthdayId);
  const familyBirthdayInitial = familyBirthdayRow
    ? formatBirthdayInput(
        familyBirthdayRow.relatedPersonId
          ? peopleById.get(familyBirthdayRow.relatedPersonId)?.birthday
          : familyBirthdayRow.birthdayMonth != null && familyBirthdayRow.birthdayDay != null
            ? {
                month: familyBirthdayRow.birthdayMonth,
                day: familyBirthdayRow.birthdayDay,
                year: familyBirthdayRow.birthdayYear ?? null,
              }
            : undefined,
      )
    : '';
  // The relationship label the type-dropdown should highlight as current.
  const familyTypeCurrent = relationships.find((r) => r.id === familyTypeEditId)?.relationship;

  // Choosing a circle from the picker moves them there. The button updates
  // optimistically the instant a new circle is picked; if the write fails we
  // snap back to the real stored value. Picking the current circle is a no-op.
  // Network is a selectable option, so moving someone back to the unsorted inbox
  // (the old "remove from circle") happens through the same picker.
  const handleSelectCircle = (key: CircleKey) => {
    setPickerVisible(false);
    if (key === selectedCircle) return;
    setPendingCircle(key);
    // Defer the write off the interaction frame. `setCircle` runs its SQLite write and its
    // synchronous `bumpVersion()` in the caller's tick, and that bump reloads the whole people
    // list (`usePeople`) + re-buckets the Circles board on the JS thread — which, run inline, would
    // queue behind (and stall) the picker's close animation for seconds. Running it after
    // interactions lets the close + the optimistic `pendingCircle` pill paint first; the reload
    // then lands and the reconciliation above drops the override. Order is preserved (FIFO), so a
    // rapid re-pick still lands last-write-wins, and the write is never cancelled, so the move
    // persists even if the user navigates away.
    InteractionManager.runAfterInteractions(() => {
      void setCircle(person.id, key).catch(() => setPendingCircle(null));
    });
  };

  const startEditNote = () => {
    setNoteDraft(person.contactNote ?? '');
    setEditingNote(true);
  };
  const saveNote = () => {
    void setNote(person.id, noteDraft);
    setEditingNote(false);
  };
  const cancelNote = () => setEditingNote(false);

  // Add the tag currently in the draft input: union it onto the person (dedupe is
  // case-insensitive in the repository) and clear the field. The reactive `useTags`
  // reflects the write immediately once the repository bumps the store; a blank draft
  // is a no-op. Manual adds carry NO source (null) — distinct from a 'linkedin' import.
  const startAddTag = () => {
    setTagDraft('');
    setAddingTag(true);
  };
  const addTagFromDraft = () => {
    const tag = tagDraft.trim();
    // Collapse the input back to the "＋ Tags" link after a commit, mirroring the
    // email/family add affordances (a blank submit just collapses, no write).
    setAddingTag(false);
    setTagDraft('');
    if (!tag) return;
    void addTags(person.id, [tag]);
  };
  const removeTagChip = (tag: string) => void removeTag(person.id, tag);

  // Every manual edit of a write-back field (name/phone/email/mailing address) on the DESKTOP offers
  // to keep the matching Mac Contacts card updated — it re-shows on each edit until the user turns
  // write-back on or taps "Don't ask again". Gated so it shows only on desktop, only while write-back
  // is OFF, and never after a deliberate "Don't ask again" (see shouldPromptContactsWriteback). Because
  // the gate keys off the LIVE enabled state, turning write-back off re-arms the prompt. Fully
  // best-effort: any failure just leaves the modal closed.
  const maybePromptContactsWriteback = async () => {
    if (!isDesktopShell()) return; // never on mobile / standalone web
    try {
      const [flag, enabled] = await Promise.all([
        getSetting(CONTACTS_WRITEBACK_PROMPT_SEEN_KEY),
        isContactsWritebackEnabled(),
      ]);
      const promptSeen = isContactsWritebackPromptSeen(flag);
      const should = shouldPromptContactsWriteback({
        isDesktop: true,
        promptSeen,
        writebackEnabled: enabled,
      });
      // Single desktop-only info log so a "prompt didn't appear" report reveals which gate blocked.
      // Log a JSON string (not an object) so the Electron appview forwards readable values
      // instead of "[object Object]".
      console.log(
        '[contacts-writeback-prompt] gate ' +
          JSON.stringify({ isDesktop: true, promptSeen, writebackEnabled: enabled }),
      );
      if (should) setWritebackPromptOpen(true);
    } catch {
      /* best-effort — a failed probe just means no prompt this time */
    }
  };

  // Enable: turn write-back on (grants Contacts permission on the desktop). This does NOT set the
  // permanent seen flag — enabling already suppresses the modal via the live `!writebackEnabled` gate,
  // and NOT persisting the flag lets the prompt re-arm if the user later disables write-back.
  // Don't-ask-again: permanently suppress WITHOUT enabling (the only path that sets the flag). Not now:
  // dismiss this instance only (the flag stays unset, so a later edit can re-offer).
  const onWritebackEnable = () => {
    setWritebackPromptOpen(false);
    void enableContactsWriteback();
  };
  const onWritebackDontAskAgain = () => {
    setWritebackPromptOpen(false);
    void setSetting(CONTACTS_WRITEBACK_PROMPT_SEEN_KEY, '1');
  };
  const onWritebackNotNow = () => setWritebackPromptOpen(false);

  const startEditName = () => {
    // Seed from the optimistic value if one is in flight (so re-opening the editor shows the
    // value on screen, not a stale store value), then drop the override while editing.
    setNameDraft(fieldOverrides.name ?? person.name);
    clearFieldOverride('name');
    setEditingName(true);
  };
  // Fire the silent desktop auto write-back once per distinct edit (see lastAutoSyncRef above).
  const fireAutoSync = (field: string, value: string) => {
    const signature = `${person.id}:${field}=${value ?? ''}`;
    if (lastAutoSyncRef.current === signature) return;
    lastAutoSyncRef.current = signature;
    // Fire-and-forget: no-op off-desktop / when write-back is off (the desktop handler gates on
    // enabled+authorized and returns immediately, so this never blocks blur, field close, or nav).
    void autoSyncContactsWriteback(person.id);
  };

  const saveName = () => {
    void setPersonName(person.id, nameDraft);
    // Show the new name immediately (dropped once the store reflects it — see reconciliation).
    setFieldOverride('name', nameDraft);
    setEditingName(false);
    void maybePromptContactsWriteback();
    // Automatic write-back: with the DB write already issued above, fire the silent desktop auto-sync
    // so the matching Mac Contacts card updates without a "Sync my edits" click.
    fireAutoSync('name', nameDraft);
  };

  const startEditField = (field: 'phone' | 'email' | 'mailing') => {
    if (editingField === field) return;
    // Seed from the optimistic value if one is in flight, then drop it while editing.
    if (field === 'phone') setPhoneDraft(fieldOverrides.phone ?? person.phone ?? '');
    else if (field === 'email') setEmailDraft(fieldOverrides.email ?? person.email ?? '');
    else setMailingDraft(fieldOverrides.mailing ?? person.mailingAddress ?? '');
    clearFieldOverride(field);
    setEditingField(field);
  };
  const saveField = (field: 'phone' | 'email' | 'mailing') => {
    const value = field === 'mailing' ? mailingDraft : field === 'phone' ? phoneDraft : emailDraft;
    if (field === 'mailing') void setMailingAddress(person.id, mailingDraft);
    else void setContactDetail(person.id, field, field === 'phone' ? phoneDraft : emailDraft);
    // Show the new value immediately (dropped once the store reflects it — see reconciliation).
    setFieldOverride(field, value);
    setEditingField((current) => (current === field ? null : current));
    void maybePromptContactsWriteback();
    // phone/email/mailing are all write-back fields, so mirror saveName: after issuing the DB write,
    // fire the silent desktop auto-sync (deduped so onSubmit+onBlur count as one edit).
    fireAutoSync(field, value);
  };

  // Pick which of the friend's emails is the DEFAULT (primary) from the dropdown.
  // Promotes it on the person row (the value the Mail action + Assistant use), then
  // mirrors the email edit's desktop write-back so the Mac Contacts card stays in
  // step. A no-op when the chosen address is already primary.
  const choosePrimaryEmail = (email: string) => {
    setEmailPickerOpen(false);
    if (email === person.email) return;
    void setPrimaryEmail(person.id, email);
    // Reflect the newly-chosen primary on the email row immediately (same override the inline
    // email edit uses), so the value doesn't flash the old primary until the store catches up.
    setFieldOverride('email', email);
    void maybePromptContactsWriteback();
    fireAutoSync('email', email);
  };

  // ── multi-email editing (the friend's EXTRA, non-primary addresses) ──
  // Each extra renders as its own inline-editable + removable row; adding another
  // email reveals an inline input. All three mutate `contact_points` through the
  // repository (never the person-row primary — that stays the picker's job) and
  // reflect optimistically via `pendingExtras` so the row updates with no flicker.
  const startEditExtra = (value: string) => {
    setExtraDraft(value);
    setEditingExtraKey(emailKey(value));
  };
  const saveExtra = (currentValue: string) => {
    const next = extraDraft.trim();
    setEditingExtraKey((key) => (key === emailKey(currentValue) ? null : key));
    if (emailKey(next) === emailKey(currentValue) && next === currentValue) return; // unchanged
    // Optimistically reflect the rename / edit-to-blank (removal) before the store lands.
    setPendingExtras(applyExtraEmailEdit(displayedExtras, currentValue, next, displayedEmail));
    void editEmail(person.id, currentValue, next);
    void maybePromptContactsWriteback();
    fireAutoSync('email', next);
  };
  const removeExtraEmail = (value: string) => {
    setPendingExtras(displayedExtras.filter((e) => emailKey(e) !== emailKey(value)));
    void removeEmail(person.id, value);
    void maybePromptContactsWriteback();
    fireAutoSync('email', '');
  };

  // ── multi-phone editing (the friend's EXTRA, non-primary numbers) ──
  // Mirrors the extra-email handlers: each extra is inline-editable (edit-to-blank
  // removes) with a "×" remove control, mutating `contact_points` through the
  // repository and reflecting optimistically via `pendingExtraPhones`.
  const startEditExtraPhone = (value: string) => {
    setExtraPhoneDraft(value);
    setEditingExtraPhoneKey(phoneRowKey(value));
  };
  const saveExtraPhone = (currentValue: string) => {
    const next = extraPhoneDraft.trim();
    setEditingExtraPhoneKey((key) => (key === phoneRowKey(currentValue) ? null : key));
    if (phoneRowKey(next) === phoneRowKey(currentValue)) return; // unchanged
    // Optimistically reflect the rename / edit-to-blank (removal) before the store lands.
    if (!next) {
      setPendingExtraPhones(
        displayedExtraPhones.filter((p) => phoneRowKey(p) !== phoneRowKey(currentValue)),
      );
    } else {
      setPendingExtraPhones(
        displayedExtraPhones.map((p) => (phoneRowKey(p) === phoneRowKey(currentValue) ? next : p)),
      );
    }
    void editPhone(person.id, currentValue, next);
    void maybePromptContactsWriteback();
    fireAutoSync('phone', next);
  };
  const removeExtraPhone = (value: string) => {
    setPendingExtraPhones(displayedExtraPhones.filter((p) => phoneRowKey(p) !== phoneRowKey(value)));
    void removePhone(person.id, value);
    void maybePromptContactsWriteback();
    fireAutoSync('phone', '');
  };
  const startAddEmail = () => {
    setAddEmailDraft('');
    setAddingEmail(true);
  };
  const saveAddEmail = () => {
    const value = addEmailDraft.trim();
    setAddingEmail(false);
    setAddEmailDraft('');
    if (!value) return;
    // Only offered once a primary exists, so a new address is always an EXTRA — reflect it
    // in the optimistic list immediately (deduped) while the DB write round-trips.
    if (displayedExtras.some((e) => emailKey(e) === emailKey(value))) return;
    if (displayedEmail && emailKey(displayedEmail) === emailKey(value)) return;
    setPendingExtras([...displayedExtras, value]);
    void addEmail(person.id, value);
    void maybePromptContactsWriteback();
    fireAutoSync('email', value);
  };

  // Birthday is structured, so it's edited through a small text dialog
  // (M/D or M/D/Y) rather than an inline field. An empty submit clears it.
  const saveBirthday = (value: string) => {
    setBirthdayOpen(false);
    const parsed = parseBirthdayInput(value);
    // Ignore unparseable input rather than clobbering a stored birthday with null.
    if (parsed) void setBirthday(person.id, parsed);
  };

  // Add a family member: LINK an existing person (repository writes the reverse row on their card)
  // or store a free-text name on this card. Either way the chosen gender-neutral label is applied.
  const addFamilyMember = (choice: FamilyMemberChoice) => {
    setFamilyAddOpen(false);
    if (choice.relatedPersonId) {
      void linkRelationship(person.id, choice.relatedPersonId, choice.relationship);
    } else {
      // A free-text member can carry an optional birthday captured during the add flow, so
      // "add a kid + their birthday" is one step (stored on the relationship row, no full person).
      void addRelationship(person.id, {
        name: choice.name,
        relationship: choice.relationship,
        birthday: choice.birthday,
        source: 'manual',
      });
    }
  };

  // Change a family row's relationship label. For a linked row this also updates the reverse.
  const changeFamilyType = (label: string) => {
    const rowId = familyTypeEditId;
    setFamilyTypeEditId(null);
    if (rowId) void updateRelationshipType(rowId, label);
  };

  // Set/clear a family member's birthday: onto the linked PERSON (so it feeds reminders) for a
  // linked row, else onto the relationship row itself. An unparseable entry is ignored.
  const saveFamilyBirthday = (value: string) => {
    const rowId = familyBirthdayId;
    setFamilyBirthdayId(null);
    const parsed = parseBirthdayInput(value);
    if (rowId && parsed) void setRelationshipBirthday(rowId, parsed);
  };

  // The photo shown in the header avatar: an in-session pick wins over the
  // stored value so a just-changed photo shows without a reload. `photoUri` is
  // already the best small source (inline thumbnail, else the on-disk file).
  const displayedPhoto = photoOverride ?? person.photoUri;

  // The enlarged viewer is the one place that wants real resolution, so it
  // prefers the full-size original over the 96px thumbnail. That file exists
  // only on the device that imported it — on a synced desktop it resolves to
  // nothing — so fall back to the thumbnail, which at least shows the person
  // rather than initials.
  const enlargedPhoto =
    normalizePhotoUri(photoOverride ?? person.photoFullUri) ?? normalizePhotoUri(displayedPhoto);

  // Optimistic display values: a pending override (just-saved value) wins over the store field
  // until the store catches up, at which point the reconciliation above drops the override.
  const displayedName = fieldOverrides.name ?? person.name;
  const displayedPhone = fieldOverrides.phone ?? person.phone;
  const displayedEmail = fieldOverrides.email ?? person.email;
  const displayedMailing = fieldOverrides.mailing ?? person.mailingAddress;

  // The "Email" section label, with the add-another affordance folded into it as a
  // small "＋" beside the word (rather than a standalone "＋ Email" row below). Only
  // shown once a primary email exists (so the new one is an extra) and while not
  // already adding. Rendered in the non-editing primary rows below; the two primary
  // branches are mutually exclusive, so reusing one element is safe.
  const emailLabelWithAdd = (
    <View style={styles.emailLabelRow}>
      <Muted style={styles.contactLabel}>Email</Muted>
      {displayedEmail && !addingEmail ? (
        <Pressable
          onPress={startAddEmail}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Add another email"
          style={styles.emailAddInline}>
          <Body style={styles.emailAddInlineText}>＋</Body>
        </Pressable>
      ) : null}
    </View>
  );

  // The friend's LinkedIn profile: an openable https link plus the bare `linkedin.com/in/<slug>`
  // key to show as the row's value. Both empty when no URL is known, which hides the row.
  const linkedinHref = linkedinProfileHref(person.linkedinUrl);
  const linkedinLabel = normalizeLinkedinUrl(person.linkedinUrl) || linkedinHref;

  // "Change photo" reuses the app's existing photo flow: the same
  // `ImagePicker.launchImageLibraryAsync` pick used by the message composers,
  // localized through `persistContactPhoto` (the helper the contact-import and
  // user-profile flows use to copy an image into the persistent avatars dir).
  const changePhoto = async () => {
    if (changingPhoto) return;
    setChangingPhoto(true);
    // The actual pick/persist runs in a module-level helper so no `try`/`catch`
    // lives in this component body — see `pickAndPersistContactPhoto` for why that
    // matters for React Compiler memoization.
    const persistedUri = await pickAndPersistContactPhoto(person.id);
    if (persistedUri) {
      // Reflect the pick immediately for this session…
      setPhotoOverride(persistedUri);
      // …and persist it to the row's `photo_uri` so the change survives a cold
      // reload (the override is session-only; the DB write is what endures).
      void setPersonPhoto(person.id, persistedUri);
    }
    setChangingPhoto(false);
  };

  // Clear the friend's photo back to initials. The session override goes to '' so
  // the header + viewer drop to initials at once (an empty string, not undefined,
  // so it wins over the stored `person.photoUri` in `displayedPhoto`), and the DB
  // column is cleared so the removal survives a reload (mirrors `changePhoto`'s
  // persistence). A Mac-Contacts photo can return on the next contacts sync — the
  // way to remove it for good is in Contacts itself.
  const removePhoto = () => {
    if (changingPhoto) return;
    setPhotoOverride('');
    void setPersonPhoto(person.id, undefined);
  };

  // Shared enlarged-photo content (image or initials + change action) — identical
  // on native and web.
  const photoViewerInner = (
    <>
      {enlargedPhoto ? (
        <Image
          source={{ uri: enlargedPhoto }}
          style={styles.photoViewerImage}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          accessibilityLabel={`Photo of ${displayName(person.name)}`}
        />
      ) : (
        <Avatar id={person.id} initials={person.initials} size={ENLARGED_AVATAR_SIZE} />
      )}
      <Pressable
        onPress={changePhoto}
        disabled={changingPhoto}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={displayedPhoto ? 'Change photo' : 'Add photo'}
        style={[styles.changePhotoBtn, changingPhoto && styles.changePhotoBtnDisabled]}>
        <Body style={styles.changePhotoText}>
          {changingPhoto ? 'Opening…' : displayedPhoto ? 'Change photo' : 'Add photo'}
        </Body>
      </Pressable>
      {displayedPhoto ? (
        <Pressable
          onPress={removePhoto}
          disabled={changingPhoto}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Remove photo"
          style={[styles.removePhotoBtn, changingPhoto && styles.changePhotoBtnDisabled]}>
          <Body style={styles.removePhotoText}>Remove photo</Body>
        </Pressable>
      ) : null}
    </>
  );

  // "Recent touchpoints", grouped by day and collapsed per kind so a busy day reads as
  // "Texted · 11 messages" instead of eleven identical rows (see `groupTouchpointsByDay`). Each row
  // deep-links to that conversation in the right app (Messages/Mail/LinkedIn) as close as the OS
  // allows — computed once here so the render stays a thin map. `desktopShell` selects the desktop
  // (`imessage:`) vs mobile (`sms:`) Messages scheme.
  const desktopShell = isDesktopShell();
  const touchpointDayGroups = groupTouchpointsByDay(person.touchpoints);
  const visibleTouchpointDays = showAllTouchpoints
    ? touchpointDayGroups
    : touchpointDayGroups.slice(0, TOUCHPOINT_DAY_PREVIEW);
  const hiddenTouchpointDays = touchpointDayGroups.length - TOUCHPOINT_DAY_PREVIEW;

  const content = (
    <Screen contentStyle={styles.content}>
      {/* Swipe-down hint: the sheet is dismissed by dragging down, so show the
          little grabber line at the top instead of a Close button. */}
      <Grabber />

      <View style={styles.header}>
        {/* Tap the avatar to open the enlarged photo viewer (which also offers
            "Change photo"). With no photo it still opens the viewer, where the
            large placeholder sits above an "Add photo" action. */}
        <Pressable
          onPress={() => setPhotoViewerOpen(true)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={displayedPhoto ? 'View photo' : 'Add photo'}>
          <Avatar id={person.id} initials={person.initials} photoUri={displayedPhoto} size={56} />
        </Pressable>
        <View style={styles.headerText}>
          {editingName ? (
            <TextInput
              value={nameDraft}
              onChangeText={setNameDraft}
              onBlur={saveName}
              onSubmitEditing={saveName}
              blurOnSubmit
              autoFocus
              autoCapitalize="words"
              placeholder="Name"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Name"
              style={styles.nameInput}
            />
          ) : (
            <Pressable
              onPress={startEditName}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Edit name">
              <Display style={styles.name}>{displayName(displayedName)}</Display>
            </Pressable>
          )}
        </View>
      </View>

      {/* TEXT-BACK review surface: proposed field updates a friend texted back,
          each Accept applying through the same non-destructive repository seam as
          the website poll. Renders nothing when there are no pending suggestions. */}
      <SuggestedUpdates person={person} />

      <Card padded={false} style={styles.contactCard}>
        {/* Circle leads the contact card as a plain labelled row (label left, value right —
            exactly like Phone/Email/Address below) and doubles as the picker launcher: tapping it
            opens the one place ALL circle membership is managed, personal and shared. It wiggles
            once on first runs to hint it's tappable, and reflects the optimistic pick instantly
            (selectedMeta) while a change is in flight. The value keeps the ring-coloured Pill —
            the app's established way of naming a circle — preceded by a NAMED, outlined pill per
            shared pool this friend is contributed to ("VCs" rather than a generic "Shared"), so
            the row says which pool, not merely that one exists. Outlined vs filled keeps the two
            kinds apart at a glance even when a shared pool wears its own circle's colour. */}
        <Animated.View style={circleWiggle}>
          <Pressable
            style={styles.contactRow}
            onPress={() => {
              notePickerPress(pickerVisible);
              setPickerVisible(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={circleRowLabel(selectedMeta.label, sharedNames)}>
            <Muted style={styles.contactLabel}>Circle</Muted>
            <View style={styles.circleValueWrap}>
              {sharedPills.map((pill) => (
                <Pill
                  key={pill.id}
                  label={pill.label}
                  outline
                  color={pill.circleKey ? circleColors[pill.circleKey]?.color : undefined}
                  tone="calm"
                />
              ))}
              {/* The rest are counted, not named — the picker lists them all. */}
              {sharedOverflow > 0 ? <Pill label={`+${sharedOverflow}`} outline tone="calm" /> : null}
              <Pill
                label={selectedMeta.label}
                color={circleColors[selectedCircle]?.color ?? circle.color}
              />
            </View>
          </Pressable>
        </Animated.View>
        <Pressable
          style={[styles.contactRow, styles.contactDivider]}
          onPress={() => startEditField('phone')}
          accessibilityRole="button"
          accessibilityLabel={displayedPhone ? 'Edit phone' : 'Add phone'}>
          <Muted style={styles.contactLabel}>Phone</Muted>
          {editingField === 'phone' ? (
            <TextInput
              value={phoneDraft}
              onChangeText={setPhoneDraft}
              onBlur={() => saveField('phone')}
              onSubmitEditing={() => saveField('phone')}
              blurOnSubmit
              autoFocus
              keyboardType="phone-pad"
              placeholder="Add phone"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Phone"
              style={styles.contactInput}
            />
          ) : displayedPhone ? (
            <Body style={styles.contactValue} numberOfLines={1}>
              {formatPhonePretty(displayedPhone)}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add phone</Body>
          )}
        </Pressable>
        {/* Extra numbers: each its own inline-editable + removable row (tap to edit,
            edit-to-blank or "×" removes), mirroring the extra-email rows. The primary
            above launches the dialer; these surface the rest. Optimistic via
            `displayedExtraPhones`. */}
        {displayedExtraPhones.map((phone) =>
          editingExtraPhoneKey === phoneRowKey(phone) ? (
            <View key={phoneRowKey(phone)} style={[styles.contactRow, styles.contactDivider]}>
              <Muted style={styles.contactLabel}>Phone</Muted>
              <TextInput
                value={extraPhoneDraft}
                onChangeText={setExtraPhoneDraft}
                onBlur={() => saveExtraPhone(phone)}
                onSubmitEditing={() => saveExtraPhone(phone)}
                blurOnSubmit
                autoFocus
                keyboardType="phone-pad"
                placeholder="Phone"
                placeholderTextColor={c.faintest}
                accessibilityLabel={`Edit phone ${phone}`}
                style={styles.contactInput}
              />
            </View>
          ) : (
            <View key={phoneRowKey(phone)} style={[styles.contactRow, styles.contactDivider]}>
              <Muted style={styles.contactLabel}>Phone</Muted>
              <View style={styles.emailValueWrap}>
                <Pressable
                  onPress={() => startEditExtraPhone(phone)}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit phone ${phone}`}
                  style={styles.emailValueEdit}>
                  <Body style={styles.contactValue} numberOfLines={1}>
                    {formatPhonePretty(phone)}
                  </Body>
                </Pressable>
                <Pressable
                  onPress={() => removeExtraPhone(phone)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove phone ${phone}`}
                  style={styles.emailRemove}>
                  <Body style={styles.emailRemoveText}>×</Body>
                </Pressable>
              </View>
            </View>
          ),
        )}
        {/* PRIMARY email row (the address `people.email` holds — the Mail action's
            target). Editing in flight shows the input; a lone email keeps the plain
            tap-to-edit row; with several emails the value stays inline-editable and
            a caret opens the primary-email picker. */}
        {editingField === 'email' ? (
          <View style={[styles.contactRow, styles.contactDivider]}>
            <Muted style={styles.contactLabel}>Email</Muted>
            <TextInput
              value={emailDraft}
              onChangeText={setEmailDraft}
              onBlur={() => saveField('email')}
              onSubmitEditing={() => saveField('email')}
              blurOnSubmit
              autoFocus
              keyboardType="email-address"
              autoCapitalize="none"
              placeholder="Add email"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Email"
              style={styles.contactInput}
            />
          </View>
        ) : hasMultipleEmails ? (
          <View style={[styles.contactRow, styles.contactDivider]}>
            {emailLabelWithAdd}
            <View style={styles.emailValueWrap}>
              <Pressable
                onPress={() => startEditField('email')}
                accessibilityRole="button"
                accessibilityLabel="Edit email"
                style={styles.emailValueEdit}>
                <Body style={styles.contactValue} numberOfLines={1}>
                  {displayedEmail}
                </Body>
              </Pressable>
              <Pressable
                onPress={() => setEmailPickerOpen(true)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityState={{ expanded: emailPickerOpen }}
                accessibilityHint="Opens a list to choose your primary email"
                accessibilityLabel={`Primary email, ${displayedEmail ?? 'none'}. Choose from ${emailPoints.length} emails`}>
                <Body style={styles.emailCaret}>⌄</Body>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            style={[styles.contactRow, styles.contactDivider]}
            onPress={() => startEditField('email')}
            accessibilityRole="button"
            accessibilityLabel={displayedEmail ? 'Edit email' : 'Add email'}>
            {emailLabelWithAdd}
            <View style={styles.emailValueWrap}>
              {displayedEmail ? (
                <Body style={styles.contactValue} numberOfLines={1}>
                  {displayedEmail}
                </Body>
              ) : (
                <Body style={styles.contactPlaceholder}>Add email</Body>
              )}
            </View>
          </Pressable>
        )}
        {/* EXTRA emails: every non-primary address the friend owns, each its own
            inline-editable + removable row. Editing to blank removes it; the picker
            above chooses which address is primary. Optimistic via `displayedExtras`. */}
        {displayedExtras.map((email) =>
          editingExtraKey === emailKey(email) ? (
            <View key={emailKey(email)} style={[styles.contactRow, styles.contactDivider]}>
              <Muted style={styles.contactLabel}>Email</Muted>
              <TextInput
                value={extraDraft}
                onChangeText={setExtraDraft}
                onBlur={() => saveExtra(email)}
                onSubmitEditing={() => saveExtra(email)}
                blurOnSubmit
                autoFocus
                keyboardType="email-address"
                autoCapitalize="none"
                placeholder="Email"
                placeholderTextColor={c.faintest}
                accessibilityLabel={`Edit email ${email}`}
                style={styles.contactInput}
              />
            </View>
          ) : (
            <View key={emailKey(email)} style={[styles.contactRow, styles.contactDivider]}>
              <Muted style={styles.contactLabel}>Email</Muted>
              <View style={styles.emailValueWrap}>
                <Pressable
                  onPress={() => startEditExtra(email)}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit email ${email}`}
                  style={styles.emailValueEdit}>
                  <Body style={styles.contactValue} numberOfLines={1}>
                    {email}
                  </Body>
                </Pressable>
                <Pressable
                  onPress={() => removeExtraEmail(email)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove email ${email}`}
                  style={styles.emailRemove}>
                  <Body style={styles.emailRemoveText}>×</Body>
                </Pressable>
              </View>
            </View>
          ),
        )}
        {/* Add ANOTHER email: the affordance now lives as the "＋" beside the "Email"
            label above (see `emailLabelWithAdd`); tapping it reveals THIS inline input
            (only once a primary exists, so the new address is always an extra). */}
        {displayedEmail && addingEmail ? (
          <View style={[styles.contactRow, styles.contactDivider]}>
            <Muted style={styles.contactLabel}>Email</Muted>
            <TextInput
              value={addEmailDraft}
              onChangeText={setAddEmailDraft}
              onBlur={saveAddEmail}
              onSubmitEditing={saveAddEmail}
              blurOnSubmit
              autoFocus
              keyboardType="email-address"
              autoCapitalize="none"
              placeholder="Add another email"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Add another email"
              style={styles.contactInput}
            />
          </View>
        ) : null}
        {/* LinkedIn identity row: the friend's stored profile, opened out-of-app. It sits with the
            other reachable handles (Phone / Email) because that's what it is — an address for this
            person, not an activity feed. Their LinkedIn MESSAGES are ordinary touchpoints in the
            timeline below. Read-only: the URL is filled by the desktop LinkedIn import, so the row
            renders only when one is known. */}
        {linkedinHref ? (
          <Pressable
            style={[styles.contactRow, styles.contactDivider]}
            onPress={() => {
              void Linking.openURL(linkedinHref).catch(() => {});
            }}
            accessibilityRole="link"
            accessibilityLabel="Open LinkedIn profile">
            <Muted style={styles.contactLabel}>LinkedIn</Muted>
            <Body style={styles.contactValue} numberOfLines={1}>
              {linkedinLabel} ↗
            </Body>
          </Pressable>
        ) : null}
        <Pressable
          style={[styles.contactRow, styles.contactDivider]}
          onPress={() => startEditField('mailing')}
          accessibilityRole="button"
          accessibilityLabel={displayedMailing ? 'Edit mailing address' : 'Add mailing address'}>
          <Muted style={styles.contactLabel}>Address</Muted>
          {editingField === 'mailing' ? (
            <TextInput
              value={mailingDraft}
              onChangeText={setMailingDraft}
              onBlur={() => saveField('mailing')}
              onSubmitEditing={() => saveField('mailing')}
              blurOnSubmit
              autoFocus
              autoCapitalize="words"
              placeholder="Add mailing address"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Mailing address"
              style={styles.contactInput}
            />
          ) : displayedMailing ? (
            <Body style={styles.contactValue} numberOfLines={2}>
              {displayedMailing}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add mailing address</Body>
          )}
        </Pressable>
        <Pressable
          style={[styles.contactRow, styles.contactDivider]}
          onPress={() => setBirthdayOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={person.birthday ? 'Edit birthday' : 'Add birthday'}>
          <Muted style={styles.contactLabel}>Birthday</Muted>
          {person.birthday ? (
            <Body style={styles.contactValue} numberOfLines={1}>
              {formatBirthday(person.birthday)}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add birthday</Body>
          )}
        </Pressable>
        {/* Notes sits under Birthday and reuses the expand-on-tap row pattern: the row toggles
            an open state that reveals the editor inline. Collapsed by default. Family rows
            follow directly below (same card, no separate section header). */}
        <Pressable
          style={[styles.contactRow, styles.contactDivider]}
          onPress={() => (editingNote ? cancelNote() : startEditNote())}
          accessibilityRole="button"
          accessibilityLabel={person.contactNote ? 'Edit note' : 'Add note'}>
          <Muted style={styles.contactLabel}>Notes</Muted>
          {editingNote ? null : person.contactNote ? (
            <Body style={styles.contactValue} numberOfLines={1}>
              {person.contactNote}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add a note</Body>
          )}
        </Pressable>
        {editingNote ? (
          <View style={styles.notesEditor}>
            <TextInput
              value={noteDraft}
              onChangeText={setNoteDraft}
              placeholder="Add a note about this person…"
              placeholderTextColor={c.faintest}
              multiline
              autoFocus
              textAlignVertical="top"
              accessibilityLabel="Note"
              style={styles.notesInput}
            />
            <View style={styles.notesActions}>
              <Pressable onPress={cancelNote} hitSlop={6} style={[styles.noteBtn, styles.noteCancel]}>
                <Body style={styles.noteCancelText}>Cancel</Body>
              </Pressable>
              <Pressable onPress={saveNote} hitSlop={6} style={[styles.noteBtn, styles.noteSave]}>
                <Body style={styles.noteSaveText}>Save</Body>
              </Pressable>
            </View>
          </View>
        ) : null}
        {relationships.map((rel, i) => {
          // A linked member resolves its CURRENT name/birthday from the live people list (the row
          // stores a snapshot at link time); an unlinked member reads its own row.
          const linked = rel.relatedPersonId ? peopleById.get(rel.relatedPersonId) : undefined;
          const memberName = linked?.name ?? rel.name;
          const bdayValue = rel.relatedPersonId
            ? linked?.birthday
            : rel.birthdayMonth != null && rel.birthdayDay != null
              ? { month: rel.birthdayMonth, day: rel.birthdayDay, year: rel.birthdayYear ?? null }
              : undefined;
          const bday = bdayValue ? formatBirthday(bdayValue) : null;
          return (
            <View key={rel.id} style={[styles.contactRow, styles.contactDivider]}>
              <View style={styles.familyText}>
                {rel.relatedPersonId ? (
                  <Pressable
                    onPress={() => router.push(personDetailHref(rel.relatedPersonId!, pathname))}
                    hitSlop={4}
                    accessibilityRole="link"
                    accessibilityLabel={`Open ${memberName}'s card`}>
                    <Body style={[styles.familyName, styles.familyNameLinked]} numberOfLines={1}>
                      {memberName}
                    </Body>
                  </Pressable>
                ) : (
                  <Body style={styles.familyName} numberOfLines={1}>
                    {memberName}
                  </Body>
                )}
                <View style={styles.familyMetaRow}>
                  <Pressable
                    onPress={() => setFamilyTypeEditId(rel.id)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`Change relationship for ${memberName}`}>
                    <Muted style={styles.familyMetaLink} numberOfLines={1}>
                      {rel.relationship} ▾
                    </Muted>
                  </Pressable>
                  <Pressable
                    onPress={() => setFamilyBirthdayId(rel.id)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`${bday ? 'Edit' : 'Add'} birthday for ${memberName}`}>
                    <Muted style={styles.familyMetaLink} numberOfLines={1}>
                      {bday ? `· ${bday}` : '· Add birthday'}
                    </Muted>
                  </Pressable>
                </View>
              </View>
              <Pressable
                onPress={() => void deleteRelationship(rel.id)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${rel.name} (${rel.relationship})`}
                style={styles.familyDelete}>
                <Body style={styles.familyDeleteText}>Remove</Body>
              </Pressable>
            </View>
          );
        })}
        <Pressable
          onPress={() => setFamilyAddOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Add family member"
          style={[styles.contactRow, styles.contactDivider]}>
          <Body style={styles.familyAddText}>＋ Family member</Body>
        </Pressable>
        {/* Tags live in the contact card, directly after the family rows: free-form
            labels (skills, experience, job titles, interests) from manual adds here
            plus the LinkedIn desktop import. Rendered as COMPACT removable chips + an
            inline add — the help/description text is intentionally omitted. */}
        <View style={[styles.tagsSection, styles.contactDivider]}>
          {tags.length > 0 ? (
            <View style={styles.tagChipsCompact}>
              {tags.map((t) => {
                // A meeting-city GUESS is a low-confidence inferred home, not a
                // user-entered label — mark it approximate so it reads as a hint.
                const approximate = t.source === 'meeting-guess';
                return (
                  <View key={t.tag} style={styles.tagChipCompact}>
                    <Body style={styles.tagChipCompactText} numberOfLines={1}>
                      {approximate ? `~ ${t.tag}` : t.tag}
                    </Body>
                    <Pressable
                      onPress={() => removeTagChip(t.tag)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={
                        approximate ? `Remove approximate location ${t.tag}` : `Remove tag ${t.tag}`
                      }
                      style={styles.tagChipRemove}>
                      <Body style={styles.tagChipRemoveText}>×</Body>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : null}
          {/* The add affordance is gated behind a "＋ Tags" link, mirroring the
              "＋ Email" / "＋ Family member" rows above: tapping it reveals the
              input + Add button (autofocused); the existing chips stay visible. */}
          {addingTag ? (
            <View style={styles.tagAddRow}>
              <TextInput
                value={tagDraft}
                onChangeText={setTagDraft}
                onSubmitEditing={addTagFromDraft}
                placeholder="Add a tag…"
                placeholderTextColor={c.faintest}
                returnKeyType="done"
                blurOnSubmit={false}
                autoFocus
                autoCapitalize="none"
                accessibilityLabel="Add a tag"
                style={styles.tagInputCompact}
              />
              <Pressable
                onPress={addTagFromDraft}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Add tag"
                style={[styles.tagAddBtnCompact, !tagDraft.trim() && styles.tagAddBtnDisabled]}>
                <Body style={styles.tagAddBtnText}>Add</Body>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={startAddTag}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Add tag"
              style={styles.tagAddLink}>
              <Body style={styles.familyAddText}>＋ Tags</Body>
            </Pressable>
          )}
        </View>
      </Card>

      {pendingRequests.length > 0 ? (
        <View style={styles.pendingRow}>
          <View style={styles.pendingDot} />
          <Muted style={styles.pendingText}>
            {`Waiting on ${pendingRequests[0].fields
              .map((f) => FIELD_CHIP_LABELS[f].toLowerCase())
              .join(', ')} — request sent`}
          </Muted>
        </View>
      ) : null}

      <Pressable
        onPress={() => {
          // Information-aware: pre-select exactly the fields we DON'T already have
          // for this friend (seed-but-editable). When nothing's missing, fall back
          // to the composer's own defaults so the picker is never empty.
          const missing = INFO_FIELD_ORDER.filter((f) => !hasInfoField(person, f));
          startAssistant({
            personId: person.id,
            presetFields: missing.length > 0 ? missing : undefined,
            // Drives the composer's "We're missing…" eyebrow when seeded from gaps.
            seededFromMissing: missing.length > 0,
            // Person-card entry offers the link-vs-text-back choice (desktop only;
            // the explainer + capability gating live in useAssistant).
            offerTextBack: true,
          });
        }}
        accessibilityRole="button"
        accessibilityLabel={`Request updated information from ${displayName(person.name)}`}
        style={styles.requestInfoBtn}>
        <View style={styles.requestInfoInner}>
          {/* The Assistant sparkle (same mark as the desktop left-rail Assistant
              nav) flags this as the AI-assisted request flow. */}
          <AssistantSparkle size={15} color={c.accent} />
          <Body style={styles.requestInfoText}>Request updated information</Body>
        </View>
      </Pressable>

      {/* Reach-out cluster sits ABOVE the conversation so the primary actions
          (Text/Call/Email/Meeting) are the first thing in reach on the profile. */}
      <View style={styles.actions}>
        <View style={styles.textAction}>
          <Button
            label="Text"
            variant="outline"
            style={styles.textActionBtn}
            onPress={() => reachOut('text')}
            onLongPress={() => reachOutCompose('text')}
          />
          {textChannel ? (
            <Pressable
              onPress={changeTextChannel}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Texting via ${
                textChannel === 'whatsapp' ? 'WhatsApp' : 'Messages'
              }. Change`}
              style={styles.textChannelGlyph}>
              <BrandLogo
                name={textChannel === 'whatsapp' ? 'whatsapp' : 'imessage'}
                size={12}
                color={textChannel === 'whatsapp' ? '#25D366' : '#0A84FF'}
                accessibilityLabel=""
              />
            </Pressable>
          ) : null}
        </View>
        <Button
          label="Call"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('call')}
        />
        <Button
          label="Email"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('email')}
          onLongPress={() => reachOutCompose('email')}
        />
        <Button
          label="Meeting"
          variant="outline"
          style={styles.action}
          onPress={() => addTouchpoint(person.id, 'plan')}
        />
      </View>

      {/* Combined Messages + WhatsApp conversation (desktop web only; renders nothing without the
          host bridge). When opened from a message-search hit it zeroes in on the clicked thread +
          message; otherwise it shows the recent conversation. */}
      <ConversationSection
        personId={person.id}
        personName={displayName(person.name)}
        handle={person.phone ?? person.email ?? undefined}
        phone={person.phone ?? undefined}
        preferredTextChannel={person.preferredTextChannel}
        focus={conversationFocus}
      />

      <Eyebrow style={styles.sectionLabel}>Recent touchpoints</Eyebrow>
      <Card padded={false}>
        {person.touchpoints.length === 0 ? (
          person.hasRealContact ? (
            // Invariant: the card reads "Last connected Nd ago" (a REAL anchor),
            // so the list must never sit empty and read "No touchpoints yet".
            // Some anchor paths set a real last-contact date WITHOUT writing a
            // touchpoint row — e.g. a most-recent-message date folded in from a
            // Messages/social import (`importSpreadsheetPeople`). Surface that
            // anchoring contact as a dated row so the reason the person reads
            // "Last connected" is always visible here.
            <View style={styles.tpRow}>
              <View style={[styles.tpDot, { backgroundColor: circle.color }]} />
              <Body style={styles.tpKind}>Last connected</Body>
              <View style={styles.tpMiddle} />
              <Muted style={styles.tpWhen}>{relativeDayLabel(person.lastContactAt)}</Muted>
            </View>
          ) : (
            <View style={styles.tpRow}>
              <Muted style={styles.tpDetail}>No touchpoints yet — log one above.</Muted>
            </View>
          )
        ) : (
          <>
            {visibleTouchpointDays.map((day, di) => (
              <View key={day.key}>
                {/* Day header: one relative-day heading (Today / Yesterday / N days ago) above that
                    day's collapsed rows, so a burst of same-day contact reads as one dated block. */}
                <View style={[styles.tpDayHeaderRow, di > 0 && styles.divider]}>
                  <Muted style={styles.tpDayHeader}>{day.label}</Muted>
                </View>
                {day.groups.map((g) => {
                  const isSkip = g.kind === 'Skipped';
                  // A LinkedIn-imported message has no body and no detail text, so it earns the same
                  // source TAG treatment as a calendar meet-up rather than an empty "· " detail.
                  const isLinkedin = isLinkedinTouchpoint(g.sample);
                  const collapsed = g.count > 1;
                  const link = touchpointDeepLink(
                    g.sample,
                    {
                      phone: person.phone,
                      email: person.email,
                      linkedinUrl: person.linkedinUrl,
                      fallbackEmail: reachOutEmail,
                    },
                    { isDesktop: desktopShell },
                  );
                  // The middle cell: a collapsed run shows its count ("· 11 messages"); a lone
                  // touchpoint keeps the exact source-aware detail/tag treatment as before.
                  const middle = collapsed ? (
                    <Muted numberOfLines={1}>· {touchpointCountLabel(g.kind, g.count)}</Muted>
                  ) : isLinkedin ? (
                    <View style={styles.tpTag}>
                      <Body style={styles.tpTagText}>{LINKEDIN_TOUCHPOINT_TAG}</Body>
                    </View>
                  ) : g.sample.source === 'calendar' ? (
                    <View style={styles.tpTag}>
                      <Body style={styles.tpTagText}>Calendar</Body>
                    </View>
                  ) : isSkip ? (
                    <Muted numberOfLines={1}>· rhythm reset</Muted>
                  ) : g.sample.detail ? (
                    <Muted numberOfLines={1}>· {g.sample.detail}</Muted>
                  ) : null;
                  const rowInner = (
                    <>
                      <View
                        style={[styles.tpDot, { backgroundColor: isSkip ? c.faint : circle.color }]}
                      />
                      <Body style={[styles.tpKind, isSkip && styles.tpKindMuted]}>{g.kind}</Body>
                      <View style={styles.tpMiddle}>{middle}</View>
                      {/* An "open ↗" affordance marks the rows that deep-link out to a conversation. */}
                      {link ? <Body style={styles.tpOpen}>↗</Body> : null}
                    </>
                  );
                  // Openable rows deep-link to the conversation (Messages / Mail / LinkedIn) as close
                  // as the OS allows; a neutral/non-conversational row stays a plain View.
                  return link ? (
                    <Pressable
                      key={g.key}
                      onPress={() => {
                        void Linking.openURL(link.url).catch(() => {});
                      }}
                      accessibilityRole="link"
                      accessibilityLabel={`${g.kind}${
                        collapsed ? ` · ${touchpointCountLabel(g.kind, g.count)}` : ''
                      }, ${day.label}. ${link.label}`}
                      style={styles.tpRow}>
                      {rowInner}
                    </Pressable>
                  ) : (
                    <View key={g.key} style={styles.tpRow}>
                      {rowInner}
                    </View>
                  );
                })}
              </View>
            ))}
            {/* Cap the list at the most recent few DAYS; the rest are one tap away. A DISPLAY limit
                only — every touchpoint stays in the record. Mirrors the import-history "Show N more"
                convention (see Settings ▸ ImportHistoryCard). */}
            {touchpointDayGroups.length > TOUCHPOINT_DAY_PREVIEW ? (
              <Pressable
                onPress={() => setShowAllTouchpoints((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel={touchpointToggleLabel(hiddenTouchpointDays, showAllTouchpoints)}
                accessibilityState={{ expanded: showAllTouchpoints }}
                style={[styles.tpRow, styles.divider]}>
                <Body style={styles.tpMoreText}>
                  {touchpointToggleLabel(hiddenTouchpointDays, showAllTouchpoints)}
                </Body>
              </Pressable>
            ) : null}
          </>
        )}
      </Card>

      <Pressable
        onPress={() => setConfirmHide(true)}
        style={styles.removeBtn}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${person.name} from Dunbar`}>
        <Body style={styles.removeText}>Remove from Dunbar</Body>
      </Pressable>

      <ConfirmDialog
        visible={confirmHide}
        title={`Remove ${person.name}?`}
        message="They'll disappear from your circles and lists, and future imports won't add them back. Nothing is deleted though — you can restore them any time from Settings ▸ Your data ▸ Recently deleted."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmHide(false)}
        onConfirm={() => {
          setConfirmHide(false);
          // Commit the hide right away so the person is gone from the list we're
          // about to land on, then offer the reversal through the ROOT-mounted
          // undo toast — an inline strip like the multi-select list delete shows
          // would be torn down by the `router.back()` on the very next line.
          const name = displayName(person.name);
          void hideContactWithUndo(person.id).then((undo) => {
            if (!undo) return;
            showUndoToast(`Removed ${name}`, () => void undoHide(undo));
          });
          router.back();
        }}
      />

      <ContactsWritebackPrompt
        visible={writebackPromptOpen}
        onEnable={onWritebackEnable}
        onNotNow={onWritebackNotNow}
        onDontAskAgain={onWritebackDontAskAgain}
      />

      {/* Personal AND shared circle membership in one place, with the destructive withdraw
          guarded by its own confirmation (see `PersonCirclePicker`). */}
      <PersonCirclePicker
        visible={pickerVisible}
        name={displayName(person.name)}
        current={selectedCircle}
        currentLabel={selectedMeta.label}
        onSelect={handleSelectCircle}
        onCancel={() => setPickerVisible(false)}
        sharedCircles={sharedCircleLinks}
        onToggleShared={toggleSharedCircle}
      />

      <InputDialog
        visible={birthdayOpen}
        title="Birthday"
        message="Enter as M/D or M/D/Y (year optional)."
        placeholder="e.g. 3/14 or 3/14/1990"
        initialValue={person.birthday ? formatBirthdayInput(person.birthday) : ''}
        submitLabel="Save"
        keyboardType="numbers-and-punctuation"
        onCancel={() => setBirthdayOpen(false)}
        onSubmit={saveBirthday}
      />

      <FamilyMemberPicker
        visible={familyAddOpen}
        people={people}
        excludePersonId={person.id}
        onSubmit={addFamilyMember}
        onCancel={() => setFamilyAddOpen(false)}
      />

      <RelationshipLabelPicker
        visible={familyTypeEditId != null}
        current={familyTypeCurrent}
        onSelect={changeFamilyType}
        onCancel={() => setFamilyTypeEditId(null)}
      />

      <PrimaryEmailPicker
        visible={emailPickerOpen}
        emails={emailAddresses}
        current={person.email}
        onSelect={choosePrimaryEmail}
        onCancel={() => setEmailPickerOpen(false)}
      />

      <InputDialog
        visible={familyBirthdayId != null}
        title="Family member’s birthday"
        message="Enter as M/D or M/D/Y (year optional)."
        placeholder="e.g. 3/14 or 3/14/1990"
        initialValue={familyBirthdayInitial}
        submitLabel="Save"
        keyboardType="numbers-and-punctuation"
        onCancel={() => setFamilyBirthdayId(null)}
        onSubmit={saveFamilyBirthday}
      />

      {/* Enlarged photo viewer: full-screen dark scrim with the photo (or the
          large initials placeholder) centered, a Close affordance, and the
          Change/Add photo action. Tapping the scrim or Close dismisses. Web: a
          centered Dialog; native keeps the full-screen fade Modal. */}
      {Platform.OS === 'web' ? (
        <Dialog
          visible={photoViewerOpen}
          onClose={() => setPhotoViewerOpen(false)}
          label={`Photo of ${displayName(person.name)}`}>
          <View style={styles.photoViewerContent}>
            {photoViewerInner}
            <Pressable
              onPress={() => setPhotoViewerOpen(false)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close photo"
              style={styles.photoViewerClose}>
              <Body style={styles.photoViewerCloseText}>Close</Body>
            </Pressable>
          </View>
        </Dialog>
      ) : (
        <Modal
          visible={photoViewerOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setPhotoViewerOpen(false)}>
          <Pressable
            style={styles.photoViewerBackdrop}
            onPress={() => setPhotoViewerOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close photo">
            {/* Stop taps on the photo/controls from dismissing the viewer. */}
            <Pressable style={styles.photoViewerContent} onPress={() => {}}>
              {photoViewerInner}
            </Pressable>
            <Pressable
              onPress={() => setPhotoViewerOpen(false)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close photo"
              style={styles.photoViewerClose}>
              <Body style={styles.photoViewerCloseText}>Close</Body>
            </Pressable>
          </Pressable>
        </Modal>
      )}

      {dialog}
      {assistantDialog}
    </Screen>
  );

  // TEMPORARY (per-bump cascade diagnostic): this screen re-renders on every store bump, and it was
  // the standing suspect for the span the `PERF load`/`PERF hook` probes don't name. Its own body cost
  // now says so directly. Child render + native commit still land outside this span; if the log shows
  // a gap with no `PERF person render` in it, the remaining time is the commit, not JS.
  // eslint-disable-next-line react-hooks/purity -- diagnostic-only wall-clock read; gated OFF in production and never feeds render output
  const renderMs = UNDO_DEBUG ? Date.now() - renderStartedAt : 0;
  if (renderMs >= SLOW_RENDER_MS) notePerf(`person render ${renderMs}ms`);

  // Desktop web: present as a right-hand side panel instead of a bottom sheet
  // (the SAME panel the loading placeholder above already mounted, now filled
  // with the resolved content). Native returns the bottom-sheet content as-is.
  return presentWeb(content);
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
    // Modal sheet: override Screen's safe-area top padding so the content sits
    // near the top of the sheet (the modal doesn't underlap the status bar).
    paddingTop: Spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    // Separates the header from whatever follows (the Suggested updates card, else the contact
    // card). Previously carried by the circle badge that used to sit under the name.
    marginBottom: Spacing.md,
  },
  headerText: {
    flex: 1,
    gap: 8,
  },
  name: {
    fontSize: 26,
    lineHeight: 30,
  },
  nameInput: {
    fontFamily: Fonts.serif,
    fontSize: 26,
    lineHeight: 30,
    letterSpacing: -0.3,
    color: c.ink,
    paddingVertical: 2,
    paddingHorizontal: 0,
    borderBottomWidth: 1,
    borderBottomColor: c.borderStrong,
  },
  contactCard: {
    marginTop: Spacing.xl,
  },
  // Right-hand value of the Circle row: the ring-coloured circle pill, preceded by the "Shared"
  // badge when this friend is pooled somewhere. Mirrors `emailValueWrap` so it sits flush with the
  // right-aligned values of every other contact row.
  circleValueWrap: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  pendingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: Spacing.md,
    paddingHorizontal: 4,
  },
  pendingDot: {
    width: 7,
    height: 7,
    borderRadius: Radius.pill,
    backgroundColor: c.accent,
  },
  pendingText: {
    flex: 1,
    fontSize: 12.5,
    color: c.muted,
  },
  requestInfoBtn: {
    alignItems: 'center',
    marginTop: Spacing.lg,
    paddingVertical: 13,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: c.accentSoft,
    backgroundColor: c.accentWash,
  },
  // Row so the Assistant sparkle sits inline, just left of the CTA label.
  requestInfoInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  requestInfoText: {
    fontSize: 14,
    fontWeight: '700',
    color: c.accent,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  contactDivider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  contactLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: c.faint,
  },
  // "Email" label paired with the inline "＋ add another" affordance to its right.
  emailLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  emailAddInline: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  emailAddInlineText: {
    fontSize: 15,
    lineHeight: 15,
    fontWeight: '600',
    color: c.accent,
  },
  contactValue: {
    flexShrink: 1,
    fontSize: 14,
    color: c.ink,
    textAlign: 'right',
  },
  emailValueWrap: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  emailCaret: {
    fontSize: 15,
    lineHeight: 15,
    color: c.faint,
  },
  // The tappable value inside a multi-email row: shrinks so a long address
  // truncates instead of shoving the caret / remove control off the row.
  emailValueEdit: {
    flexShrink: 1,
  },
  // The small "×" remove control on an extra-email row.
  emailRemove: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emailRemoveText: {
    fontSize: 16,
    lineHeight: 18,
    color: c.faint,
    fontWeight: '600',
  },
  contactPlaceholder: {
    flexShrink: 1,
    fontSize: 14,
    color: c.faintest,
    textAlign: 'right',
  },
  contactInput: {
    flex: 1,
    fontSize: 14,
    color: c.ink,
    textAlign: 'right',
    paddingVertical: 2,
    paddingHorizontal: 0,
    borderBottomWidth: 1,
    borderBottomColor: c.borderStrong,
  },
  // Revealed under the Notes row when it's expanded on tap. Matches the contact
  // rows' horizontal padding so the editor lines up with the row above it.
  notesEditor: {
    paddingHorizontal: 15,
    paddingBottom: 13,
    gap: 10,
  },
  notesInput: {
    borderWidth: 1,
    borderColor: c.borderStrong,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 21,
    color: c.ink,
    backgroundColor: c.bg,
    minHeight: 90,
  },
  notesActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  noteBtn: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: Radius.md,
  },
  noteCancel: {
    backgroundColor: 'transparent',
  },
  noteCancelText: {
    color: c.muted,
    fontWeight: '600',
    fontSize: 14,
  },
  noteSave: {
    backgroundColor: c.accent,
  },
  noteSaveText: {
    color: c.white,
    fontWeight: '600',
    fontSize: 14,
  },
  sectionLabel: {
    marginTop: Spacing.xl,
    marginBottom: 10,
  },
  familyText: {
    flex: 1,
    gap: 2,
  },
  familyName: {
    fontSize: 14,
    color: c.ink,
    fontWeight: '500',
  },
  familyMeta: {
    fontSize: 12.5,
    color: c.faint,
    textTransform: 'capitalize',
  },
  familyNameLinked: {
    color: c.accent,
  },
  familyMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  familyMetaLink: {
    fontSize: 12.5,
    color: c.faint,
    textTransform: 'capitalize',
  },
  familyAddText: {
    fontSize: 14,
    fontWeight: '600',
    color: c.accent,
  },
  familyDelete: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  familyDeleteText: {
    fontSize: 13,
    fontWeight: '600',
    color: c.accent,
  },
  // Tags now live inside the contact card (after the family rows): a compact
  // section with a wrapping row of compact chips + an inline add. Padding matches
  // the contact rows so it lines up with the card.
  tagsSection: {
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 8,
  },
  tagChipsCompact: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  // The revealed add row (input + Add button) once the "＋ Tags" link is tapped.
  tagAddRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  // The collapsed "＋ Tags" link (same blue accent link treatment as the "＋ Email"
  // / "＋ Family member" rows via familyAddText). Kept to its content so the tap
  // target sits on the link, not the full card width.
  tagAddLink: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  tagChipCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 3,
    borderRadius: Radius.pill,
    backgroundColor: c.surfaceAlt,
    borderWidth: 1,
    borderColor: c.border,
  },
  tagChipCompactText: {
    fontSize: 12,
    color: c.ink,
    fontWeight: '500',
    flexShrink: 1,
  },
  tagChipRemove: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagChipRemoveText: {
    fontSize: 15,
    lineHeight: 17,
    color: c.faint,
    fontWeight: '600',
  },
  // A chip-sized inline input that flows with the chips; grows to fill the row's
  // trailing space so it's easy to tap without dominating the compact layout.
  tagInputCompact: {
    flexGrow: 1,
    minWidth: 90,
    fontSize: 13,
    color: c.ink,
    paddingVertical: 4,
    paddingHorizontal: 0,
  },
  tagAddBtnCompact: {
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: Radius.md,
    backgroundColor: c.accent,
  },
  tagAddBtnDisabled: {
    opacity: 0.4,
  },
  tagAddBtnText: {
    color: c.white,
    fontWeight: '600',
    fontSize: 14,
  },
  tpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  tpDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tpKind: {
    color: c.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  tpKindMuted: {
    color: c.faint,
    fontWeight: '400',
  },
  tpMiddle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  tpDetail: {
    flex: 1,
  },
  tpMoreText: {
    color: c.accent,
    fontSize: 14,
    fontWeight: '600',
  },
  tpTag: {
    alignSelf: 'flex-start',
    backgroundColor: c.surfaceAlt,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  tpTagText: {
    color: c.sageInk,
    fontSize: 11.5,
    fontWeight: '600',
  },
  tpWhen: {
    color: c.faint,
  },
  // The relative-day heading above each group of that day's touchpoints (Today / Yesterday / …).
  tpDayHeaderRow: {
    paddingHorizontal: 15,
    paddingTop: 12,
    paddingBottom: 2,
  },
  tpDayHeader: {
    fontSize: 11.5,
    fontWeight: '700',
    color: c.faint,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  // The trailing "↗" that marks a touchpoint row as tappable (opens the conversation).
  tpOpen: {
    color: c.faint,
    fontSize: 13,
  },
  actions: {
    flexDirection: 'row',
    gap: 9,
    marginTop: Spacing.xl,
  },
  action: {
    flex: 1,
    paddingVertical: 12,
  },
  // Wraps the Text button so the chosen-channel glyph can sit in its corner
  // without disturbing the four-across action grid (the wrapper keeps flex: 1).
  textAction: {
    flex: 1,
    position: 'relative',
  },
  textActionBtn: {
    paddingVertical: 12,
  },
  textChannelGlyph: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  removeBtn: {
    alignItems: 'center',
    marginTop: Spacing.xl,
    paddingVertical: 12,
  },
  removeText: {
    color: c.accent,
    fontSize: 14,
    fontWeight: '600',
  },
  photoViewerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xl,
    paddingHorizontal: Spacing.xl,
  },
  photoViewerContent: {
    width: '100%',
    alignItems: 'center',
    gap: Spacing.xl,
  },
  photoViewerImage: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: Radius.xl,
    backgroundColor: c.surfaceAlt,
  },
  changePhotoBtn: {
    paddingVertical: 12,
    paddingHorizontal: Spacing.xl,
    borderRadius: Radius.pill,
    backgroundColor: c.accent,
  },
  changePhotoBtnDisabled: {
    opacity: 0.45,
  },
  changePhotoText: {
    color: c.white,
    fontSize: 14,
    fontWeight: '700',
  },
  // Secondary, quieter action beneath "Change photo": text-only so it reads as the
  // subordinate/destructive choice rather than a second filled button.
  removePhotoBtn: {
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: Spacing.lg,
  },
  removePhotoText: {
    color: c.faint,
    fontSize: 14,
    fontWeight: '600',
  },
  photoViewerClose: {
    position: 'absolute',
    top: Spacing.xxxl,
    right: Spacing.xl,
    paddingVertical: Spacing.xs,
    paddingHorizontal: Spacing.md,
  },
  photoViewerCloseText: {
    color: c.white,
    fontSize: 15,
    fontWeight: '600',
  },
  });
