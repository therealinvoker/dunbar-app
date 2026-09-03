import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, Pressable, type ScrollView, Share, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { CircleRhythmList } from '@/components/CircleRhythmList';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { requestOpenConnectSync, requestOpenSync } from '@/components/DesktopNavBridge';
import { EmailClientPicker } from '@/components/EmailClientPicker';
import { InputDialog } from '@/components/InputDialog';
import { InvitePicker } from '@/components/InvitePicker';
import { Screen } from '@/components/Screen';
import { SettingsTour } from '@/components/SettingsTour';
import { BuildInfoCard } from '@/components/BuildInfoCard';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { TextClientPicker } from '@/components/TextClientPicker';
import { Toggle } from '@/components/Toggle';
import {
  type CircleKey,
  circlePaletteFor,
  type CircleTheme,
  lightCardLift,
  type Palette,
  Radius,
  RING_KEYS,
  Spacing,
} from '@/constants/theme';
import { resetDatabaseSync } from '@/data/init';
import {
  listPeople,
  resortCirclesByQuota,
  setCadenceDaysForCircle,
  setSetting,
  undoRecordedAction,
} from '@/data/repository';
import {
  useCadenceDays,
  useDuplicateCandidates,
  useImportEvents,
  usePairedDesktop,
  useRecentActions,
  useRemovedPeopleCount,
  useSetting,
} from '@/hooks/use-dunbar-data';
import { LOCATION_ROW_SUPPORTED, useLocationSetting } from '@/hooks/use-location-setting';
import { formatRelative } from '@/lib/format';
import { actionKindLabel, actionSubtitle, isActionUndoable } from '@/lib/action-history';
import {
  buildImportHistoryRows,
  historyExpanderLabel,
  importEventSummary,
  importEventTitle,
} from '@/lib/import-history';
import { resetAppRunCount } from '@/hooks/use-onboarding-hints';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { advanceTourToClosing, resetTourPhase, useTourPhase } from '@/hooks/use-circles-tour-phase';
import { captureEvent } from '@/lib/analytics';
import {
  ANALYTICS_OPT_OUT_SETTING,
  isAnalyticsOn,
  setAnalyticsConsent,
} from '@/lib/analytics/consent';
import { type LocationRowState } from '@/lib/added-location';
import { getDisplayVersion } from '@/lib/app-version';
import { CIRCLES_TOUR_FLAG_KEY, type SettingsTourStep } from '@/lib/circles-tour';
import { isDesktopShell } from '@/lib/desktop-shell';
import {
  DIAGNOSTICS_OPT_OUT_SETTING,
  isDiagnosticsOn,
  setDiagnosticsConsent,
} from '@/lib/diagnostics/consent';
import {
  EMAIL_CLIENT_SETTING_KEY,
  emailClientById,
  type EmailClientId,
  parseEmailClientId,
  setPreferredEmailClient,
} from '@/lib/email-client';
import { REPLAY_TIPS_FLAG_RESETS } from '@/lib/replay-tips';
import {
  DEFAULT_TEXT_CHANNEL_SETTING_KEY,
  type DefaultTextChannel,
  parseDefaultTextChannel,
  setDefaultTextChannel,
} from '@/lib/text-client';
import {
  setCircleTheme,
  setThemePref,
  type ThemePref,
  useCircleMap,
  useCircleTheme,
  useColors,
  useIsDark,
  useThemedStyles,
  useThemePref,
} from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { isBirthdayEnabled } from '@/lib/birthdays';
import { clearPairedDesktop } from '@/lib/paired-desktop';
import { syncDailyNudge } from '@/lib/notifications';
import {
  customRhythmPrompt,
  parseCustomRhythmDays,
  REACH_OUT_RHYTHM_DESCRIPTION,
  REACH_OUT_RHYTHM_LABEL,
} from '@/lib/reach-out-rhythm';
import {
  isRhythmNudgeOn,
  pausedValueForRhythmNudge,
  RHYTHM_NUDGE_DESCRIPTION,
  RHYTHM_NUDGE_LABEL,
  RHYTHM_NUDGE_SETTING,
} from '@/lib/rhythm-nudge';
// TEMPORARY (cold-start / bottom-nav diagnostic): log this tab's first commit +
// the span since the last tab press. No-op when `UNDO_DEBUG` is off.
import { noteScreenMount } from '@/lib/undo-debug';

const THEME_OPTIONS: { key: ThemePref; label: string }[] = [
  { key: 'system', label: 'System' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
];

/** The four rings previewed on each palette swatch (Inner → Acquaintances). */
const PALETTE_PREVIEW_KEYS = RING_KEYS;

/**
 * The "Messaging app" row value for the current global default. An unset value
 * behaves like `'ask'` (the send-time popup picker), so it reads "Ask me" too.
 */
function messagingAppLabel(channel: DefaultTextChannel | undefined): string {
  if (channel === 'messages') return 'Messages';
  if (channel === 'whatsapp') return 'WhatsApp';
  return 'Ask me';
}

const PALETTE_OPTIONS: { key: CircleTheme; label: string }[] = [
  { key: 'earthtone', label: 'Earthtone' },
  { key: 'bright', label: 'Bright' },
];

/**
 * Appearance controls. Two independent axes: the light/dark axis follows the OS
 * or is forced, and the named color palette (Earthtone / Bright) drives the
 * circle ring colors. They compose freely, so both are offered side by side.
 */
function ThemeSelector() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const pref = useThemePref();
  const circleTheme = useCircleTheme();
  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      <View style={styles.themeHeader}>
        <Title style={styles.rowTitle}>Theme</Title>
        <Muted style={styles.rowSub}>Match your phone, or force light or dark</Muted>
      </View>
      <View style={styles.segments}>
        {THEME_OPTIONS.map((opt) => {
          const active = pref === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => setThemePref(opt.key)}
              style={[styles.segment, active && styles.segmentActive]}>
              <Body style={[styles.segmentText, active && styles.segmentTextActive]}>
                {opt.label}
              </Body>
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.themeHeader, styles.paletteHeader]}>
        <Title style={styles.rowTitle}>Circle colors</Title>
        <Muted style={styles.rowSub}>Warm Earthtone, or a bold Bright look on white</Muted>
      </View>
      <View style={styles.segments}>
        {PALETTE_OPTIONS.map((opt) => {
          const active = circleTheme === opt.key;
          const palette = circlePaletteFor(opt.key);
          return (
            <Pressable
              key={opt.key}
              onPress={() => setCircleTheme(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${opt.label} circle colors`}
              style={[styles.paletteOption, active && styles.paletteOptionActive]}>
              <View style={styles.paletteSwatch}>
                {PALETTE_PREVIEW_KEYS.map((key) => (
                  <View
                    key={key}
                    style={[styles.paletteDot, { backgroundColor: palette[key].color }]}
                  />
                ))}
              </View>
              <Body style={[styles.segmentText, active && styles.paletteTextActive]}>
                {opt.label}
              </Body>
            </Pressable>
          );
        })}
      </View>
    </Card>
  );
}

/** Preset day-counts offered per circle for the reach-out rhythm. */
/**
 * The single consolidated Notifications card for Settings: the Birthdays
 * deep-link row on top, then the collapsible per-circle reach-out rhythm editor
 * (Never/preset/Custom days) with the Rhythm Nudge toggle — all inside ONE
 * bordered card, matching the single-card styling used elsewhere in Settings.
 */
function NotificationsCard({
  birthdayEnabled,
  onOpenBirthdays,
}: {
  birthdayEnabled: boolean;
  onOpenBirthdays: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const circleMap = useCircleMap();
  const [open, setOpen] = useState(false);
  const [customKey, setCustomKey] = useState<CircleKey | null>(null);
  const cadenceDays = useCadenceDays();

  // "Rhythm Nudge" is the inverse framing of the stored `paused` flag: ON means
  // nudges are active (not paused). Reading/writing goes through the shared
  // helper so the stored value keeps its original "paused" meaning.
  const nudgeOn = isRhythmNudgeOn(useSetting(RHYTHM_NUDGE_SETTING));

  const setNudgeOn = (next: boolean) =>
    void setSetting(RHYTHM_NUDGE_SETTING, pausedValueForRhythmNudge(next));

  const submitCustom = (value: string) => {
    const key = customKey;
    setCustomKey(null);
    if (!key) return;
    const days = parseCustomRhythmDays(value);
    if (days !== null) void setCadenceDaysForCircle(key, days);
  };

  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      <Pressable
        onPress={onOpenBirthdays}
        accessibilityRole="button"
        accessibilityLabel="Birthdays"
        style={styles.row}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>Birthdays</Title>
          <Muted style={styles.rowSub}>A morning nudge on a friend&apos;s birthday</Muted>
        </View>
        <Muted style={styles.rowValue}>{birthdayEnabled ? 'On' : 'Off'}</Muted>
        <Body style={styles.chevron}>›</Body>
      </Pressable>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={REACH_OUT_RHYTHM_LABEL}
        style={[styles.row, styles.divider]}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>{REACH_OUT_RHYTHM_LABEL}</Title>
          <Muted style={styles.rowSub}>{REACH_OUT_RHYTHM_DESCRIPTION}</Muted>
        </View>
        <Muted style={styles.rowValue}>{nudgeOn ? 'On' : 'Off'}</Muted>
        <Body style={[styles.chevron, open && styles.chevronOpen]}>›</Body>
      </Pressable>
      {open ? (
        <>
          {/* The Rhythm Nudge master switch lives INSIDE the expanded Reach-out
              rhythm editor (not as a redundant standalone row): the collapsed
              row above already summarizes its On/Off state, and expanding
              reveals the toggle alongside the per-circle cadence controls it
              governs. Reads/writes the same shared `paused` flag as before. */}
          <View style={[styles.row, styles.divider]}>
            <View style={styles.rowText}>
              <Title style={styles.rowTitle}>{RHYTHM_NUDGE_LABEL}</Title>
              <Muted style={styles.rowSub}>{RHYTHM_NUDGE_DESCRIPTION}</Muted>
            </View>
            <Toggle
              value={nudgeOn}
              onValueChange={setNudgeOn}
              accessibilityLabel={RHYTHM_NUDGE_LABEL}
            />
          </View>
          {/* The per-circle cadence rows are the SAME component the Today
              up-to-date card's dialog renders, so the two editors can't drift
              apart structurally — only this card's chrome around them differs. */}
          <CircleRhythmList onRequestCustom={setCustomKey} />
        </>
      ) : null}
      <InputDialog
        visible={customKey !== null}
        title="Custom rhythm"
        message={
          customKey
            ? customRhythmPrompt(circleMap[customKey]?.label ?? customKey)
            : undefined
        }
        placeholder="Days, e.g. 21"
        initialValue={customKey ? String(cadenceDays[customKey]) : ''}
        submitLabel="Save"
        keyboardType="number-pad"
        onCancel={() => setCustomKey(null)}
        onSubmit={submitCustom}
      />
    </Card>
  );
}

type Row = {
  title: string;
  sub?: string;
  value?: string;
  accent?: boolean;
  onPress?: () => void;
  /** Accessibility label for the row's tap target (defaults to `title`). */
  accessibilityLabel?: string;
};

/**
 * Wraps a settings section so the guided Settings walkthrough can scroll it into
 * view (via its reported content-relative offset) and draw a highlight ring
 * around it while it's the active step. A constant transparent border keeps the
 * layout stable whether or not it's highlighted.
 */
function TourAnchor({
  id,
  active,
  onMeasure,
  children,
}: {
  id: string;
  active: boolean;
  onMeasure: (id: string, y: number) => void;
  children: React.ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View
      onLayout={(e) => onMeasure(id, e.nativeEvent.layout.y)}
      style={[styles.anchor, active && styles.anchorActive]}>
      {children}
    </View>
  );
}

function SettingsGroup({ rows }: { rows: Row[] }) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      {rows.map((r, i) => (
        <Pressable
          key={r.title}
          onPress={r.onPress}
          accessibilityRole="button"
          accessibilityLabel={r.accessibilityLabel ?? r.title}
          style={[styles.row, i > 0 && styles.divider]}>
          <View style={styles.rowText}>
            <Title style={[styles.rowTitle, r.accent && { color: c.accent }]}>{r.title}</Title>
            {r.sub ? <Muted style={styles.rowSub}>{r.sub}</Muted> : null}
          </View>
          {r.value ? <Muted style={styles.rowValue}>{r.value}</Muted> : null}
          <Body style={styles.chevron}>›</Body>
        </Pressable>
      ))}
    </Card>
  );
}

/**
 * The Diagnostics opt-out, ON by default.
 *
 * The toggle reads and writes the SAME synced `settings` row the runtime gate
 * consults (`lib/diagnostics/consent.ts`), so it is not a display of the state —
 * it IS the state. `setDiagnosticsConsent` closes the in-memory gate before its
 * write resolves, which is what makes switching this off stop transmission
 * immediately rather than on the next launch. Because the row syncs, turning it
 * off here also turns it off on the paired Mac.
 *
 * The copy is deliberately specific about both halves — what is sent AND what
 * never is — because a vague "help improve Dunbar" next to this product's
 * on-device promise would read as a contradiction.
 */
function DiagnosticsCard() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const on = isDiagnosticsOn(useSetting(DIAGNOSTICS_OPT_OUT_SETTING));
  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>Diagnostics</Title>
          <Muted style={styles.rowSub}>
            Sends anonymous crash reports so problems get found and fixed — the kind of error and
            where it happened in Dunbar&apos;s code. Never your messages, contacts, notes or names.
          </Muted>
        </View>
        <Toggle
          value={on}
          onValueChange={(next) => void setDiagnosticsConsent(next)}
          accessibilityLabel="Diagnostics"
        />
      </View>
    </Card>
  );
}

/**
 * The product-analytics opt-out, ON by default — sibling to {@link DiagnosticsCard}.
 *
 * Reads and writes the SAME synced `settings` row the runtime gate consults
 * (`lib/analytics/consent.ts`), so the toggle IS the state, not a display of it.
 * `setAnalyticsConsent` closes the in-memory gate before its write resolves, so
 * switching this off stops capture immediately, not on the next launch; because
 * the row syncs, turning it off here also turns it off on the paired Mac.
 *
 * The events are deliberately non-PII (screen route templates, counts, platform,
 * an anonymous id) — never messages, contacts, notes or names — so the copy says
 * what is measured and what never leaves the device.
 */
function AnalyticsCard() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const on = isAnalyticsOn(useSetting(ANALYTICS_OPT_OUT_SETTING));
  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>Analytics</Title>
          <Muted style={styles.rowSub}>
            Shares anonymous usage — which screens are opened and which sources get connected — so
            Dunbar can see what helps and what to improve. Never your messages, contacts, notes or
            names.
          </Muted>
        </View>
        <Toggle
          value={on}
          onValueChange={(next) => {
            void setAnalyticsConsent(next);
            void captureEvent('settings_toggle_changed', { setting: 'analytics', enabled: next });
          }}
          accessibilityLabel="Analytics"
        />
      </View>
    </Card>
  );
}

/**
 * The reversible things the user did recently — merges, deletes and circle moves —
 * newest first, each with an Undo while it is still reversible. This is what makes
 * an accidental merge recoverable long after the transient "· Undo" snackbar has
 * gone: every such action durably logs its undo snapshot to `action_events`, and
 * tapping Undo here dispatches it back through the exact same `undoMerge` /
 * `undoHide` / re-`setCircle` the snackbar used. Once undone, the row greys out and
 * keeps a record ("Undone <when>") rather than vanishing.
 *
 * Rendered only when there IS an action to show, so a fresh install's History reads
 * as just the import log below rather than an empty "recent actions" shell.
 */
function RecentActionsCard() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const c = useColors();
  const actions = useRecentActions();
  const [undoing, setUndoing] = useState<string | null>(null);

  const onUndo = useCallback((id: string, summary: string) => {
    setUndoing(id);
    void undoRecordedAction(id)
      .then((ok) => {
        if (ok) showSuccessToast(`Undid: ${summary}`);
      })
      .finally(() => setUndoing(null));
  }, []);

  if (actions.length === 0) return null;

  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      {actions.map((event, i) => {
        const undoable = isActionUndoable(event);
        return (
          <View key={event.id} style={[styles.row, i > 0 && styles.divider]}>
            <View style={styles.rowText}>
              <Title style={[styles.rowTitle, styles.rowTitleQuiet, !undoable && { color: c.muted }]}>
                {event.summary}
              </Title>
              <Muted style={styles.rowSub}>
                {actionKindLabel(event.kind)} · {actionSubtitle(event)}
              </Muted>
            </View>
            {undoable ? (
              <Pressable
                onPress={() => onUndo(event.id, event.summary)}
                disabled={undoing === event.id}
                accessibilityRole="button"
                accessibilityLabel={`Undo: ${event.summary}`}
                hitSlop={8}
                style={styles.undoAction}>
                <Title style={[styles.undoActionText, { color: c.accent }]}>
                  {undoing === event.id ? 'Undoing…' : 'Undo'}
                </Title>
              </Pressable>
            ) : (
              <Muted style={styles.rowValue}>Undone</Muted>
            )}
          </View>
        );
      })}
    </Card>
  );
}

/**
 * A read-only log of the user's past imports (Contacts, Calendar, Spreadsheet,
 * WhatsApp, Instagram/Facebook, Messages) AND completed device syncs, most-recent
 * first, plus a one-line reassurance that re-importing is safe — Dunbar merges
 * people by contact (email / phone / name) on every import, so re-running one
 * never duplicates anyone. Counts are shown when the import path knew them;
 * otherwise the row shows just the friendly source and how long ago it happened.
 *
 * Only the newest few rows show by default (see `buildImportHistoryRows`); the
 * rest are one tap away. That is a DISPLAY limit only — every row stays in
 * `import_events`, because a complete record of past syncs is what makes this log
 * useful for diagnosing a sync that went wrong.
 */
function ImportHistoryCard() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const c = useColors();
  const events = useImportEvents();
  const [expanded, setExpanded] = useState(false);
  const rows = buildImportHistoryRows(events, { expanded });
  return (
    <>
      <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
        {rows.length === 0 ? (
          <View style={styles.row}>
            <Muted style={styles.rowSub}>No imports yet.</Muted>
          </View>
        ) : (
          rows.map((row, i) => {
            if (row.kind === 'more') {
              const label = historyExpanderLabel(row.hidden, expanded);
              return (
                <Pressable
                  key="import-history-toggle"
                  onPress={() => setExpanded((prev) => !prev)}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  // Announce the fold state itself, so a screen-reader user knows whether the list is
                  // currently truncated rather than inferring it from the label wording alone.
                  accessibilityState={{ expanded }}
                  accessibilityHint={
                    expanded
                      ? 'Collapses the import history back to the most recent entries'
                      : 'Expands the import history to show every recorded import and device sync'
                  }
                  style={[styles.row, i > 0 && styles.divider]}>
                  <View style={styles.rowText}>
                    <Title style={[styles.rowTitle, { color: c.accent }]}>{label}</Title>
                  </View>
                </Pressable>
              );
            }
            const { event } = row;
            const summary = importEventSummary(event);
            const when = formatRelative(event.createdAt);
            return (
              <View key={event.id} style={[styles.row, i > 0 && styles.divider]}>
                <View style={styles.rowText}>
                  <Title style={[styles.rowTitle, styles.rowTitleQuiet]}>
                    {importEventTitle(event)}
                  </Title>
                  {summary ? <Muted style={styles.rowSub}>{summary}</Muted> : null}
                </View>
                <Muted style={styles.rowValue}>{when}</Muted>
              </View>
            );
          })
        )}
      </Card>
      <Muted style={styles.reassurance}>
        Re-importing is safe — Dunbar merges by contact, so people won&apos;t be duplicated.
      </Muted>
    </>
  );
}

/**
 * The Privacy ▸ "On-device data" disclosure, written out per surface rather than
 * as one string with the device name swapped in — the two surfaces genuinely
 * disclose different things:
 *
 *   - The add-a-contact location stamp is iPhone-ONLY. `useAddedLocation` opens
 *     with `if (!isNative) return`, so a contact added on the Mac is never
 *     stamped and saying otherwise there would be false.
 *   - The basemap tiles come from CARTO only on the web/desktop map
 *     (`WhereMap.web.tsx`); the phone renders Apple MapKit.
 *
 * Both name the paired-device sync instead of claiming the data never leaves,
 * because it does leave: `readLocalSnapshot` selects every column of `people`,
 * `addedLat`/`addedLng` included, so the stamp rides the ordinary snapshot sync
 * to the paired Mac. It goes device-to-device over the LAN with no server in
 * between, which is what the copy says.
 *
 * Neither claims the user's OWN captured position is sent to a geocoder, because
 * it isn't — only typed Where queries and calendar venue strings/coordinates go
 * out (`forward-geocode.ts`, `meeting-guess-run.ts`). Over-disclosing here would
 * be its own inaccuracy.
 */
const PRIVACY_SUB_PHONE =
  'Your people, notes and history live on your iPhone. Pair a Mac and they sync directly between your two devices over your own network, with no server in between. Adding a contact by hand also notes where you are, to about a hundred metres — that reading never goes to a mapping service. Where searches and the venues on your calendar events do, so the map can place them.';

const PRIVACY_SUB_DESKTOP =
  'Your people, notes and history live on your Mac. Pair your iPhone and they sync directly between your two devices over your own network, with no server in between. Where searches and the venues on your calendar events go to OpenStreetMap so the map can place them, and the map tiles come from CARTO.';

/**
 * What the location row says in each of its three states. The `ask` and `blocked`
 * copy differs because the route out of them differs: `ask` still has an unspent
 * system prompt, while `blocked` can only be undone in iOS Settings. Promising a
 * decliner a trip to iOS Settings would be worse than useless — iOS lists an app
 * there only once it has actually requested, so they would arrive at a screen with
 * no Dunbar row on it.
 *
 * None of the three says "map", and none should. A stamp surfaces the person in the
 * avatar strip of a Where place search; `searchDisplayMarkers` never reads
 * `locationResults.people`, so it never becomes a pin.
 */
const LOCATION_ROW_SUB: Record<LocationRowState, string> = {
  granted:
    'Adding a contact by hand notes where you are, to about a hundred metres. Search that place on the Where tab and they’ll be listed there. Tap to change this in iOS Settings.',
  ask: 'Note where you are when you add a contact by hand, to about a hundred metres, so searching that place on the Where tab lists them. iOS will ask you to confirm.',
  blocked:
    'Location is off for Dunbar, so contacts you add by hand aren’t tied to a place. Tap to turn it back on in iOS Settings.',
};

/**
 * The affordance text where the neighbouring cards put a switch — what tapping
 * DOES, not merely what the permission currently is. `granted` and `blocked` both
 * hand the decision to iOS, so they name that destination and carry the on/off the
 * missing switch used to show. `ask` is the one state that acts in place, so it
 * names the act instead: Dunbar asks, iOS decides. Nothing here says Dunbar turns
 * the permission on or off, because it can't.
 */
const LOCATION_ROW_VALUE: Record<LocationRowState, string> = {
  granted: 'On · iOS Settings',
  ask: 'Ask iOS',
  blocked: 'Off · iOS Settings',
};

/**
 * Spoken label for the row. Losing the switch loses the state a screen reader used
 * to get for free from its checked/unchecked value, so each label states where the
 * permission stands AND what activating the row will do.
 */
const LOCATION_ROW_LABEL: Record<LocationRowState, string> = {
  granted: 'Location when adding people, on. Opens iOS Settings.',
  ask: 'Location when adding people, off. Asks iOS for permission.',
  blocked: 'Location when adding people, off. Opens iOS Settings.',
};

/**
 * Settings ▸ Privacy ▸ Location — the way back in after "Not now" on the soft-ask,
 * and the way out after "Allow". Before this row existed a decline was permanent:
 * `nextPrimingAction` skips forever once the flag is set, and nothing cleared it.
 *
 * A CHEVRON ROW, deliberately NOT the switch its neighbours use — please don't
 * "fix" it back. {@link DiagnosticsCard} and {@link AnalyticsCard} each write the
 * same synced settings row their runtime gate reads, so their switch IS the state
 * and it stays where the user puts it, on this device and on the paired Mac. This
 * row is the inverse on every count: it mirrors an OS permission Dunbar doesn't
 * own, it can't sync because that permission belongs to one device's iOS, and even
 * in `ask` — the only state that looks like a real toggle — the user can refuse the
 * system dialog and the switch would flip straight back to off on its own. An
 * affordance that can bounce back is the wrong affordance, and looking like the
 * neighbours is what made this row read as something Dunbar controls. So it uses
 * the ordinary {@link SettingsGroup} row instead: value text plus a chevron, like
 * Export my data. The visual divergence is the point.
 *
 * Renders nothing until the first permission read lands, so it never flashes a state
 * it then has to correct.
 */
function LocationCard() {
  const { state, activate } = useLocationSetting();
  if (state === null) return null;
  return (
    <SettingsGroup
      rows={[
        {
          title: 'Location when adding people',
          sub: LOCATION_ROW_SUB[state],
          value: LOCATION_ROW_VALUE[state],
          onPress: activate,
          accessibilityLabel: LOCATION_ROW_LABEL[state],
        },
      ]}
    />
  );
}

export default function Settings() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const router = useRouter();

  // Guided Settings walkthrough (second half of the first-run tour). The shared
  // tour phase (set when the Circles portion hands off) drives whether it runs;
  // the active step scrolls its section into view and highlights it.
  const tourPhase = useTourPhase();
  const scrollRef = useRef<ScrollView>(null);
  const anchorOffsets = useRef<Record<string, number>>({});
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null);

  // First-commit stamp for the tab-press → screen-mount span (diagnostic only).
  useEffect(() => {
    noteScreenMount('settings');
  }, []);

  const measureAnchor = useCallback((id: string, y: number) => {
    anchorOffsets.current[id] = y;
  }, []);

  const handleTourStep = useCallback((step: SettingsTourStep) => {
    setActiveAnchor(step.anchor);
    if (!step.anchor) {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    const y = anchorOffsets.current[step.anchor];
    if (y !== undefined) {
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 120), animated: true });
    }
  }, []);

  // Reaching the end of the Settings walkthrough hands off to the Circles
  // finale: switch the shared phase to `'closing'` and navigate back to Circles.
  // The completion flag is intentionally NOT set here — the finale card sets it
  // on dismissal.
  const enterClosing = useCallback(() => {
    setActiveAnchor(null);
    advanceTourToClosing();
    router.navigate('/(tabs)/circles');
  }, [router]);

  // Skip completes the whole tour outright: persist the flag and reset the phase.
  const skipTour = useCallback(() => {
    void setSetting(CIRCLES_TOUR_FLAG_KEY, '1');
    setActiveAnchor(null);
    resetTourPhase();
  }, []);

  const tourRunning = tourPhase === 'settings';

  const paused = (useSetting('paused') ?? '0') === '1';
  const hour = Number(useSetting('daily_reachout_hour') ?? '9');

  const birthdayRemindersEnabled = isBirthdayEnabled(useSetting('birthday_reminders_enabled'));

  const microsoftInterest = Number(useSetting('interest_microsoft') ?? '0');
  const instagramInterest = Number(useSetting('interest_instagram') ?? '0');

  const duplicateClusters = useDuplicateCandidates().clusters.length;

  const removedCount = useRemovedPeopleCount();

  const invitesSent = Number(useSetting('invites_sent') ?? '0');

  const [featureRequestOpen, setFeatureRequestOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [emailClientOpen, setEmailClientOpen] = useState(false);
  const [textChannelOpen, setTextChannelOpen] = useState(false);
  const [resortConfirmOpen, setResortConfirmOpen] = useState(false);
  const [unpairConfirmOpen, setUnpairConfirmOpen] = useState(false);

  // The paired-desktop record (null when unpaired). When paired, the "Your data" group shows a
  // status + Unpair row (§5); unpairing forgets the record so the phone stops auto-calling-home.
  const pairedDesktop = usePairedDesktop();

  const confirmUnpair = () => {
    setUnpairConfirmOpen(false);
    clearPairedDesktop();
    showSuccessToast('Devices unpaired');
  };

  // The chosen email app (undefined until picked); drives the Connections ▸ Email
  // row value and the pre-selected item when reopening the picker to change it.
  const chosenEmailClient = parseEmailClientId(useSetting(EMAIL_CLIENT_SETTING_KEY));

  const chooseEmailClient = (id: EmailClientId) => {
    setEmailClientOpen(false);
    void setPreferredEmailClient(id);
    showSuccessToast(`Email opens ${emailClientById(id).name}`);
  };

  // The global default messaging app (undefined until picked ⇒ behaves like the
  // send-time popup "Ask me"). Drives the "Messaging app" row value and the
  // pre-selected item when reopening the picker. A per-friend choice still wins
  // over this default on every single-friend send.
  const defaultTextChannel = parseDefaultTextChannel(useSetting(DEFAULT_TEXT_CHANNEL_SETTING_KEY));

  const chooseDefaultTextChannel = (channel: DefaultTextChannel) => {
    setTextChannelOpen(false);
    void setDefaultTextChannel(channel);
    showSuccessToast(
      channel === 'ask'
        ? 'Dunbar will ask each time'
        : `Texts open ${messagingAppLabel(channel)}`,
    );
  };

  // The user's own display name, used to sign the "information assistant"
  // outreach templates and shown as the Profile row's value. Empty until set.
  // The full profile (name, contact details, photo, link/unlink) is edited in
  // the slide-up Profile modal (`/profile`).
  const { name: userDisplayName } = useUserDisplayName();

  // Cadence is governed by the per-circle rhythm now; nudges run unless paused.
  // The "Rhythm Nudge" toggle (inside the Reach-out rhythm card) writes this
  // same `paused` flag, so the scheduler keeps respecting it exactly as before.
  useEffect(() => {
    syncDailyNudge({ enabled: true, paused, hour });
  }, [paused, hour]);

  const exportData = async () => {
    const people = await listPeople();
    const payload = JSON.stringify(
      { exportedAt: new Date().toISOString(), people },
      null,
      2,
    );
    try {
      await Share.share({ message: payload, title: 'Dunbar data export' });
    } catch {
      Alert.alert('Export', 'Could not open the share sheet on this device.');
    }
  };

  // Free-form feature request → best-effort PostHog event. Capture is fire-and-
  // forget and never throws, so we can confirm optimistically without a crash.
  const submitFeatureRequest = (text: string) => {
    const trimmed = text.trim();
    setFeatureRequestOpen(false);
    if (!trimmed) return;
    void captureEvent('feature_request', {
      text: trimmed,
      platform: Platform.OS,
      app_version: Constants.expoConfig?.version,
    });
    Alert.alert('Thanks!', 'Thanks — your request was sent.');
  };

  const comingSoon = () =>
    Alert.alert('Backup & sync', 'Sign in with Apple for encrypted backup is coming soon.');

  // Re-run the rank/quota circle sort on demand from Settings. This is the SAME
  // repository routine the first-import auto-sort and the new-source prompt use
  // (`resortCirclesByQuota`) — pinned/locked contacts stay put, and the current
  // per-circle quotas (e.g. Close = 10) take effect, so an over-full Close shrinks.
  // Fire-and-forget with its own error guard so a failure never crashes Settings.
  const confirmResort = () => {
    setResortConfirmOpen(false);
    void (async () => {
      try {
        await resortCirclesByQuota();
        showSuccessToast('Circles re-sorted');
      } catch {
        Alert.alert('Re-sort circles', 'Could not re-sort your circles right now. Please try again.');
      }
    })();
  };

  const replayTips = () => {
    // Re-run the ENTIRE first-run flow, exactly as a brand-new user sees it:
    // intro → connections → land in Circles with the guided tour. Reset the
    // first-run hint window (swipe/tap cues replay) and re-arm every one-time
    // tour/hint flag from REPLAY_TIPS_FLAG_RESETS, then clear `onboarding_complete`
    // so first-run gating (`src/app/index.tsx`) treats this as a fresh start.
    // Navigating to `/onboarding/welcome` WITHOUT `entry: 'settings'` keeps Welcome
    // in its real first-run mode ("Next" → tips → connect-sources with
    // `entry: 'onboarding'`), and completing connect-sources' "See my circles"
    // writes `onboarding_complete` back to '1' (see `finishOnboarding` in
    // onboarding/connect-sources.tsx) — so a finished replay leaves the user in the
    // normal completed state. `replace` (mirroring "Reset app &
    // start over") drops the Settings screen from the stack so the flow can't be
    // swiped back out of mid-way. Trade-off: if the user abandons before finishing,
    // `onboarding_complete` stays cleared and the next launch resumes first-run
    // until they complete it — inherent to genuinely re-running first run.
    resetAppRunCount();
    for (const { key, value } of REPLAY_TIPS_FLAG_RESETS) void setSetting(key, value);
    void setSetting('onboarding_complete', '0');
    router.replace('/onboarding/welcome');
  };

  const resetApp = () =>
    Alert.alert(
      'Reset app & start over',
      'This wipes all data on this device and replays first-run onboarding with fresh sample data. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: () => {
            resetDatabaseSync();
            router.replace('/onboarding/welcome');
          },
        },
      ],
    );

  return (
    <View style={styles.root}>
      <Screen tabBarPadding contentStyle={styles.content} scrollRef={scrollRef}>
        <Eyebrow>Dunbar</Eyebrow>
        <Display style={styles.headline}>Settings</Display>

        <TourAnchor id="invite" active={tourRunning && activeAnchor === 'invite'} onMeasure={measureAnchor}>
          <Pressable
            onPress={() => setInviteOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Invite a friend">
            <Card style={styles.inviteCard}>
              <View style={styles.inviteIcon}>
                <Body style={styles.inviteIconGlyph}>＋</Body>
              </View>
              <View style={styles.inviteText}>
                <Title style={styles.inviteTitle}>Invite a friend</Title>
                <Muted style={styles.inviteSub}>
                  {invitesSent > 0
                    ? `You've invited ${invitesSent} ${invitesSent === 1 ? 'friend' : 'friends'}`
                    : 'Share Dunbar with someone you care about'}
                </Muted>
              </View>
              <Body style={styles.inviteChevron}>›</Body>
            </Card>
          </Pressable>
        </TourAnchor>

        <Eyebrow style={styles.sectionLabel}>Profile</Eyebrow>
        <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
          <Pressable
            onPress={() => router.push('/profile')}
            accessibilityRole="button"
            accessibilityLabel="Edit your profile"
            style={styles.row}>
            <View style={styles.rowText}>
              <Title style={styles.rowTitle}>Profile</Title>
              <Muted style={styles.rowSub}>
                Your name, contact details and photo — used when Dunbar reaches out for you
              </Muted>
            </View>
            <Muted style={styles.rowValue}>{userDisplayName || 'Add'}</Muted>
            <Body style={styles.chevron}>›</Body>
          </Pressable>
        </Card>

        <Eyebrow style={styles.sectionLabel}>Assistant</Eyebrow>
        <SettingsGroup
          rows={[
            {
              title: 'Request info from a circle',
              sub: 'Ask a circle to share their address, birthday, email or phone',
              onPress: () => router.push('/request-info'),
            },
          ]}
        />

        <TourAnchor id="data" active={tourRunning && activeAnchor === 'data'} onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Your data</Eyebrow>
          <SettingsGroup
            rows={[
              {
                title: 'Connect sources',
                sub: 'Desktop sync · Instagram · Facebook · Contacts · Calendar',
                onPress: () => {
                  // Desktop (Electron web): reuse the shell's Connect & Sync overlay — the single
                  // connect/sync surface (sources + Full Disk Access + QR/LAN full-DB sync) — rather
                  // than the phone onboarding screen. Native mobile keeps its existing route.
                  if (Platform.OS === 'web') {
                    requestOpenConnectSync();
                    return;
                  }
                  router.push({
                    pathname: '/onboarding/connect-sources',
                    params: { entry: 'settings' },
                  });
                },
              },
              // Two-way "Sync devices": combine this phone with your Mac over Wi-Fi
              // (non-destructive union). On desktop (Electron web) this opens the shell's DEDICATED
              // native Sync devices overlay (QR + paste-link) via the guest→host counter; on native
              // mobile it keeps its own /sync-devices route (the phone shows the copyable link).
              {
                title: 'Pair devices',
                sub: 'Pair this phone with your Mac — nothing is deleted or duplicated',
                onPress: () => {
                  if (Platform.OS === 'web') {
                    requestOpenSync();
                    return;
                  }
                  router.push('/sync-devices');
                },
                accessibilityLabel: 'Pair devices',
              },
              // Paired devices status + unpair (§5). Only present once paired: shows "Paired · last
              // synced …" and forgets the record on tap → confirm, stopping the auto call-home on open.
              ...(pairedDesktop
                ? [
                    {
                      title: 'Paired devices',
                      sub: pairedDesktop.lastSyncedAt
                        ? `Paired with ${pairedDesktop.peerLabel} · last synced ${formatRelative(pairedDesktop.lastSyncedAt)}`
                        : `Paired with ${pairedDesktop.peerLabel}`,
                      value: 'Unpair',
                      onPress: () => setUnpairConfirmOpen(true),
                      accessibilityLabel: 'Paired devices — unpair',
                    },
                  ]
                : []),
              {
                title: 'Email',
                sub: 'Choose which app Dunbar opens to send email',
                value: chosenEmailClient ? emailClientById(chosenEmailClient).name : 'Choose',
                onPress: () => setEmailClientOpen(true),
                accessibilityLabel: 'Choose your email app',
              },
              {
                title: 'Messaging app',
                sub: 'Choose which app Dunbar opens to send texts',
                value: messagingAppLabel(defaultTextChannel),
                onPress: () => setTextChannelOpen(true),
                accessibilityLabel: 'Choose your messaging app',
              },
              {
                title: 'Clean up contacts',
                sub: 'Tidy names and numbers, merge duplicates',
                value: duplicateClusters > 0 ? String(duplicateClusters) : undefined,
                onPress: () => router.push('/duplicates'),
              },
              // Removing someone is a soft delete, so their history is still
              // here — this is the surface that brings them (and it) back.
              {
                title: 'Recently deleted',
                sub: 'Restore someone you removed',
                value: removedCount > 0 ? String(removedCount) : undefined,
                onPress: () => router.push('/recently-removed'),
                accessibilityLabel: 'Recently deleted people',
              },
            ]}
          />
        </TourAnchor>

        <TourAnchor id="circles" active={tourRunning && activeAnchor === 'circles'} onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Circles</Eyebrow>
          <SettingsGroup
            rows={[
              {
                title: 'Manage circles',
                sub: 'Drag to reorder, or add a new circle',
                onPress: () => router.push('/manage-circles'),
              },
              {
                title: 'Re-sort circles',
                sub: 'Reassign circles from your latest interactions (pinned contacts stay put)',
                onPress: () => setResortConfirmOpen(true),
                accessibilityLabel: 'Re-sort circles',
              },
            ]}
          />
        </TourAnchor>

        <TourAnchor
          id="rhythm"
          active={tourRunning && activeAnchor === 'rhythm'}
          onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Notifications</Eyebrow>
          <NotificationsCard
            birthdayEnabled={birthdayRemindersEnabled}
            onOpenBirthdays={() => router.push('/notification-birthdays')}
          />
        </TourAnchor>

        <TourAnchor
          id="appearance"
          active={tourRunning && activeAnchor === 'appearance'}
          onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Appearance</Eyebrow>
          <ThemeSelector />
        </TourAnchor>

        <TourAnchor id="privacy" active={tourRunning && activeAnchor === 'privacy'} onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Privacy</Eyebrow>
          <SettingsGroup
            rows={[
              {
                title: 'On-device data',
                // This bundle also ships as the Expo Web export the Mac shell
                // embeds, where "iPhone" is simply the wrong device to name —
                // and where a different set of facts is true. See the two
                // constants above.
                sub: isDesktopShell() ? PRIVACY_SUB_DESKTOP : PRIVACY_SUB_PHONE,
              },
              {
                title: 'Backup & sync',
                sub: 'Sign in with Apple to enable',
                onPress: comingSoon,
              },
              { title: 'Export my data', value: 'Share', onPress: exportData },
            ]}
          />
          {/* iPhone-only, for the same reason PRIVACY_SUB_DESKTOP omits the stamp:
              `useAddedLocation` returns early off-native, so the Mac never captures
              a location and has nothing to switch. */}
          {LOCATION_ROW_SUPPORTED ? <LocationCard /> : null}
          <DiagnosticsCard />
          <AnalyticsCard />
        </TourAnchor>

        <TourAnchor id="support" active={tourRunning && activeAnchor === 'support'} onMeasure={measureAnchor}>
          <Eyebrow style={styles.sectionLabel}>Support</Eyebrow>
          <SettingsGroup
            rows={[
              {
                title: 'Replay tips',
                sub: 'Show the intro and swipe & tap hints again',
                onPress: replayTips,
              },
              {
                title: 'Request a feature',
                sub: 'Tell us what you’d like Dunbar to do',
                onPress: () => setFeatureRequestOpen(true),
              },
            ]}
          />
        </TourAnchor>

        {__DEV__ ? (
          <>
            <Eyebrow style={styles.sectionLabel}>Developer</Eyebrow>
            <SettingsGroup
              rows={[
                {
                  title: 'Connection interest (this device)',
                  sub: `Microsoft/Outlook ${microsoftInterest} · Instagram ${instagramInterest} — global counts live in PostHog`,
                },
                {
                  title: 'Reset app & start over',
                  sub: 'Wipe data and replay first-run onboarding',
                  onPress: resetApp,
                },
              ]}
            />
          </>
        ) : null}

        <Eyebrow style={styles.sectionLabel}>History</Eyebrow>
        <RecentActionsCard />
        <ImportHistoryCard />

        {/* Always-visible build / OTA diagnostics: the running update's ID / channel /
            runtime, so the exact bundle a device is on can be confirmed and
            cross-referenced against the EAS dashboard (see BuildInfoCard). Sits beside
            the version footer, which shows the same app version. */}
        <Eyebrow style={styles.sectionLabel}>About</Eyebrow>
        <BuildInfoCard />

        <Muted style={styles.footer}>
          Dunbar v{getDisplayVersion()} · made for slow, steady friendship
        </Muted>

        <InputDialog
          visible={featureRequestOpen}
          title="Request a feature"
          message="What would make Dunbar better for you?"
          placeholder="Tell us what you’d like to see…"
          submitLabel="Send"
          autoCapitalize="sentences"
          multiline
          onCancel={() => setFeatureRequestOpen(false)}
          onSubmit={submitFeatureRequest}
        />

        <ConfirmDialog
          visible={resortConfirmOpen}
          title="Re-sort circles"
          message="Reassign everyone into circles based on your latest interactions. Pinned contacts stay put."
          confirmLabel="Re-sort"
          onConfirm={confirmResort}
          onCancel={() => setResortConfirmOpen(false)}
        />

        <ConfirmDialog
          visible={unpairConfirmOpen}
          title="Unpair this device?"
          message={`Dunbar will stop updating itself from ${pairedDesktop?.peerLabel ?? 'your Mac'} when you open the app. You can re-pair anytime by running Pair devices again.`}
          confirmLabel="Unpair"
          destructive
          onConfirm={confirmUnpair}
          onCancel={() => setUnpairConfirmOpen(false)}
        />

        <InvitePicker visible={inviteOpen} onClose={() => setInviteOpen(false)} />

        <EmailClientPicker
          visible={emailClientOpen}
          selectedId={chosenEmailClient}
          onSelect={chooseEmailClient}
          onCancel={() => setEmailClientOpen(false)}
        />

        <TextClientPicker
          visible={textChannelOpen}
          includeAsk
          selectedId={defaultTextChannel ?? 'ask'}
          heading="Default messaging app"
          subhead="Dunbar opens this app to send a text. A friend’s own choice always wins over this."
          onSelect={chooseDefaultTextChannel}
          onCancel={() => setTextChannelOpen(false)}
        />
      </Screen>

      {tourRunning ? (
        <SettingsTour onStep={handleTourStep} onComplete={enterClosing} onSkip={skipTour} />
      ) : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: c.bg,
  },
  content: {
    gap: 0,
  },
  // A constant transparent border keeps layout stable; the highlight adds only
  // color + wash while a section is the active walkthrough step.
  anchor: {
    borderRadius: Radius.lg,
    borderWidth: 2,
    borderColor: 'transparent',
    paddingHorizontal: 6,
    marginHorizontal: -6,
  },
  anchorActive: {
    borderColor: c.accent,
    backgroundColor: c.accentWash,
  },
  headline: {
    marginTop: Spacing.xs,
  },
  inviteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    marginTop: Spacing.lg,
    borderColor: c.accentSoft,
  },
  inviteIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.accent,
  },
  inviteIconGlyph: {
    color: c.white,
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '600',
  },
  inviteText: {
    flex: 1,
    gap: 3,
  },
  inviteTitle: {
    fontSize: 16,
    color: c.accent,
  },
  inviteSub: {
    fontSize: 12.5,
  },
  inviteChevron: {
    color: c.faintest,
    fontSize: 22,
    marginTop: -2,
  },
  sectionLabel: {
    marginTop: Spacing.xl,
    marginBottom: 10,
  },
  group: {
    overflow: 'hidden',
  },
  // Light-only lift so each grouped setting section separates from the Settings
  // background; shared with every other tab surface. The stronger border
  // carries the separation here (the group clips its own soft shadow via
  // `overflow: 'hidden'`), and dark mode is left flat/untouched.
  cardLight: lightCardLift(c),
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 15,
    paddingVertical: 14,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  rowText: {
    flex: 1,
    gap: 3,
  },
  rowTitle: {
    fontSize: 15,
  },
  // History rows (import log + recent actions) read as a quiet ledger, not a list
  // of headings — so their titles drop the shared 700 weight while every other
  // Settings row keeps it.
  rowTitleQuiet: {
    fontWeight: '400',
  },
  rowSub: {
    fontSize: 12.5,
  },
  rowValue: {
    color: c.muted,
    fontSize: 13,
  },
  undoAction: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    marginLeft: 8,
  },
  undoActionText: {
    fontSize: 14,
    fontWeight: '600',
  },
  themeHeader: {
    paddingHorizontal: 15,
    paddingTop: 14,
    paddingBottom: 4,
    gap: 3,
  },
  paletteHeader: {
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: c.border,
    marginTop: 4,
  },
  segments: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 15,
    paddingTop: 8,
    paddingBottom: 15,
  },
  paletteOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 9,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  paletteOptionActive: {
    borderColor: c.accent,
    backgroundColor: c.surfaceAlt,
  },
  paletteSwatch: {
    flexDirection: 'row',
    gap: 3,
  },
  paletteDot: {
    width: 9,
    height: 9,
    borderRadius: Radius.pill,
  },
  paletteTextActive: {
    color: c.ink,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  segmentActive: {
    backgroundColor: c.accent,
    borderColor: c.accent,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: c.muted,
  },
  segmentTextActive: {
    color: c.white,
  },
  chevron: {
    color: c.faintest,
    fontSize: 22,
    marginTop: -2,
  },
  chevronOpen: {
    transform: [{ rotate: '90deg' }],
  },
  footer: {
    textAlign: 'center',
    marginTop: Spacing.xxl,
    color: c.faintest,
  },
  reassurance: {
    fontSize: 12.5,
    marginTop: 8,
    paddingHorizontal: 4,
  },
  });
