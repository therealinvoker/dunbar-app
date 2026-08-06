import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Dialog } from '@/components/Dialog';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { InfoField } from '@/data/types';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { useUserProfile } from '@/hooks/use-user-profile';
import { FRIEND_UPDATE_BASE_URL } from '@/lib/config';
import { fetchWithTimeout } from '@/lib/fetch-timeout';
import {
  buildSubmitBody,
  prefillFieldValue,
  type FieldIncludes,
} from '@/lib/friend-update-response';
import { FIELD_CHIP_LABELS, INFO_FIELD_ORDER } from '@/lib/info-request';

/** What the public GET returns for a live request (see the website Worker). */
type RequestInfo = {
  requesterName: string;
  fields: InfoField[];
  knownName?: string;
};

/** Why a request can't be answered — mapped to friendly copy. */
type LoadErrorKind = 'not_found' | 'expired' | 'already_submitted' | 'offline';

/** Where the screen is in its lifecycle. */
type Phase =
  | { status: 'loading' }
  | { status: 'error'; kind: LoadErrorKind }
  | { status: 'ready'; request: RequestInfo }
  | { status: 'submitting'; request: RequestInfo }
  | { status: 'submit-error'; request: RequestInfo }
  | { status: 'done' };

/** Placeholder shown per requested field's editable input. */
const FIELD_PLACEHOLDERS: Record<InfoField, string> = {
  mailing_address: 'Street, city, state/province, postal code',
  birthday: 'M/D or M/D/YYYY',
  email: 'you@example.com',
  phone: '+1 555 123 4567',
};

/** Keyboard hint per field so the input is comfortable to fill in. */
const FIELD_KEYBOARD: Record<InfoField, 'default' | 'email-address' | 'phone-pad' | 'numbers-and-punctuation'> =
  {
    mailing_address: 'default',
    birthday: 'numbers-and-punctuation',
    email: 'email-address',
    phone: 'phone-pad',
  };

/** Map a GET error body / HTTP status to a friendly {@link LoadErrorKind}. */
function classifyLoadError(status: number, error: unknown): LoadErrorKind {
  if (error === 'expired') return 'expired';
  if (error === 'already_submitted') return 'already_submitted';
  if (status === 410) return 'already_submitted';
  return 'not_found';
}

/**
 * The RESPONDER screen: opened in-app when a friend who also has Dunbar taps a
 * `https://thedunbar.app/friend-update/<token>` universal link (routed here by
 * `+native-intent`). It reads which fields the requester asked for, pre-fills
 * each from the responder's OWN Profile with a per-field include toggle
 * (consent-first), and shares only what they choose in one POST — no web form,
 * no re-typing. The requester's app already polls `/answer` and applies the
 * result; this screen is purely the responder experience.
 */
export default function FriendUpdateRespond() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const token = typeof params.token === 'string' ? params.token : undefined;

  const { profile } = useUserProfile();
  const { name: userName } = useUserDisplayName();

  // Dismiss the screen. This route is commonly reached via a universal link that
  // COLD-STARTS the app (routed by `+native-intent`), so it's the only entry in
  // the stack — `router.back()` would be a no-op and trap the user on the "Shared"
  // / error screens (no way to hit Done). Fall back to the app home when there's
  // nothing to pop, matching the pattern in new-circle / sync-devices / import.
  const dismiss = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/today');
  };

  const [phase, setPhase] = useState<Phase>({ status: 'loading' });
  const [drafts, setDrafts] = useState<Partial<Record<InfoField, string>>>({});
  const [includes, setIncludes] = useState<FieldIncludes>({});
  const [nameDraft, setNameDraft] = useState('');

  // Fetch which fields are requested when the screen mounts (or the token
  // changes). Prefill each requested field from the responder's Profile and turn
  // every field on by default (they can toggle any off before sharing). All the
  // state updates live inside the async `load` callback (never synchronously in
  // the effect body) so a token change re-runs the fetch without cascading
  // renders.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!token) {
        setPhase({ status: 'error', kind: 'not_found' });
        return;
      }
      setPhase({ status: 'loading' });
      try {
        const res = await fetchWithTimeout(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/${token}`);
        const data: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          const errorCode = (data as { error?: unknown } | null)?.error;
          setPhase({ status: 'error', kind: classifyLoadError(res.status, errorCode) });
          return;
        }
        const body = (data ?? {}) as Partial<RequestInfo>;
        const fields = Array.isArray(body.fields)
          ? INFO_FIELD_ORDER.filter((f) => body.fields?.includes(f))
          : [];
        if (fields.length === 0) {
          setPhase({ status: 'error', kind: 'not_found' });
          return;
        }
        const request: RequestInfo = {
          requesterName: typeof body.requesterName === 'string' ? body.requesterName : '',
          fields,
          knownName: typeof body.knownName === 'string' ? body.knownName : undefined,
        };
        const nextDrafts: Partial<Record<InfoField, string>> = {};
        const nextIncludes: FieldIncludes = {};
        for (const field of fields) {
          nextDrafts[field] = prefillFieldValue(field, profile);
          nextIncludes[field] = true;
        }
        setDrafts(nextDrafts);
        setIncludes(nextIncludes);
        setNameDraft(userName.trim() || request.knownName || '');
        setPhase({ status: 'ready', request });
      } catch {
        if (!cancelled) setPhase({ status: 'error', kind: 'offline' });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // Profile / userName are read once at load to seed the editable drafts; we
    // intentionally don't re-fetch when they change (the user is editing here).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const request =
    phase.status === 'ready' || phase.status === 'submitting' || phase.status === 'submit-error'
      ? phase.request
      : null;

  // The user hasn't filled in their Profile at all — the fields still work, they
  // just start blank and the responder types them in.
  const profileEmpty = useMemo(
    () => !profile.phone && !profile.email && !profile.mailingAddress && !profile.birthday,
    [profile],
  );

  const toggleInclude = (field: InfoField) => {
    setIncludes((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  const setDraft = (field: InfoField, value: string) => {
    setDrafts((prev) => ({ ...prev, [field]: value }));
  };

  const canShare = useMemo(() => {
    if (!request) return false;
    // At least one included field must carry a value (name alone isn't a share).
    return request.fields.some((f) => includes[f] && (drafts[f] ?? '').trim().length > 0);
  }, [request, includes, drafts]);

  const share = async () => {
    if (!request || !token || !canShare) return;
    setPhase({ status: 'submitting', request });
    const submitBody = buildSubmitBody({
      fields: request.fields,
      drafts,
      includes,
      name: nameDraft,
    });
    try {
      const res = await fetchWithTimeout(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submitBody),
      });
      if (!res.ok) {
        // A 410 here means the request lapsed between load + submit — surface the
        // matching terminal state rather than a generic retry.
        if (res.status === 410) {
          const data: unknown = await res.json().catch(() => null);
          const errorCode = (data as { error?: unknown } | null)?.error;
          setPhase({ status: 'error', kind: classifyLoadError(res.status, errorCode) });
          return;
        }
        setPhase({ status: 'submit-error', request });
        return;
      }
      setPhase({ status: 'done' });
    } catch {
      setPhase({ status: 'submit-error', request });
    }
  };

  const errorCopy = (kind: LoadErrorKind): { title: string; body: string } => {
    switch (kind) {
      case 'expired':
        return {
          title: 'This request has expired',
          body: 'The link is no longer active. Ask your friend to send a new one from Dunbar.',
        };
      case 'already_submitted':
        return {
          title: 'Already shared',
          body: "You've already answered this request — your friend has your info.",
        };
      case 'offline':
        return {
          title: "Couldn't load the request",
          body: 'Check your connection and try again.',
        };
      case 'not_found':
      default:
        return {
          title: 'Request not found',
          body: "This link doesn't point to an active request. Ask your friend to send a new one.",
        };
    }
  };

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Shared via Dunbar</Eyebrow>

        {phase.status === 'loading' ? (
          <View style={styles.centerCard}>
            <ActivityIndicator color={c.accent} />
            <Muted style={styles.centerText}>Loading the request…</Muted>
          </View>
        ) : phase.status === 'error' ? (
          <>
            <Display style={styles.headline}>{errorCopy(phase.kind).title}</Display>
            <Muted style={styles.subhead}>{errorCopy(phase.kind).body}</Muted>
            <Pressable
              onPress={dismiss}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={styles.primaryBtn}>
              <Body style={styles.primaryBtnText}>Close</Body>
            </Pressable>
          </>
        ) : phase.status === 'done' ? (
          <>
            <Display style={styles.headline}>Shared</Display>
            <Muted style={styles.subhead}>
              Your info will update on their side automatically — nothing else to do.
            </Muted>
            <Pressable
              onPress={dismiss}
              accessibilityRole="button"
              accessibilityLabel="Done"
              style={styles.primaryBtn}>
              <Body style={styles.primaryBtnText}>Done</Body>
            </Pressable>
          </>
        ) : request ? (
          <>
            <Display style={styles.headline}>
              {request.requesterName ? (
                <>
                  <DisplayEm>{request.requesterName}</DisplayEm> would like your details.
                </>
              ) : (
                <>
                  Someone would like your <DisplayEm>details</DisplayEm>.
                </>
              )}
            </Display>
            <Muted style={styles.subhead}>
              {request.requesterName ? `${request.requesterName} is` : 'A friend is'} asking you to
              share the following with them through Dunbar. You choose exactly what to send.
            </Muted>

            {profileEmpty ? (
              <Muted style={styles.hint}>
                Your Profile is empty, so nothing is pre-filled — just type in what you want to
                share below.
              </Muted>
            ) : null}

            <View style={styles.field}>
              <Eyebrow style={styles.label}>Your name</Eyebrow>
              <TextInput
                value={nameDraft}
                onChangeText={setNameDraft}
                placeholder="Your name"
                placeholderTextColor={c.faintest}
                autoCapitalize="words"
                accessibilityLabel="Your name"
                style={styles.input}
              />
            </View>

            {request.fields.map((field) => {
              const included = !!includes[field];
              return (
                <View key={field} style={styles.field}>
                  <View style={styles.fieldHeader}>
                    <Eyebrow style={styles.label}>{FIELD_CHIP_LABELS[field]}</Eyebrow>
                    <Pressable
                      onPress={() => toggleInclude(field)}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: included }}
                      accessibilityLabel={`Share ${FIELD_CHIP_LABELS[field]}`}
                      style={[styles.toggle, included && styles.toggleOn]}>
                      <Body style={[styles.toggleText, included && styles.toggleTextOn]}>
                        {included ? 'Sharing' : 'Hidden'}
                      </Body>
                    </Pressable>
                  </View>
                  <TextInput
                    value={drafts[field] ?? ''}
                    onChangeText={(v) => setDraft(field, v)}
                    editable={included}
                    placeholder={FIELD_PLACEHOLDERS[field]}
                    placeholderTextColor={c.faintest}
                    keyboardType={FIELD_KEYBOARD[field]}
                    autoCapitalize={field === 'email' ? 'none' : 'sentences'}
                    autoCorrect={field !== 'email'}
                    accessibilityLabel={FIELD_CHIP_LABELS[field]}
                    style={[styles.input, !included && styles.inputDisabled]}
                  />
                </View>
              );
            })}

            {phase.status === 'submit-error' ? (
              <Muted style={styles.errorText}>
                Something went wrong sharing that. Please try again.
              </Muted>
            ) : null}

            <Pressable
              onPress={share}
              disabled={!canShare || phase.status === 'submitting'}
              accessibilityRole="button"
              accessibilityLabel="Share"
              style={[
                styles.primaryBtn,
                (!canShare || phase.status === 'submitting') && styles.primaryBtnDisabled,
              ]}>
              {phase.status === 'submitting' ? (
                <ActivityIndicator color={c.white} />
              ) : (
                <Body style={styles.primaryBtnText}>
                  {phase.status === 'submit-error' ? 'Try again' : 'Share'}
                </Body>
              )}
            </Pressable>
            {!canShare ? (
              <Muted style={styles.hint}>Include at least one detail to share.</Muted>
            ) : null}
          </>
        ) : null}
      </Screen>
    </View>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `_layout`); native keeps the bottom-sheet content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={dismiss} fullHeight label="Shared via Dunbar">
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
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.md,
    },
    hint: {
      fontSize: 12,
      color: c.faint,
      marginTop: 6,
    },
    centerCard: {
      marginTop: Spacing.xxl,
      alignItems: 'center',
      gap: Spacing.md,
      padding: Spacing.xl,
    },
    centerText: {
      fontSize: 14,
    },
    field: {
      gap: 8,
      marginTop: Spacing.lg,
    },
    fieldHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    label: {
      fontSize: 11,
    },
    toggle: {
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    toggleOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    toggleText: {
      fontSize: 12,
      fontWeight: '600',
      color: c.muted,
    },
    toggleTextOn: {
      color: c.white,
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
    inputDisabled: {
      opacity: 0.4,
    },
    errorText: {
      marginTop: Spacing.md,
      fontSize: 13,
      color: c.danger,
    },
    primaryBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 48,
      marginTop: Spacing.lg,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    primaryBtnDisabled: {
      opacity: 0.45,
    },
    primaryBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });
