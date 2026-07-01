import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { importMessagesFromMac } from '@/lib/messages-handoff';

type Phase =
  | { status: 'connecting' }
  | { status: 'done'; added: number; updated: number }
  | { status: 'error'; message: string };

function resultMessage(added: number, updated: number): string {
  if (added > 0) return `Imported ${added} ${added === 1 ? 'person' : 'people'} from Messages`;
  if (updated > 0) return `Updated ${updated} ${updated === 1 ? 'person' : 'people'}`;
  return 'No new people in that export';
}

/**
 * Deep-link target for `dunbar://import?host=…&port=…&token=…` (expo-router
 * auto-registers it as `/import`). Fetches the CSV the Mac helper is serving on
 * the LAN and imports it; all heavy lifting lives in `messages-handoff.ts`.
 */
export default function ImportFromMac() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const { host, port, token } = useLocalSearchParams<{
    host?: string;
    port?: string;
    token?: string;
  }>();

  const [phase, setPhase] = useState<Phase>({ status: 'connecting' });

  // The helper is single-use; run the import exactly once per mount even if the
  // router re-renders with the same params.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let active = true;
    (async () => {
      try {
        const { added, updated } = await importMessagesFromMac({ host, port, token });
        if (active) setPhase({ status: 'done', added, updated });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong importing from your Mac.';
        if (active) setPhase({ status: 'error', message });
      }
    })();
    return () => {
      active = false;
    };
  }, [host, port, token]);

  // Dismiss reliably in both launch modes: when opened via deep link while the
  // app is already running there's history to pop; when the deep link cold-starts
  // the app the stack only holds this route, so fall back to entering the tabs.
  const done = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/today');
    }
  };

  return (
    <Screen scroll={false} contentStyle={styles.content}>
      <View style={styles.top}>
        {phase.status === 'connecting' ? (
          <>
            <ActivityIndicator size="large" color={c.accent} />
            <View style={styles.copy}>
              <Eyebrow>Messaging and Social</Eyebrow>
              <Display style={styles.headline}>
                Importing from your <DisplayEm>Mac.</DisplayEm>
              </Display>
              <Body style={styles.body}>
                Connecting to the helper on your Wi-Fi and reading your Messages export…
              </Body>
            </View>
          </>
        ) : phase.status === 'done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Messaging and Social</Eyebrow>
            <Display style={styles.headline}>
              {resultMessage(phase.added, phase.updated)}
            </Display>
            <Body style={styles.body}>
              These signals fold into your circles — frequency and last-contacted only, never the
              message text.
            </Body>
          </View>
        ) : (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Couldn&apos;t import</Eyebrow>
            <Display style={styles.headline}>
              Something went <DisplayEm>wrong.</DisplayEm>
            </Display>
            <Body style={styles.body}>{phase.message}</Body>
          </View>
        )}
      </View>

      {phase.status !== 'connecting' ? (
        <Button label="Done" onPress={done} />
      ) : null}
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      paddingVertical: Spacing.xxl,
    },
    top: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.xl,
    },
    copy: {
      alignItems: 'center',
      gap: Spacing.sm,
    },
    badge: {
      width: 76,
      height: 76,
      borderRadius: 38,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeMark: {
      color: c.white,
      fontSize: 38,
      lineHeight: 44,
    },
    headline: {
      textAlign: 'center',
      fontSize: 30,
      lineHeight: 36,
    },
    body: {
      textAlign: 'center',
      paddingHorizontal: Spacing.md,
    },
  });
