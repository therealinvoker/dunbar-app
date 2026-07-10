import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { CirclesDiagram } from '@/components/CirclesDiagram';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useCircleColors, useThemedStyles } from '@/hooks/use-theme';

export default function Welcome() {
  const styles = useThemedStyles(makeStyles);
  const circleColors = useCircleColors();
  const rings = [
    { label: 'Acquaintances', r: 1, color: circleColors.acquaintances.color },
    { label: 'Friends', r: 0.72, color: circleColors.friends.color },
    { label: 'Close', r: 0.48, color: circleColors.close.color },
    { label: 'Inner', r: 0.28, color: circleColors.inner.color },
  ];
  const router = useRouter();
  // Opened from Settings → "Replay tips" as an intro replay (data already set
  // up), so finish by returning to where they came from rather than pushing the
  // full connect → review setup flow again.
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const isReplay = entry === 'settings';
  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Animated.View entering={FadeInDown.duration(700).delay(200)}>
          <Eyebrow style={styles.brand}>● Dunbar</Eyebrow>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(450)}>
          <Display style={styles.headline}>Keep the people who matter, close.</Display>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(800)}>
          <Body style={styles.body}>
            Anthropologist Robin Dunbar found our brains can only hold about 150 stable
            relationships. Left alone, other relationships become weak and drift.
          </Body>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(1100)}>
          <Body style={styles.body}>
            Dunbar is a multiplier for a healthy network. You decide who you keep closest, and we
            quietly nudge you before a friendship fades.
          </Body>
        </Animated.View>
      </View>

      <Animated.View entering={ZoomIn.duration(1200).delay(1450)} style={styles.diagram}>
        <CirclesDiagram rings={rings} size={300} labelOutset />
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(700).delay(2050)}>
        <Button
          label={isReplay ? 'Done' : 'Next'}
          onPress={() =>
            isReplay
              ? router.canGoBack()
                ? router.back()
                : router.replace('/(tabs)/today')
              : router.push('/onboarding/connect')
          }
        />
      </Animated.View>
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  top: {
    gap: Spacing.md,
  },
  brand: {
    color: c.accent,
    letterSpacing: 0.4,
    marginBottom: Spacing.sm,
  },
  headline: {
    fontSize: 34,
    lineHeight: 40,
  },
  body: {
    marginTop: 2,
  },
  diagram: {
    alignItems: 'center',
    marginVertical: Spacing.lg,
  },
  });
