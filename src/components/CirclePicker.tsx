import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import { CircleList } from '@/components/CircleList';
import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { getCirclesSync } from '@/data/circles';
import type { PersonSharedCircleLink } from '@/hooks/use-person-shared-circles';
import { useCircleColors, useColors, useThemedStyles } from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
// TEMPORARY (picker-latency diagnostic): press → open → ready breadcrumbs on the
// same LAN-forwarded buffer as the rest of the probes. Remove with the diagnostic.
import {
  notePickerClose,
  notePickerDismissed,
  notePickerGhostTap,
  notePickerOpen,
  notePickerReady,
  notePickerSelect,
  type PickerCloseReason,
} from '@/lib/undo-debug';

/**
 * Circle keys never offered as a move destination. The intake ("New and
 * Updated") circle is a triage inbox contacts are filed OUT of — you can't move
 * someone INTO it — so it's excluded from every move-to picker.
 */
const MOVE_EXCLUDE_KEYS: readonly CircleKey[] = [INTAKE_CIRCLE_KEY];

/**
 * PURE: the circle keys the PERSONAL list must drop so a circle that is also a SHARED pool is
 * listed once, under "Shared circles", instead of twice.
 *
 * A local circle mapped to a shared circle (`shared_circle_for:<key>`) has two identities — a
 * personal circle in the registry AND a pooled shared circle — and the picker renders both
 * sections from independent sources, so it showed the same circle in each (with different dots:
 * the personal row paints the ring color, the shared row the accent). The shared row is the
 * richer one (it carries the Shared badge and the contribute/Remove action), so it wins.
 *
 * The `current` circle is NEVER dropped: hiding the person's own assignment would leave the
 * picker with no checked row and no way to see where they actually sit. In that (rare) case the
 * circle legitimately reads twice — once as "this is their personal circle", once as "they are /
 * aren't in the pool" — which are genuinely different facts.
 */
export function personalCircleExcludeKeys(
  sharedCircles: readonly PersonSharedCircleLink[] | undefined,
  current: CircleKey | undefined,
): CircleKey[] {
  const mapped = (sharedCircles ?? [])
    .map((link) => link.localCircleKey)
    .filter((key): key is string => !!key && key !== current);
  return [...MOVE_EXCLUDE_KEYS, ...mapped];
}

/**
 * PURE: the picker's heading.
 *
 * "Move <name> to…" is only honest when every row in the picker is a move. Once the shared section
 * is present, tapping there copies the person into a pool and leaves their circle alone, so the
 * heading steps back to naming the subject and each section states its own verb.
 */
export function pickerTitle(name: string | undefined, hasSharedSection: boolean): string {
  if (!name) return 'Circles';
  return hasSharedSection ? `${name}’s circles` : `Move ${name} to…`;
}

/**
 * Share of the viewport height the whole picker may occupy. Deliberately well under the web
 * Popover's own 85vh cap so the card never needs its OWN scrollbar on top of the list's — one
 * scroll region, and Cancel (which sits outside the list) can never be scrolled out of reach.
 * The remaining quarter keeps the surface behind it visible, so this still reads as a modal rather
 * than a full-screen sheet.
 */
const PICKER_VIEWPORT_FRACTION = 0.75;

/**
 * Vertical space the picker's own chrome needs outside the scrolling list: the header row
 * (`headerRow` padding + the ＋ New circle button), the pinned Cancel (`cancel` padding + label),
 * the card's `Spacing.md` padding top and bottom, and the inter-row gaps. Measured from the styles
 * at the bottom of this file — a layout budget, not a spacing value, hence not a token.
 */
const PICKER_CHROME_HEIGHT = 90 + Spacing.md * 2;

/** Floor: roughly three circle rows, so even a very short viewport still shows a usable list. */
const PICKER_MIN_LIST_HEIGHT = 200;

/**
 * PURE: how tall the picker's scrolling list may get on a viewport of `viewportHeight`.
 *
 * Was a flat 380px, which fit exactly six circle rows — so on this user's screen the entire
 * "Shared circles" section sat below the fold, and the section's own top divider was the last thing
 * visible, reading as "the list ends here". Shared circles were effectively undiscoverable. Sizing
 * against the viewport instead means the common case fits on both the desktop drawer and a phone,
 * while the list stays scrollable for anyone whose registry outgrows any height we could pick.
 */
export function pickerListMaxHeight(viewportHeight: number): number {
  const budget = Math.round(viewportHeight * PICKER_VIEWPORT_FRACTION) - PICKER_CHROME_HEIGHT;
  return Math.max(PICKER_MIN_LIST_HEIGHT, budget);
}

/**
 * PURE: what a shared circle is CALLED in the picker.
 *
 * A registry row can carry a blank or whitespace-only name (a relay row that arrived before its
 * metadata, or a circle created with an empty label), which rendered as an empty row title and an
 * accessibility label opening on the separator. Falling back to the generic word is the same
 * degradation the person card's Circle-row pills make (`sharedCirclePills`), so a nameless pool
 * reads identically wherever it surfaces.
 */
export function sharedCircleDisplayName(name: string | undefined): string {
  return name?.trim() || 'Shared';
}

/**
 * PURE: what the shared row's trailing action reads.
 *
 * Both directions NAME their action, because the two look identical otherwise and a row with no
 * trailing text reads as a label rather than a control — which is exactly why the add direction went
 * unnoticed even though it has always been wired.
 */
export function sharedRowActionLabel(isMember: boolean): string {
  return isMember ? '✓ Remove' : '+ Add';
}

/**
 * PURE: the shared row's accessibility label — current state first, then what a tap does.
 *
 * The add direction still spells out that it won't move the person. That reassurance was dropped as
 * a visible caption (the section reads clearly enough without it), but a screen-reader user can't
 * see the two sections sitting apart, so it's the one place the copy-not-move semantics are worth
 * keeping in words — and it's the thing users have actually been burned by (see `77a87b9`). An
 * unjoined circle explains the blocker instead of offering an action it could never carry out.
 */
export function sharedRowAccessibilityLabel(
  who: string,
  circleName: string,
  isMember: boolean,
  onThisDevice: boolean,
): string {
  if (!onThisDevice) {
    return `${circleName}. Shared, but not on this device yet — join it before you can add anyone in.`;
  }
  if (isMember) {
    return `${who} is in the ${circleName} shared circle. Tap to remove them from it.`;
  }
  return `${circleName} shared circle. Tap to add ${who} to it. Their own circle won't change.`;
}

/**
 * TEMPORARY (picker-latency diagnostic). PURE: how many rows the open sheet
 * offers — the live circles it did NOT exclude (mirroring `CircleList`'s own
 * filter, so the count is what is actually on screen) plus one row per shared
 * circle. Pure and read only at the two moments a probe fires: a hook here would
 * re-resolve the circle registry on every store bump for every mounted picker,
 * which is precisely the kind of idle background work these probes exist to hunt.
 * Remove with the diagnostic.
 */
export function pickerOptionCount(
  liveKeys: readonly string[],
  excludeKeys: readonly string[],
  sharedCircles?: readonly PersonSharedCircleLink[],
): number {
  return (
    liveKeys.filter((key) => !excludeKeys.includes(key)).length + (sharedCircles?.length ?? 0)
  );
}

/** TEMPORARY (picker-latency diagnostic): the live registry's keys, unresolved. */
const liveCircleKeys = (): string[] => getCirclesSync().map((circle) => circle.key);

const IS_IOS = Platform.OS === 'ios';

/**
 * PURE: whether the native sheet is still on screen, which on iOS OUTLASTS
 * `visible` going false.
 *
 * React Native's `Modal` renders its children while `visible === true || <the
 * native dismissal has not landed yet>` (`Modal._shouldShowModal`), and only iOS
 * has that second clause. So from the instant the picker is asked to close until
 * the OS finishes tearing the presented view controller down, the sheet — and
 * critically its full-screen backdrop — is STILL MOUNTED AND STILL ON SCREEN
 * while `visible` already reads false.
 *
 * That gap is the whole bug: a launcher tap in it hits the closing sheet's
 * backdrop instead of the launcher, which is why reopening took two taps. This
 * latch names the gap so the sheet can keep its contents through it (rather than
 * emptying the moment `visible` flips, which made a pick look like a stutter)
 * while refusing to act on touches. Everywhere but iOS the Modal renders null on
 * the same commit, so there is no gap and the content drops immediately.
 */
export function nextPickerPresented(
  visible: boolean,
  presented: boolean,
  isIos: boolean,
): boolean {
  if (visible) return true;
  return isIos ? presented : false;
}

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name?: string;
  current?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
  /**
   * The SHARED (pooled) circles this device belongs to, with the person's
   * membership flag — folded into this picker so personal and shared circle
   * membership are managed in one place. Omitted (or empty) hides the shared
   * section entirely. Unlike the single-select personal circles above, these are
   * multi-select toggles: a friend can be shared into MANY shared circles at once
   * (Case B), independent of their one personal circle.
   */
  sharedCircles?: readonly PersonSharedCircleLink[];
  /**
   * Link (next=true) or unlink (next=false) the person to/from a shared circle.
   * This is the COPY-TO-POOL contribution path (contribute/withdraw), NOT a
   * personal-circle reassignment — it must never route through `onSelect`.
   */
  onToggleShared?: (sharedCircleId: string, next: boolean) => void;
};

/** A theme-aware sheet for moving a person into a different circle. */
export function CirclePicker({
  visible,
  name,
  current,
  onSelect,
  onCancel,
  sharedCircles,
  onToggleShared,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const { height: viewportHeight } = useWindowDimensions();
  const router = useRouter();

  // Whether the native sheet is still on screen — on iOS that outlasts `visible`
  // for the length of the dismissal (see `nextPickerPresented`). Derived during
  // render rather than in an effect so the very first closing commit already
  // knows it is closing, and cleared by the Modal's `onDismiss` below.
  const [presented, setPresented] = useState(false);
  const stillPresented = nextPickerPresented(visible, presented, IS_IOS);
  if (stillPresented !== presented) setPresented(stillPresented);

  const closeWith = (reason: PickerCloseReason) => {
    notePickerClose(reason);
    onCancel();
  };

  const addCircle = () => {
    // Close the sheet first, then open the add-circle screen.
    closeWith('cancel');
    router.push('/new-circle');
  };

  // Picking a circle closes the sheet through the caller, which is what makes the
  // tap feel instant: the screen underneath updates optimistically and the write
  // is deferred, so nothing here waits on the database.
  const handleSelect = (key: CircleKey) => {
    notePickerSelect(key);
    notePickerClose('select');
    onSelect(key);
  };

  // A tap on the backdrop dismisses — UNLESS the sheet is already closing, in
  // which case this touch was aimed at whatever is underneath (nearly always the
  // launcher the user is trying to reopen) and the backdrop merely got in the
  // way. Swallow it rather than firing a second, bogus cancel, and record it: a
  // `PICKER ghost tap` in the log IS the tap the user had to repeat.
  const handleBackdropPress = () => {
    if (!visible) {
      notePickerGhostTap();
      return;
    }
    closeWith('backdrop');
  };

  const who = name ?? 'this person';

  // Circles that are ALSO shared pools are listed once, in the shared section below — see
  // `personalCircleExcludeKeys`.
  const excludeKeys = useMemo(
    () => personalCircleExcludeKeys(sharedCircles, current),
    [sharedCircles, current],
  );

  // ── TEMPORARY picker-latency probes ────────────────────────────────────────
  // Both milestones are LATCHED per open, so the option count settling or a
  // rotation re-layout can't re-log them. The latches (rather than a trimmed
  // dependency list) are deliberate: suppressing `react-hooks/exhaustive-deps`
  // here would make the React Compiler skip optimizing this very component, which
  // is the opposite of what these probes exist to measure.
  const openLogged = useRef(false);
  const readyLogged = useRef(false);
  useEffect(() => {
    if (!visible) {
      openLogged.current = false;
      readyLogged.current = false;
      return;
    }
    if (openLogged.current) return;
    openLogged.current = true;
    // First commit in which the sheet is mounted: how long the press took to
    // become a picker.
    notePickerOpen(pickerOptionCount(liveCircleKeys(), excludeKeys, sharedCircles));
  }, [visible, excludeKeys, sharedCircles]);
  const noteListLaidOut = () => {
    if (readyLogged.current) return;
    readyLogged.current = true;
    notePickerReady(pickerOptionCount(liveCircleKeys(), excludeKeys, sharedCircles));
  };

  // Shared inner content — identical on native and web so the two branches stay
  // in sync. Native wraps it in the bottom-sheet chrome; web (desktop) renders it
  // in a Popover anchored to the trigger.
  //
  // Built ONLY while the sheet is on screen. Both wrappers already render nothing
  // when hidden (RN's `Modal` returns null, so does `Popover`), so a closed picker
  // was constructing a tree — header, every option row, every shared row with its
  // own closures and style arrays — that was thrown away unrendered. And it did so
  // REPEATEDLY: this content memoizes on `useCircleColors()` and on the
  // shared-circle links, and both mint a fresh identity on every store-version
  // bump, so every background write rebuilt it once per mounted picker (the person
  // card's, plus one per card in the Today deck) while the user was looking at
  // something else. Gating this moves the build to the one moment it is needed —
  // the open, which was going to mount these very elements anyway — so a closed
  // picker is free.
  //
  // The gate is `stillPresented`, NOT `visible`: on iOS the sheet stays on screen
  // for the whole dismissal after `visible` goes false, and emptying it on the
  // first closing commit left the user watching a blank card animate away, which
  // is what made picking a circle read as a stutter.
  const body = stillPresented ? (
    <>
      {/* With a shared section the title spans BOTH lists, so it can't say "Move … to" any more:
          tapping a shared circle copies the person into a pool and moves nobody. It names the
          subject instead and each section carries its own verb ("Move to" / "Shared circles").
          Without a shared section (the Today card) every row really is a move, so the original,
          more direct title stands. */}
      <View style={styles.headerRow}>
        <Title style={styles.heading}>{pickerTitle(name, Boolean(sharedCircles))}</Title>
        <Pressable
          onPress={addCircle}
          style={styles.addBtn}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Create a new circle">
          <Body style={styles.addBtnText}>＋ New circle</Body>
        </Pressable>
      </View>

      {/* Sized against the viewport (see `pickerListMaxHeight`) so the personal circles AND the
          shared section fit on screen together in the common case. The scroll indicator is left ON
          here — unlike the app's other short lists — because this list genuinely overflows for
          anyone with a few custom circles, and hiding it is what let the shared section disappear
          with nothing to suggest there was more below. Cancel lives OUTSIDE this ScrollView so it
          stays reachable no matter how tall the list gets. */}
      <ScrollView
        onLayout={noteListLaidOut}
        style={[styles.options, { maxHeight: pickerListMaxHeight(viewportHeight) }]}>
        {/* The live registry (built-ins + user-created) drives the options
            via CircleList's default, so a newly-added circle appears here.
            The intake ("New Friends") circle is excluded — it's never a
            move destination — as is any circle already listed below as a
            shared pool (see `personalCircleExcludeKeys`). The label carries the
            "move" verb the title used to, scoped to the section it's true of. */}
        {sharedCircles ? <Muted style={styles.sectionLabel}>Move to</Muted> : null}
        <CircleList selected={current} onSelect={handleSelect} excludeKeys={excludeKeys} />

        {/* Shared (pooled) circles this device belongs to, folded into the same
            picker so ALL circle membership — personal and shared — is managed in
            one place. These are multi-select TOGGLES (a friend can be shared into
            many at once); tapping contributes/withdraws the person via the
            copy-to-pool path (never a personal-circle reassignment) and leaves the
            picker OPEN, so several pools can be toggled in one sitting. The section
            heading is the only "shared" marker — a per-row badge under a heading
            that already says it just crowded the row. An empty list still renders the section,
            explaining that the device belongs to no shared circles; omitting the
            prop entirely (a picker with no shared support) renders nothing. */}
        {sharedCircles ? (
          <View style={styles.sharedSection}>
            <Muted style={styles.sectionLabel}>Shared circles</Muted>
            {sharedCircles.length === 0 ? (
              // Empty state: the device belongs to no shared circles at all, so there is
              // nothing to contribute to. Say so rather than leaving a bare header.
              <Muted style={styles.sharedEmpty}>
                You&apos;re not in any shared circles yet. Share a circle to pool contacts with
                someone.
              </Muted>
            ) : null}
            {sharedCircles.map((link) => {
              const selected = link.isMember;
              const circleName = sharedCircleDisplayName(link.name);
              // A circle that's shared but never joined here has no key to publish under, so it
              // reads as an explanation instead of a toggle (the shared-circle detail screen makes
              // the same "Not on this device yet" degradation).
              if (link.onThisDevice === false) {
                return (
                  <View
                    key={link.sharedCircleId}
                    accessibilityState={{ disabled: true }}
                    accessibilityLabel={sharedRowAccessibilityLabel(who, circleName, false, false)}
                    style={[styles.sharedRow, styles.sharedRowInert]}>
                    <View style={[styles.sharedDot, { backgroundColor: c.faint }]} />
                    <View style={styles.sharedText}>
                      <Title style={styles.sharedName} numberOfLines={1}>
                        {circleName}
                      </Title>
                    </View>
                    <Muted style={styles.sharedNote}>Not on this device yet</Muted>
                  </View>
                );
              }
              return (
                <Pressable
                  key={link.sharedCircleId}
                  onPress={() => onToggleShared?.(link.sharedCircleId, !selected)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={sharedRowAccessibilityLabel(who, circleName, selected, true)}
                  style={[styles.sharedRow, selected && styles.sharedRowActive]}>
                  {/* Wear the mapped local circle's RING color when there is one. The shared row
                      now stands in for the personal row we dropped above, so painting it the
                      generic accent made one circle look like two differently-coloured ones. */}
                  <View
                    style={[
                      styles.sharedDot,
                      {
                        backgroundColor: link.localCircleKey
                          ? (circleColors[link.localCircleKey]?.color ?? c.accent)
                          : c.accent,
                      },
                    ]}
                  />
                  <View style={styles.sharedText}>
                    <Title style={styles.sharedName} numberOfLines={1}>
                      {circleName}
                    </Title>
                  </View>
                  {/* BOTH directions name their action. The add direction has always been wired,
                      but rendered no trailing text at all — so a row you could copy someone into
                      looked like a plain label, which is why it read as unavailable. */}
                  <Body style={selected ? styles.sharedRemove : styles.sharedCopy}>
                    {sharedRowActionLabel(selected)}
                  </Body>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>

      <Pressable onPress={() => closeWith('cancel')} style={styles.cancel} hitSlop={6}>
        <Body style={styles.cancelText}>Cancel</Body>
      </Pressable>
    </>
  ) : null;

  // Desktop web: a themed popover near the trigger instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={() => closeWith('cancel')}>
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      // Fade IN, but tear down with no animation. The dismissal animation is dead
      // time in which iOS keeps this Modal's children — including the full-screen
      // backdrop below — mounted over the app, so every frame of it is a frame
      // where a tap on the launcher hits the sheet that is on its way out instead.
      // Removing it is what makes "pick a circle, immediately reopen the picker"
      // work on the FIRST tap, and what stops a pick feeling like it hangs.
      animationType={visible ? 'fade' : 'none'}
      onRequestClose={() => closeWith('request')}
      // iOS-only, and the moment the window above finally closes.
      onDismiss={() => {
        setPresented(false);
        notePickerDismissed();
      }}>
      <Pressable
        style={styles.backdrop}
        onPress={handleBackdropPress}
        // Already closing: stop the outgoing sheet from hit-testing at all, so a
        // tap meant for the launcher has the best chance of reaching it.
        pointerEvents={visible ? 'auto' : 'none'}>
        <View style={styles.sheetWrap}>
          {/* Stop taps inside the sheet from dismissing it. */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            {body}
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.md,
      gap: 6,
    },
    // Web (Popover) body — the Popover supplies the card chrome + padding, so we
    // only need the inter-row spacing the sheet used to provide.
    webBody: {
      gap: 6,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
    heading: {
      flex: 1,
      fontSize: 16,
    },
    // Pinned in the sheet header (top-right) so it never scrolls off / gets cut.
    addBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    addBtnText: {
      color: c.accent,
      fontWeight: '700',
      fontSize: 13,
    },
    // The height cap is applied inline from `pickerListMaxHeight(viewportHeight)` — it depends on
    // the viewport, which a static StyleSheet can't see.
    options: {
      flexGrow: 0,
    },
    // The shared-circles group sits below the personal circle list, set apart by a
    // top divider so the two membership models read as distinct within one picker.
    sharedSection: {
      marginTop: 8,
      paddingTop: 4,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    // Shared by both group headers ("Move to" / "Shared circles") so the two membership models are
    // labelled identically and neither reads as the odd one out.
    sectionLabel: {
      paddingHorizontal: 12,
      paddingTop: 8,
      paddingBottom: 4,
      fontSize: 12,
      fontWeight: '600',
    },
    // Mirrors CircleList's option row so shared rows sit flush with the personal
    // circles above; the section heading and the trailing action tell them apart.
    sharedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
    },
    sharedRowActive: {
      backgroundColor: c.surfaceAlt,
    },
    // A shared-but-unjoined row is informational, not tappable — dim it so it never reads as an
    // available destination.
    sharedRowInert: {
      opacity: 0.6,
    },
    sharedNote: {
      fontSize: 12,
    },
    sharedEmpty: {
      paddingHorizontal: 12,
      paddingBottom: 8,
      fontSize: 12.5,
      lineHeight: 18,
    },
    sharedDot: {
      width: 12,
      height: 12,
      borderRadius: 6,
    },
    sharedText: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    sharedName: {
      fontSize: 15,
      flexShrink: 1,
    },
    // "✓ Remove" is the live/undo state — accent-weighted, matching the row's filled background.
    sharedRemove: {
      color: c.accent,
      fontSize: 14,
      fontWeight: '700',
    },
    // "+ Copy" is an offer, not a state, so it sits back in the muted tone. Same slot and metrics as
    // Remove so the two never shift the row's layout as it toggles.
    sharedCopy: {
      color: c.muted,
      fontSize: 14,
      fontWeight: '600',
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 4,
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
  });
