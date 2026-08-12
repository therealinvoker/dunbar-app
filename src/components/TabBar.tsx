import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Polygon, Rect } from 'react-native-svg';

import { type Palette } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
// TEMPORARY (cold-start / bottom-nav diagnostic): stamp the tab-press instant and
// log `NAV press <route>` BEFORE emit/navigate. No-op when `UNDO_DEBUG` is off.
import { noteTabPress } from '@/lib/undo-debug';

const ICONS: Record<string, (active: boolean, c: Palette) => React.ReactNode> = {
  today: (a, c) => <TodayIcon active={a} c={c} />,
  circles: (a, c) => <CirclesIcon active={a} c={c} />,
  where: (a, c) => <CompassIcon active={a} c={c} />,
  insights: (a, c) => <InsightsIcon active={a} c={c} />,
  settings: (a, c) => <SettingsIcon active={a} c={c} />,
};

const LABELS: Record<string, string> = {
  today: 'Today',
  circles: 'Circles',
  where: 'Where',
  insights: 'Insights',
  settings: 'Settings',
};

/**
 * Custom bottom tabs. Laid out in normal document flow under the screen
 * content (not `position: 'absolute'`) so Circles/Today full-height pans
 * never cover the hit targets. Gesture-handler Pressables keep taps in the
 * same RNGH tree as those pans.
 */
export function TabBar({ state, navigation }: BottomTabBarProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  // On desktop/web the primary nav lives in the Electron top bar, so hide the in-app bottom bar
  // entirely (no double tab bar). Native mobile keeps it — and native keeps all tabs (incl. Where,
  // a native-only expo-maps map), so no per-route filtering is needed here anymore.
  if (Platform.OS === 'web') return null;
  const activeKey = state.routes[state.index]?.key;
  const routes = state.routes;
  return (
    <View style={[styles.wrap, { paddingBottom: insets.bottom || 12 }]}>
      <View style={styles.bar}>
        {routes.map((route) => {
          const active = route.key === activeKey;
          const color = active ? c.accent : c.faintest;
          const onPress = () => {
            // Stamp the press instant + log it BEFORE emit/navigate, so the span
            // to the destination screen's first commit can be measured.
            noteTabPress(route.name);
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!active && !event.defaultPrevented) navigation.navigate(route.name);
          };
          return (
            <Pressable
              key={route.key}
              style={styles.tab}
              onPress={onPress}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={LABELS[route.name] ?? route.name}>
              <View style={styles.icon}>{ICONS[route.name]?.(active, c)}</View>
              <Text style={[styles.label, { color }]}>{LABELS[route.name] ?? route.name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function TodayIcon({ active, c }: { active: boolean; c: Palette }) {
  const fg = active ? c.accent : c.faintest;
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Circle cx={10} cy={10} r={4} fill={fg} />
    </Svg>
  );
}

function CirclesIcon({ active, c }: { active: boolean; c: Palette }) {
  const fg = active ? c.accent : c.faintest;
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Circle cx={10} cy={10} r={8} stroke={fg} strokeWidth={1.6} fill="none" />
      <Circle cx={10} cy={10} r={3.5} stroke={fg} strokeWidth={1.6} fill="none" />
    </Svg>
  );
}

function CompassIcon({ active, c }: { active: boolean; c: Palette }) {
  const fg = active ? c.accent : c.faintest;
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Circle cx={10} cy={10} r={8} stroke={fg} strokeWidth={1.6} fill="none" />
      <Polygon points="10,4 12,10 10,16 8,10" fill={fg} />
    </Svg>
  );
}

function InsightsIcon({ active, c }: { active: boolean; c: Palette }) {
  const fg = active ? c.accent : c.faintest;
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Rect x={2} y={9} width={3} height={9} rx={1.5} fill={fg} />
      <Rect x={8.5} y={3} width={3} height={15} rx={1.5} fill={fg} />
      <Rect x={15} y={6} width={3} height={12} rx={1.5} fill={fg} />
    </Svg>
  );
}

function SettingsIcon({ active, c }: { active: boolean; c: Palette }) {
  const fg = active ? c.accent : c.faintest;
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Line x1={2} y1={6} x2={18} y2={6} stroke={fg} strokeWidth={1.8} strokeLinecap="round" />
      <Circle cx={13} cy={6} r={2.4} fill={c.bg} stroke={fg} strokeWidth={1.8} />
      <Line x1={2} y1={14} x2={18} y2={14} stroke={fg} strokeWidth={1.8} strokeLinecap="round" />
      <Circle cx={7} cy={14} r={2.4} fill={c.bg} stroke={fg} strokeWidth={1.8} />
    </Svg>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: {
      backgroundColor: c.surface,
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingTop: 10,
      paddingHorizontal: 8,
    },
    bar: {
      flexDirection: 'row',
    },
    tab: {
      flex: 1,
      alignItems: 'center',
      gap: 5,
    },
    icon: {
      height: 20,
      justifyContent: 'center',
    },
    label: {
      fontSize: 10,
      fontWeight: '600',
      letterSpacing: 0.2,
    },
  });
