import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CircleList } from '@/components/CircleList';
import { Dialog } from '@/components/Dialog';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import {
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { createOrRestoreManualPerson, setCircle as setPersonCircle } from '@/data/repository';
import { useAddedLocation } from '@/hooks/use-added-location';
import { useContactPicker } from '@/hooks/use-contact-picker';
import { showErrorToast, showSuccessToast } from '@/hooks/use-success-toast';
import { useCircleColors, useColors, useThemedStyles } from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import {
  circleNotAppliedMessage,
  importPickedContact,
  restoredContactMessage,
  type SharedContactEntry,
} from '@/lib/incoming-contact';
import { firstParam } from '@/lib/share-intent';
import { autoContributeToSharedCircle } from '@/lib/shared-circles/auto-share';
import { trackContactCreated, trackContactPickerOpened } from '@/lib/analytics';

const canPickContacts = Platform.OS === 'ios' || Platform.OS === 'android';

// The intake ("New and Updated") circle is an auto-managed inbox, not a place a
// user should file a brand-new contact into by hand — hide it from this picker
// only. The Move-to-circle sheet still lists it.
const EXCLUDED_CIRCLE_KEYS: readonly CircleKey[] = [INTAKE_CIRCLE_KEY];

// The circle-options list grows once a user adds their own circles, which used to
// push the Save button off-screen. Cap it to ~3 rows and let it scroll: a single
// CircleList row is ~12+12 vertical padding around the two text lines (name +
// cadence) ≈ 64px. Showing 3.5 rows leaves the 4th clipped, which invites scroll.
export const CIRCLE_OPTION_ROW_HEIGHT = 64;
export const CIRCLE_OPTIONS_MAX_HEIGHT = Math.round(CIRCLE_OPTION_ROW_HEIGHT * 3.5);

// DOM id on the circle-options ScrollView (web) so the themed-scrollbar CSS can
// target it — the SAME mechanism the conversation list / Circles board use.
export const CIRCLE_OPTIONS_SCROLL_ID = 'dbc-new-contact-circle-options';

export default function NewContact() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { pickContact, picking } = useContactPicker();
  // Best-effort "remember where I added them" capture + its pre-permission
  // soft-ask. Scoped to the MANUAL add path below (imported contacts are left
  // alone). Renders `primingModal` at the end of the tree.
  const { captureForNewContact, primingModal } = useAddedLocation();

  // Optional `circle` param prefills the destination ring — used by the
  // desktop-web Circles board's per-column "+ New contact" so a new person
  // lands in that column's circle. The intake inbox is never a valid target
  // (it's excluded from the picker), so fall back to Network for it or when the
  // param is absent — matching the native "+ New" default.
  const params = useLocalSearchParams<{ circle?: string }>();
  const circleParam = firstParam(params.circle);
  const initialCircle: CircleKey =
    circleParam && circleParam !== INTAKE_CIRCLE_KEY ? (circleParam as CircleKey) : 'network';

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [circle, setCircle] = useState<CircleKey>(initialCircle);
  const [saving, setSaving] = useState(false);
  // The contact the user picked from the address book, holding the fields the
  // form doesn't surface (photo, note, OS-scoped id) so save can route through
  // the import dedupe path and keep the photo. Null until a pick; re-picking
  // overwrites it. A ref, not state, since it never drives rendering.
  const picked = useRef<SharedContactEntry | null>(null);
  const nameRef = useRef<TextInput>(null);

  const canSave = name.trim().length > 0 && !saving;

  // Open the system picker, then PREFILL the form so the user reviews/edits
  // before saving. Cancel / unavailable / empty contact → no-op (null).
  const chooseFromContacts = async () => {
    // Intent signal on the tap, before the picker presents, so opens that get
    // cancelled (never becoming a `contact_created`) are still counted.
    trackContactPickerOpened('new_contact');
    // Blur the auto-focused Name field and drop the keyboard before the native
    // picker presents — a lingering first responder wedges the picker on iOS.
    // `pickContact` also dismisses defensively; blurring here targets the exact
    // input and gives immediate visual feedback the instant the button is tapped.
    nameRef.current?.blur();
    Keyboard.dismiss();
    const entry = await pickContact();
    if (!entry) return;
    picked.current = entry;
    setName(entry.name);
    setPhone(entry.phone ?? '');
    setEmail(entry.email ?? '');
  };

  const save = async () => {
    if (!canSave) return;
    Keyboard.dismiss();
    setSaving(true);

    // Optimistic confirmation copy: greet by first name when we have one, else a
    // neutral fallback. Fired at the dismiss so it lands on the destination
    // screen (see below) — it confirms the add was accepted and never waits on
    // the deferred background import / rescore.
    const trimmedName = name.trim();
    const firstName = trimmedName.split(/\s+/)[0];
    const addedMessage = firstName ? `Added ${firstName}` : 'Contact added';

    try {
      const origin = picked.current;
      if (origin) {
        // Picked-from-Contacts. Close the sheet IMMEDIATELY, then run the import
        // AFTER the dismiss transition — off the UI thread. The import routes
        // through the vCard orchestrator (`importPickedContact`) so
        // normalization / dedupe / suppression / photo all match; that path runs
        // `recomputeAllScores`, an identity-merge + full rescore that, on a large
        // real address book, is seconds of synchronous SQLite work. Awaiting it
        // before navigating is exactly what froze the sheet open. We pop back to
        // the list rather than deep-linking onto the person because the surviving
        // (possibly folded) id is only known once the merge runs — navigating
        // first could land on a row the merge folds away. The folded survivor
        // simply appears in the list when the background pass bumps the store.
        //
        // `requestAnimationFrame` lets the `router.back()` dismiss commit before
        // the heavy work starts (`InteractionManager` is deprecated in this RN);
        // the import's own chunked `recomputeAllScores` then keeps yielding.
        const entry: SharedContactEntry = {
          ...origin,
          name: name.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
        };
        const chosenCircle = circle;
        // Registry-driven so a user-defined circle reads by its own name too.
        const chosenCircleLabel = circleColors[chosenCircle]?.label ?? chosenCircle;
        // Confirm optimistically the instant we pop back — the root-mounted
        // toast survives the dismiss and shows on the list, independent of the
        // deferred import resolving.
        trackContactCreated('contacts_picker', circle);
        showSuccessToast(addedMessage);
        router.back();
        requestAnimationFrame(() => {
          void importPickedContact(entry)
            .then(async (result) => {
              // A restore is not a plain add: follow the optimistic "Added X" with
              // a confirmation that a person the user had DELETED came back, so
              // re-adding someone never looks like it silently did nothing.
              if (result.restoredName) {
                showSuccessToast(restoredContactMessage(result.restoredName));
              }
              // Apply an explicitly-chosen ring to the resolved survivor (the
              // import path lands everyone in Network); Network is a no-op.
              if (chosenCircle === 'network') return;
              // No id means the import couldn't resolve who this became, so the
              // ring has nowhere to land. Say so: this branch used to fall through
              // in silence, and the user only discovered days later that the
              // circle they picked had never applied.
              if (!result.personId) {
                showErrorToast(circleNotAppliedMessage(trimmedName, chosenCircleLabel));
                return;
              }
              await setPersonCircle(result.personId, chosenCircle);
              // If the chosen circle is already SHARED (pooled), a new contact
              // dropped into it auto-joins the pool with all its info — same as
              // dragging a contact into a shared circle on the board.
              await autoContributeToSharedCircle(result.personId, chosenCircle);
              return;
            })
            .catch(() => {
              // Best-effort background import: a failure never crashes the app —
              // but it must not be invisible either, or a dropped write looks
              // exactly like a successful one. Only the ring can be reported
              // here; the add itself was already confirmed optimistically.
              if (chosenCircle !== 'network') {
                showErrorToast(circleNotAppliedMessage(trimmedName, chosenCircleLabel));
              }
            });
        });
      } else {
        // Manual entry creates a brand-new, uniquely-keyed person with no merge
        // or rescore, so the insert is cheap — replace straight onto them. When
        // the typed phone/email names someone the user had DELETED, this restores
        // that person (history intact) instead of creating an empty duplicate.
        const { id, restoredName } = await createOrRestoreManualPerson({
          name,
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          circle,
        });
        if (id) {
          // Confirm on the destination person screen; the root-mounted toast
          // survives the replace navigation. Name the restore explicitly so the
          // user knows their old history came back with them.
          showSuccessToast(restoredName ? restoredContactMessage(restoredName) : addedMessage);
          // Best-effort location stamp. The contact ALREADY exists, so this never
          // gates the add — it only (optionally) shows the soft-ask and resolves
          // once the user chooses; the GPS fix itself runs in the background. Only
          // the manual add path captures; the picked-from-Contacts branch doesn't.
          trackContactCreated('manual', circle);
          await captureForNewContact(id);
          // Auto-join the shared pool when the contact was created directly into
          // an already-shared circle (all info, idempotent, inert if not shared).
          await autoContributeToSharedCircle(id, circle);
          router.replace(`/person/${id}`);
        } else {
          router.back();
        }
      }
    } finally {
      // Always release the saving lock so a failed save never wedges the sheet
      // open with a permanently-disabled button.
      setSaving(false);
    }
  };

  const content = (
    <View style={styles.root}>
      <Screen scroll={false} contentStyle={styles.screen}>
        {/* The vertical circle list makes the form taller than the modal
            viewport, so this screen owns its own ScrollView (Screen's is
            disabled above to avoid nesting two). `on-drag` lets a swipe drop the
            auto-focused keyboard to reveal the lower circles + Add button, and
            the safe-area bottom padding keeps them clear of the home indicator.
            CircleList renders rows via `.map` (no FlatList), so there is no
            nested VirtualizedList. */}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + Spacing.xl }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}>
          <Grabber />

          <Eyebrow>Add someone</Eyebrow>
          <Display style={styles.headline}>
            New <DisplayEm>contact</DisplayEm>.
          </Display>
          <Muted style={styles.subhead}>
            Add a person by hand — the only required field is a name.
          </Muted>

          {canPickContacts && (
            <Pressable
              onPress={chooseFromContacts}
              disabled={picking || saving}
              accessibilityRole="button"
              accessibilityLabel="Choose from iPhone Contacts"
              style={[styles.pickBtn, (picking || saving) && styles.pickBtnDisabled]}>
              <Body style={styles.pickBtnText}>
                {picking ? 'Opening Contacts…' : 'Choose from iPhone Contacts'}
              </Body>
            </Pressable>
          )}

          <View style={styles.field}>
            <Eyebrow style={styles.label}>Name</Eyebrow>
            <TextInput
              ref={nameRef}
              value={name}
              onChangeText={setName}
              placeholder="Full name"
              placeholderTextColor={c.faintest}
              autoCapitalize="words"
              autoFocus
              returnKeyType="next"
              style={styles.input}
            />
          </View>

          <View style={styles.field}>
            <Eyebrow style={styles.label}>Phone</Eyebrow>
            <TextInput
              value={phone}
              onChangeText={setPhone}
              placeholder="Add phone"
              placeholderTextColor={c.faintest}
              keyboardType="phone-pad"
              style={styles.input}
            />
          </View>

          <View style={styles.field}>
            <Eyebrow style={styles.label}>Email</Eyebrow>
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="Add email"
              placeholderTextColor={c.faintest}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
          </View>

          <View style={styles.field}>
            <Eyebrow style={styles.label}>Circle</Eyebrow>
            {/* Cap the options to ~3 rows with a themed scroll so a long circle
                list never pushes the Add button off-screen. Web gets the app's
                themed thin scrollbar (scoped by DOM id); native scrolls inside
                the outer form ScrollView via nestedScrollEnabled. */}
            {Platform.OS === 'web' ? <style>{circleOptionsScrollbarCss(c)}</style> : null}
            <ScrollView
              id={CIRCLE_OPTIONS_SCROLL_ID}
              style={styles.circleList}
              contentContainerStyle={styles.circleListContent}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled">
              <CircleList
                selected={circle}
                onSelect={setCircle}
                excludeKeys={EXCLUDED_CIRCLE_KEYS}
              />
            </ScrollView>
          </View>

          <Pressable
            onPress={save}
            disabled={!canSave}
            accessibilityRole="button"
            style={[styles.saveBtn, !canSave && styles.saveBtnDisabled]}>
            <Body style={styles.saveBtnText}>Add contact</Body>
          </Pressable>
        </ScrollView>
      </Screen>
      {/* Pre-permission location soft-ask; only becomes visible on a first manual
          add when permission is undetermined and not previously declined. */}
      {primingModal}
    </View>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `_layout`); native keeps the bottom-sheet content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={() => router.back()} fullHeight label="Add a contact">
        {content}
      </Dialog>
    );
  }

  return content;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    screen: {
      paddingTop: Spacing.sm,
      paddingHorizontal: 0,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: Spacing.xl,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    pickBtn: {
      alignItems: 'center',
      paddingVertical: 13,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.accentSoft,
      backgroundColor: c.accentWash,
    },
    pickBtnDisabled: {
      opacity: 0.55,
    },
    pickBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.accent,
    },
    field: {
      gap: 8,
      marginTop: Spacing.lg,
    },
    label: {
      fontSize: 11,
    },
    input: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 13,
      paddingVertical: 12,
      fontSize: 16,
      color: c.ink,
      backgroundColor: c.surface,
    },
    circleList: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      backgroundColor: c.surface,
      // Cap to ~3 rows so a long circle registry stays scrollable in-place.
      maxHeight: CIRCLE_OPTIONS_MAX_HEIGHT,
    },
    circleListContent: {
      padding: 4,
    },
    saveBtn: {
      alignItems: 'center',
      marginTop: Spacing.xl,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    saveBtnDisabled: {
      opacity: 0.45,
    },
    saveBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });

/**
 * Themed-scrollbar CSS for the capped circle-options ScrollView (WEB ONLY),
 * reusing the SAME mechanism as the conversation list (`conversationScrollbarCss`)
 * and the Circles board scrollers: the STANDARD `scrollbar-width` /
 * `scrollbar-color` (honored by the desktop Electron/Chromium shell and Firefox)
 * PLUS the `::-webkit-scrollbar` pseudo-elements for older WebKit. Token-driven —
 * a `borderStrong` thumb on a transparent track with a `muted` hover — so it
 * follows the active light/dark palette. Scoped by the ScrollView's DOM id so it
 * never touches other scrollers.
 */
export function circleOptionsScrollbarCss(c: Palette): string {
  const sel = `#${CIRCLE_OPTIONS_SCROLL_ID}`;
  return `
${sel} {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
${sel}::-webkit-scrollbar { width: 10px; height: 10px; }
${sel}::-webkit-scrollbar-track { background: transparent; }
${sel}::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
${sel}::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
${sel}::-webkit-scrollbar-corner { background: transparent; }
`;
}
