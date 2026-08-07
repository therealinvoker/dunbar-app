import * as SMS from 'expo-sms';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { BirthdayAssignPicker } from '@/components/BirthdayAssignPicker';
import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { NotificationScopeSheet } from '@/components/NotificationScopeSheet';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { Toggle } from '@/components/Toggle';
import { type CircleKey, lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint, setSetting } from '@/data/repository';
import { bumpVersion } from '@/data/store';
import { useAssistant } from '@/hooks/use-assistant';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { type PendingDelete } from '@/hooks/use-contact-selection';
import { usePeople, useSetting } from '@/hooks/use-dunbar-data';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useCircles, useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { BIRTHDAY_WISH_SUBJECT, buildBirthdayWish } from '@/lib/birthday-copy';
import type { UpcomingBirthdayContact } from '@/lib/birthdays';
import { resolveChannel } from '@/lib/broadcast';
import { emailOutcomeCountsAsSent } from '@/lib/email-client';
import { isCircleIncluded, parseScope, serializeScope } from '@/lib/circle-scope';
import {
  INSIGHTS_COMMIT_THRESHOLD,
  INSIGHTS_FAR_SWIPE_BAND,
  INTAKE_CIRCLE_KEY,
  neighborKey,
} from '@/lib/circles';
import { smsResultCountsAsSent } from '@/lib/composer-result';
import { initialsFromName } from '@/lib/format';
import { buildSmsUrl } from '@/lib/invite';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';

/**
 * Setting key backing the Insights ▸ Birthdays circle FILTER. Persists a
 * per-circle inclusion blob (see `@/lib/circle-scope`) so the card can be scoped
 * independently of the birthday-notification scope. Absent ⇒ the shared default
 * (every circle on except Network / the intake New inbox).
 */
export const INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING = 'insights_birthday_filter_scope';

/**
 * The shared contact multi-select state a host (the Insights screen) threads into
 * each list so long-press → Merge/Delete drives one bottom action bar across all
 * Insights lists. Optional so the list still renders standalone (swipe-move only).
 */
export type InsightsSelection = {
  selectionMode: boolean;
  selected: ReadonlySet<string>;
  removedIds: ReadonlySet<string>;
  pendingDeletes: Map<string, PendingDelete>;
  onEnterSelection: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onCancelDelete: (id: string) => void;
};

type Props = {
  /** Upcoming birthdays, soonest first (see `selectUpcomingBirthdayContacts`). */
  birthdays: UpcomingBirthdayContact[];
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
  /** Shared multi-select state from the host; omitted ⇒ swipe-move only. */
  selection?: InsightsSelection;
};

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "Jan 5" style short date for a 1-12 month / 1-31 day. */
export function birthdayDateLabel(month: number, day: number): string {
  const name = MONTH_ABBR[month - 1] ?? '';
  return name ? `${name} ${day}` : `${month}/${day}`;
}

/** "Today" / "Tomorrow" / "in N days" countdown for a whole-day offset. */
export function birthdayCountdownLabel(daysUntil: number): string {
  if (daysUntil <= 0) return 'Today';
  if (daysUntil === 1) return 'Tomorrow';
  return `in ${daysUntil} days`;
}

/**
 * Insights "Birthdays coming up": the contacts with a birthday in the next ~30
 * days, soonest first, each showing the date + a countdown. Every row supports
 * BOTH the Circles-style horizontal swipe-to-move between circles (shared
 * `useCircleSwipeMove` gesture + `usePendingCircleMoves` Undo strip) AND, when a
 * `selection` is supplied by the host, long-press multi-select (Merge/Delete via
 * the shared `useContactSelection` bar). Swipe is suspended while selecting so
 * the two never fight, and tap-to-open is preserved. The swipe uses the larger
 * Insights band geometry so crossing a circle takes a longer, deliberate drag.
 */
/** Where the "Wish all" run is in its lifecycle. */
type WishPhase = 'idle' | 'running' | 'done';

/** Tally of what a "Wish all" run produced. */
type WishResult = { sent: number; skipped: number; cancelled: boolean };

export function UpcomingBirthdays({ birthdays, onSelectFriend, selection }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circles = useCircles();
  const displayName = useDisplayName();
  const people = usePeople();
  // Assistant launcher for the "find birthdays" footer: a normal (all-contacts)
  // request pre-focused on birthday, so the pool is everyone missing a birthday.
  const { startAssistant, dialog: assistantDialog } = useAssistant();
  // Routes birthday-wish emails through the user's chosen email app (first-run
  // picker fires on the first email), with a system/mailto: fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — birthdays move between real rings + Network.
  const orderKeys = useMemo(
    () => circles.map((v) => v.key).filter((k) => k !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  const { width } = useWindowDimensions();
  const { pendingMoves, undoingIds, commitMove, undoMove } = usePendingCircleMoves();

  const handleMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey) => {
      commitMove({ id, from, to: target, name });
    },
    [commitMove],
  );

  // Per-id contact details (phone/email) for the "Send wishes" / "Wish all"
  // handoff — the birthday rows only carry name + circle, so resolve reach
  // details from the reactive people list.
  const contactById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);

  // Circle FILTER: a per-circle inclusion blob persisted under our own setting
  // key and read reactively so toggling in the sheet updates the list live.
  // Default (absent) ⇒ every circle on except Network / the intake inbox.
  const filterScope = parseScope(useSetting(INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING));
  const [filterOpen, setFilterOpen] = useState(false);
  // The manual counterpart to the Assistant footer below: search a friend by
  // name and attach their birthday yourself, without navigating to their card.
  const [addOpen, setAddOpen] = useState(false);

  // Circles the FILTER popover offers: the real rings + terminal Network group,
  // minus the transient intake ("New") inbox (not a user-managed circle).
  const scopeCircles = useMemo(
    () => circles.filter((v) => v.key !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  // Flip one circle's inclusion in the persisted filter scope; `useSetting`
  // re-reads the blob so the list updates live as toggles flip.
  const toggleFilterCircle = useCallback(
    (key: string, included: boolean) => {
      void setSetting(
        INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING,
        serializeScope({ ...filterScope, [key]: !included }),
      );
    },
    [filterScope],
  );

  const selectionMode = selection?.selectionMode ?? false;
  const removedIds = selection?.removedIds;
  const pendingDeletes = selection?.pendingDeletes;

  // The displayed list = upcoming birthdays kept in-scope by the circle filter.
  const filtered = useMemo(
    () => birthdays.filter((b) => isCircleIncluded(b.circle, filterScope)),
    [birthdays, filterScope],
  );

  // Whether a contact can be reached for a birthday wish (text preferred, email
  // fallback) — mirrors `resolveChannel(..., 'both')`.
  const reachOf = useCallback(
    (id: string, name: string) => {
      const person = contactById.get(id);
      return resolveChannel({ name, phone: person?.phone, email: person?.email }, 'both');
    },
    [contactById],
  );

  // Hide rows optimistically dropped by a merge/delete until the reactive list
  // reload drops them for real.
  const visible = useMemo(
    () => (removedIds && removedIds.size ? filtered.filter((b) => !removedIds.has(b.id)) : filtered),
    [filtered, removedIds],
  );

  const wishableCount = useMemo(
    () => filtered.filter((b) => reachOf(b.id, b.name) != null).length,
    [filtered, reachOf],
  );

  // ── Single-row "Send wishes": hand off to the composer. Text opens via the
  // sms: scheme; email routes through the user's chosen email app. ──
  const sendWishes = useCallback(
    async (id: string, name: string) => {
      const person = contactById.get(id);
      const channel = resolveChannel({ name, phone: person?.phone, email: person?.email }, 'both');
      if (!channel) {
        Alert.alert('No contact info', `Add a phone or email for ${name} to send birthday wishes.`);
        return;
      }
      const body = buildBirthdayWish(name);
      if (channel === 'email') {
        const result = await composeEmail({
          to: person!.email!,
          subject: BIRTHDAY_WISH_SUBJECT,
          body,
        });
        if (result && emailOutcomeCountsAsSent(result.outcome)) void addTouchpoint(id, 'email');
        else if (result?.outcome === 'unavailable')
          Alert.alert("Messaging isn't available here", 'Try this on a real device.');
        return;
      }
      const url = buildSmsUrl(person!.phone!, body);
      const ok = await Linking.canOpenURL(url).catch(() => false);
      if (!ok) {
        Alert.alert("Messaging isn't available here", 'Try this on a real device.');
        return;
      }
      const opened = await Linking.openURL(url).then(() => true).catch(() => false);
      if (opened) void addTouchpoint(id, 'text');
    },
    [contactById, composeEmail],
  );

  // ── "Wish all": cycle one native composer per filtered, reachable person. ──
  const [wishPhase, setWishPhase] = useState<WishPhase>('idle');
  const [wishProgress, setWishProgress] = useState(0);
  const [wishName, setWishName] = useState('');
  const [wishTotal, setWishTotal] = useState(0);
  const [wishResult, setWishResult] = useState<WishResult | null>(null);
  const wishCancelRef = useRef(false);

  const startWishAll = useCallback(async () => {
    if (wishPhase === 'running') return;
    const targets = filtered.filter((b) => reachOf(b.id, b.name) != null);
    if (targets.length === 0) return;

    wishCancelRef.current = false;
    setWishResult(null);
    setWishTotal(targets.length);
    setWishPhase('running');

    // Probe the SMS composer once up front; on the Simulator it's false and
    // every text is treated as skipped rather than silently logged (mirrors
    // message-circle). Email availability is handled by the chosen-client helper.
    const smsAvailable = await SMS.isAvailableAsync().catch(() => false);

    let sent = 0;
    let skipped = 0;
    for (let i = 0; i < targets.length; i += 1) {
      if (wishCancelRef.current) break;
      const b = targets[i];
      setWishProgress(i + 1);
      setWishName(b.name);

      const person = contactById.get(b.id);
      const channel = resolveChannel({ name: b.name, phone: person?.phone, email: person?.email }, 'both');
      const body = buildBirthdayWish(b.name);

      if (channel === 'text') {
        if (!smsAvailable || !person?.phone) {
          skipped += 1;
          continue;
        }
        const { result } = await SMS.sendSMSAsync([person.phone], body).catch(() => ({
          result: 'error' as const,
        }));
        if (smsResultCountsAsSent(result)) {
          await addTouchpoint(b.id, 'text');
          sent += 1;
        }
      } else if (channel === 'email') {
        if (!person?.email) {
          skipped += 1;
          continue;
        }
        const result = await composeEmail({
          to: person.email,
          subject: BIRTHDAY_WISH_SUBJECT,
          body,
        });
        if (result && emailOutcomeCountsAsSent(result.outcome)) {
          await addTouchpoint(b.id, 'email');
          sent += 1;
        } else if (!result || result.outcome === 'unavailable') {
          skipped += 1;
        }
      } else {
        skipped += 1;
      }
    }

    bumpVersion();
    setWishResult({ sent, skipped, cancelled: wishCancelRef.current });
    setWishPhase('done');
  }, [wishPhase, filtered, reachOf, contactById, composeEmail]);

  const cancelWishAll = useCallback(() => {
    wishCancelRef.current = true;
  }, []);

  const closeWishAll = useCallback(() => {
    setWishPhase('idle');
    setWishResult(null);
  }, []);

  const showActions = !selectionMode;

  // Shared wish-all progress card content — identical on native and web.
  const wishBody =
    wishPhase === 'running' ? (
      <>
        <ActivityIndicator color={c.accent} />
        <Title style={styles.wishCount}>
          Wishing {wishProgress} of {wishTotal}
        </Title>
        <Muted style={styles.wishName} numberOfLines={1}>
          {displayName(wishName)}
        </Muted>
        <Pressable
          onPress={cancelWishAll}
          accessibilityRole="button"
          accessibilityLabel="Cancel wishing"
          style={styles.wishCancel}>
          <Body style={styles.wishCancelText}>Cancel</Body>
        </Pressable>
      </>
    ) : (
      <>
        <Title style={styles.wishCount}>
          {wishResult?.cancelled ? 'Stopped early' : 'All done'}
        </Title>
        <Muted style={styles.wishName}>
          {wishResult && wishResult.sent > 0 ? `${wishResult.sent} wished` : 'Nothing sent'}
          {wishResult && wishResult.skipped > 0 ? ` · ${wishResult.skipped} skipped` : ''}
        </Muted>
        <Pressable
          onPress={closeWishAll}
          accessibilityRole="button"
          accessibilityLabel="Done wishing"
          style={styles.wishDone}>
          <Body style={styles.wishDoneText}>Done</Body>
        </Pressable>
      </>
    );

  return (
    <View>
      <View style={styles.headerRow}>
        <Eyebrow style={styles.sectionLabel}>Birthdays</Eyebrow>
        {showActions ? (
          <View style={styles.headerActions}>
            {wishableCount > 0 ? (
              <Pressable
                onPress={startWishAll}
                accessibilityRole="button"
                accessibilityLabel={`Wish all ${wishableCount} upcoming birthdays`}
                style={styles.action}>
                <Body style={styles.actionText}>🎉 Wish all</Body>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setAddOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Add a birthday for a friend"
              style={styles.action}>
              <Body style={styles.actionText}>+ Add</Body>
            </Pressable>
            <Pressable
              onPress={() => setFilterOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Filter birthdays by circle"
              style={styles.action}>
              <Body style={styles.actionText}>Filter</Body>
            </Pressable>
          </View>
        ) : null}
      </View>

      {filtered.length === 0 ? (
        <Muted style={styles.empty}>
          {birthdays.length === 0
            ? 'No birthdays in the next month. Birthdays appear here once your contacts sync brings them in — or tap Add to attach one yourself.'
            : 'No birthdays in the circles you\u2019ve selected. Tap Filter to include more circles.'}
        </Muted>
      ) : (
        <View style={styles.rows}>
          {visible.map((b) => {
            const pendingDel = pendingDeletes?.get(b.id);
            if (pendingDel) {
              return (
                <PendingDeleteStrip key={b.id} del={pendingDel} onUndo={selection!.onCancelDelete} />
              );
            }
            const pending = pendingMoves.get(b.id);
            if (pending) {
              return (
                <BirthdayMoveStrip
                  key={b.id}
                  move={pending}
                  undoing={undoingIds.has(b.id)}
                  onUndo={undoMove}
                />
              );
            }
            return (
              <BirthdayRow
                key={b.id}
                contact={b}
                orderKeys={orderKeys}
                width={width}
                onOpen={onSelectFriend}
                onMove={handleMove}
                selectionMode={selectionMode}
                selected={selection?.selected.has(b.id) ?? false}
                onToggle={selection?.onToggleSelect}
                onLongPress={selection?.onEnterSelection}
                canWish={reachOf(b.id, b.name) != null}
                onSendWishes={sendWishes}
              />
            );
          })}
        </View>
      )}

      {showActions ? (
        <Pressable
          onPress={() => startAssistant({ presetFields: ['birthday'] })}
          accessibilityRole="button"
          accessibilityLabel="Find your friends' birthdays with the assistant"
          style={styles.assistantFooter}>
          <Body style={styles.assistantFooterText}>🎂 Find your friends&apos; birthdays with ✦ Assistant</Body>
        </Pressable>
      ) : null}

      {/* Birthday circle filter. Web: a themed Popover anchored next to the Filter
          button (like the other desktop pickers, e.g. PrimaryEmailPicker) with a
          compact per-circle toggle list; native keeps the page-sheet Modal with
          the fuller NotificationScopeSheet. */}
      {Platform.OS === 'web' ? (
        <Popover visible={filterOpen} onClose={() => setFilterOpen(false)}>
          <View style={styles.filterBody}>
            <Eyebrow style={styles.filterEyebrow}>Birthdays</Eyebrow>
            <Title style={styles.filterHeading}>Filter by circle</Title>
            <Muted style={styles.filterSubhead}>
              Choose which circles appear in your upcoming birthdays.
            </Muted>
            <View style={styles.filterList}>
              {scopeCircles.map((circle, i) => {
                const included = isCircleIncluded(circle.key, filterScope);
                return (
                  <View key={circle.key} style={[styles.filterRow, i > 0 && styles.filterDivider]}>
                    <View style={[styles.filterDot, { backgroundColor: circle.color }]} />
                    <Title style={styles.filterRowLabel} numberOfLines={1}>
                      {circle.label}
                    </Title>
                    <Toggle
                      value={included}
                      onValueChange={() => toggleFilterCircle(circle.key, included)}
                      accessibilityLabel={`Show birthdays for ${circle.label}`}
                    />
                  </View>
                );
              })}
            </View>
            <Pressable
              onPress={() => setFilterOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Done filtering birthdays"
              style={styles.filterDone}>
              <Body style={styles.filterDoneText}>Done</Body>
            </Pressable>
          </View>
        </Popover>
      ) : (
        <Modal
          visible={filterOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setFilterOpen(false)}>
          {filterOpen ? (
            <NotificationScopeSheet
              eyebrow="Birthdays"
              headline="Filter by circle"
              subhead="Choose which circles appear in your upcoming birthdays."
              scopeSetting={INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING}
              scopeLabelPrefix="Show birthdays"
              scopeHint="On for every circle except Network by default. New circles start on."
              onChange={() => {}}
              onClose={() => setFilterOpen(false)}
            />
          ) : null}
        </Modal>
      )}

      {/* Wish-all progress. Web: a centered Dialog; native keeps the fade Modal. */}
      {Platform.OS === 'web' ? (
        <Dialog
          visible={wishPhase !== 'idle'}
          onClose={wishPhase === 'running' ? cancelWishAll : closeWishAll}
          label="Wish all">
          <Card style={styles.wishCard}>{wishBody}</Card>
        </Dialog>
      ) : (
        <Modal
          visible={wishPhase !== 'idle'}
          transparent
          animationType="fade"
          onRequestClose={wishPhase === 'running' ? cancelWishAll : closeWishAll}>
          <View style={styles.modalBackdrop}>
            <Card style={styles.wishCard}>{wishBody}</Card>
          </View>
        </Modal>
      )}

      {/* Mounted only while open so the picker's roster filter costs nothing on
          the Insights render path and each open starts from a clean draft. */}
      {addOpen ? <BirthdayAssignPicker visible onClose={() => setAddOpen(false)} /> : null}

      {assistantDialog}
      {emailClientPicker}
    </View>
  );
}

type RowProps = {
  contact: UpcomingBirthdayContact;
  orderKeys: readonly CircleKey[];
  width: number;
  onOpen?: (personId: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
  selectionMode: boolean;
  selected: boolean;
  onToggle?: (id: string) => void;
  onLongPress?: (id: string) => void;
  /** Whether the contact can be reached for a birthday wish (has phone or email). */
  canWish?: boolean;
  /** Open a prefilled birthday-wish composer for the contact. */
  onSendWishes?: (id: string, name: string) => void;
};

/**
 * A single birthday row: tap opens the person (or toggles it while multi-select
 * is active), press-and-hold enters multi-select, and a horizontal swipe moves
 * them between circles via the shared `useCircleSwipeMove` gesture. The swipe is
 * suspended in selection mode so it can't fight the tap-to-toggle.
 */
const BirthdayRow = memo(function BirthdayRow({
  contact,
  orderKeys,
  width,
  onOpen,
  onMove,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
  canWish,
  onSendWishes,
}: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();

  const name = displayName(contact.name);
  const date = birthdayDateLabel(contact.month, contact.day);
  const countdown = birthdayCountdownLabel(contact.daysUntil);

  const closerKey = neighborKey(orderKeys, contact.circle, 'closer');
  const distantKey = neighborKey(orderKeys, contact.circle, 'distant');

  const { pan, distantRevealKey, closerRevealKey, cardStyle, distantHintStyle, closerHintStyle } =
    useCircleSwipeMove({
      id: contact.id,
      name: contact.name,
      fromCircle: contact.circle,
      orderKeys,
      closerKey,
      distantKey,
      width,
      listIndex: 0,
      enabled: !selectionMode,
      commitThreshold: INSIGHTS_COMMIT_THRESHOLD,
      farSwipeBand: INSIGHTS_FAR_SWIPE_BAND,
      onMove,
    });

  return (
    <View style={styles.rowWrap}>
      {distantRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintRight,
            { backgroundColor: circleColors[distantRevealKey]?.tint ?? c.surfaceAlt },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[distantRevealKey]?.color ?? c.ink }]}>
            {`→  ${circleColors[distantRevealKey]?.label ?? distantRevealKey}`}
          </Body>
        </Animated.View>
      ) : null}
      {closerRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintLeft,
            { backgroundColor: circleColors[closerRevealKey]?.tint ?? c.surfaceAlt },
            closerHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[closerRevealKey]?.color ?? c.ink }]}>
            {`${circleColors[closerRevealKey]?.label ?? closerRevealKey}  ←`}
          </Body>
        </Animated.View>
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={cardStyle}>
          <Pressable
            onPress={() => (selectionMode ? onToggle?.(contact.id) : onOpen?.(contact.id))}
            onLongPress={() => onLongPress?.(contact.id)}
            accessibilityRole={selectionMode ? 'checkbox' : 'button'}
            accessibilityState={selectionMode ? { selected } : undefined}
            accessibilityLabel={
              selectionMode
                ? `${selected ? 'Deselect' : 'Select'} ${name}`
                : `${name}'s birthday ${countdown}, ${date}`
            }
            accessibilityHint={
              selectionMode
                ? undefined
                : 'Swipe to move between circles, or press and hold to select'
            }>
            <Card
              style={[
                styles.row,
                !isDark && styles.cardLight,
                selectionMode && selected && styles.rowSelected,
              ]}>
              {selectionMode ? (
                <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                  {selected ? <Body style={styles.selectMark}>✓</Body> : null}
                </View>
              ) : null}
              <Avatar id={contact.id} initials={initialsFromName(contact.name)} size={38} />
              <View style={styles.rowText}>
                <Title style={styles.name} numberOfLines={1}>
                  {name}
                </Title>
                <Muted style={styles.rowMeta} numberOfLines={1}>
                  {date}
                </Muted>
              </View>
              <View style={styles.rowTrailing}>
                <Body style={[styles.countdown, { color: c.accent }]}>{countdown}</Body>
                {!selectionMode && canWish && onSendWishes ? (
                  <Pressable
                    onPress={() => onSendWishes(contact.id, contact.name)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={`Send birthday wishes to ${name}`}
                    style={styles.wishChip}>
                    <Body style={styles.wishChipText}>Send wishes</Body>
                  </Pressable>
                ) : null}
              </View>
            </Card>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * The inline confirm strip shown in place of a birthday row while a move's Undo
 * is still available: the destination label + an Undo control (tap to reverse,
 * matching the Insights ▸ Drifting strip). Shows an "Undoing…" loader while the
 * revert is in flight.
 */
const BirthdayMoveStrip = memo(function BirthdayMoveStrip({
  move,
  undoing,
  onUndo,
}: {
  move: PendingMove;
  undoing: boolean;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const circles = useCircles();
  const order = useMemo(() => circles.map((v) => v.key), [circles]);
  const view = circleColors[move.to] ?? { color: c.faint, tint: c.surfaceAlt, label: move.to };
  const label = pendingMoveLabel(move.from, move.to, view.label, order);

  if (undoing) {
    return (
      <View
        style={[styles.strip, { backgroundColor: view.tint }]}
        accessibilityLabel="Undoing move">
        <ActivityIndicator size="small" color={view.color} />
        <Body style={[styles.stripLabel, { color: view.color }]}>Undoing…</Body>
      </View>
    );
  }

  return (
    <View
      style={[styles.strip, { backgroundColor: view.tint }]}
      accessibilityLabel={`Moving to ${view.label}. Tap Undo to reverse.`}>
      <Body style={[styles.stripLabel, { color: view.color }]} numberOfLines={1}>
        {label}
      </Body>
      <Pressable
        onPress={() => onUndo(move.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={`Undo move to ${view.label}`}>
        <Body style={[styles.stripUndo, { color: view.color }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a birthday row after a multi-select
 * delete commits: a red "Deleted <name>" band with Undo. The shared selection
 * hook defers the real hide until this dissolves, so tapping Undo restores it.
 */
const PendingDeleteStrip = memo(function PendingDeleteStrip({
  del,
  onUndo,
}: {
  del: PendingDelete;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  return (
    <View
      style={[styles.strip, { backgroundColor: c.dangerWash }]}
      accessibilityLabel={`Deleted ${del.name}. Tap Undo to restore.`}>
      <Body style={[styles.stripLabel, { color: c.danger }]} numberOfLines={1}>
        Deleted {displayName(del.name)}
      </Body>
      <Pressable
        onPress={() => onUndo(del.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Undo delete">
        <Body style={[styles.stripUndo, { color: c.danger }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: Spacing.xxl,
      marginBottom: 10,
    },
    action: {
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    actionText: {
      fontSize: 12,
      fontWeight: '600',
      color: c.accent,
    },
    sectionLabel: {
      marginTop: Spacing.xxl,
      marginBottom: 10,
    },
    empty: {
      marginTop: 4,
    },
    // ── Web-only compact filter popover body (native uses NotificationScopeSheet). ──
    filterBody: {
      paddingTop: 2,
    },
    filterEyebrow: {
      marginTop: 4,
    },
    filterHeading: {
      fontSize: 18,
      marginTop: 4,
    },
    filterSubhead: {
      fontSize: 13,
      marginTop: 6,
      marginBottom: Spacing.md,
    },
    filterList: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: Radius.md,
      overflow: 'hidden',
    },
    filterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 13,
      paddingVertical: 12,
    },
    filterDivider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    filterDot: {
      width: 12,
      height: 12,
      borderRadius: Radius.pill,
    },
    filterRowLabel: {
      flex: 1,
      fontSize: 15,
    },
    filterDone: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: Spacing.md,
    },
    filterDoneText: {
      fontWeight: '600',
      color: c.accent,
    },
    assistantFooter: {
      // Form-fit: size to its label instead of spanning the full column (mirrors
      // the other content-width Assistant CTAs). `flex-start` keeps it left-aligned
      // under the birthday list.
      alignSelf: 'flex-start',
      alignItems: 'center',
      marginTop: Spacing.md,
      paddingVertical: 11,
      paddingHorizontal: Spacing.lg,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    assistantFooterText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.accent,
    },
    rowTrailing: {
      alignItems: 'flex-end',
      gap: 6,
    },
    wishChip: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
    },
    wishChipText: {
      fontSize: 11.5,
      fontWeight: '600',
      color: c.accent,
    },
    modalBackdrop: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.xl,
      backgroundColor: 'rgba(0,0,0,0.35)',
    },
    wishCard: {
      alignSelf: 'stretch',
      alignItems: 'center',
      gap: Spacing.md,
      paddingVertical: Spacing.xl,
    },
    wishCount: {
      fontSize: 18,
    },
    wishName: {
      fontSize: 14,
      color: c.inkSecondary,
      textAlign: 'center',
    },
    wishCancel: {
      marginTop: Spacing.sm,
      paddingVertical: 10,
      paddingHorizontal: 24,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    wishCancelText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    wishDone: {
      marginTop: Spacing.sm,
      paddingVertical: 12,
      paddingHorizontal: 28,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    wishDoneText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    rows: {
      gap: 10,
    },
    rowWrap: {
      borderRadius: Radius.xl,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 11,
      paddingHorizontal: 13,
    },
    // Light-only lift so each birthday card separates from the Insights
    // background; shared with every other tab surface. The stronger border
    // carries the separation here (the `rowWrap` clips the soft shadow), and
    // dark mode is left flat/untouched.
    cardLight: lightCardLift(c),
    rowSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    rowMeta: {
      fontSize: 12,
      color: c.faint,
    },
    countdown: {
      fontSize: 13,
      fontWeight: '700',
    },
    selectDot: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectDotOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    selectMark: {
      color: c.white,
      fontSize: 13,
      lineHeight: 16,
      fontWeight: '700',
    },
    hint: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.xl,
    },
    hintRight: {
      justifyContent: 'flex-start',
    },
    hintLeft: {
      justifyContent: 'flex-end',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    strip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.xl,
    },
    stripLabel: {
      flex: 1,
      fontSize: 13.5,
      fontWeight: '600',
    },
    stripUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
  });
