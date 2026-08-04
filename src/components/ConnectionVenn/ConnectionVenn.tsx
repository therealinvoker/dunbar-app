import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';

import { Muted } from '@/components/Text';
import { Fonts, Spacing } from '@/constants/theme';
import { useColors, useIsDark } from '@/hooks/use-theme';
import type { ConnectionOverlap } from '@/lib/connection-overlap';

/**
 * Sans family for the region-count numbers. An SVG `<text>` with no `font-family`
 * falls back to the browser default — a SERIF (Times) — on web, which clashes
 * with the app's sans UI. `react-native-svg` passes `fontFamily` straight to the
 * SVG `font-family` attribute, so on web a bare `'System'` wouldn't resolve in a
 * browser; use an explicit system-sans stack there and the app's sans token
 * (`Fonts.sans`) on native so the counts match the `Body`/`Muted` text.
 */
const COUNT_FONT_FAMILY =
  Platform.OS === 'web'
    ? 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
    : Fonts.sans;

type ConnectorColors = { contacts: string; calendar: string; messages: string };

// Distinct connector hues drawn from the two base palettes (blue accent / green
// sage / terracotta) so the three circles stay legible and on-brand in both
// light and dark. Semi-transparent fills let the overlaps read as darker lenses.
const LIGHT_CONNECTOR_COLORS: ConnectorColors = {
  contacts: '#2F6FE0',
  calendar: '#3E9B54',
  messages: '#C0714B',
};
const DARK_CONNECTOR_COLORS: ConnectorColors = {
  contacts: '#4C8DF0',
  calendar: '#5BB56F',
  messages: '#E09570',
};

type Props = {
  overlap: ConnectionOverlap;
  /** Side length of the square Venn canvas, in px. */
  size?: number;
};

const rad = (deg: number): number => (deg * Math.PI) / 180;

/**
 * A fixed-layout (non-proportional) 3-set Venn of the user's people by
 * connection type: Contacts, Calendar, and Messages. The three circles sit at
 * the vertices of an equilateral triangle so every pair overlaps and all three
 * share a center lens; each of the seven regions is labeled with its count, and
 * a legend below lists every connector with its full total.
 */
export function ConnectionVenn({ overlap, size = 280 }: Props) {
  const c = useColors();
  const dark = useIsDark();
  const connectorColors = dark ? DARK_CONNECTOR_COLORS : LIGHT_CONNECTOR_COLORS;

  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.26;
  // Distance from the canvas center to each circle center. Small enough that
  // adjacent circles overlap into readable lenses.
  const d = r * 0.55;

  const at = (angleDeg: number, dist: number): { x: number; y: number } => ({
    x: cx + dist * Math.cos(rad(angleDeg)),
    // SVG y grows downward, so negate the sine to keep 90° pointing up.
    y: cy - dist * Math.sin(rad(angleDeg)),
  });

  // Contacts upper-left, Calendar upper-right, Messages bottom.
  const contactsC = at(150, d);
  const calendarC = at(30, d);
  const messagesC = at(270, d);

  const onlyDist = d + r * 0.5;
  const pairDist = d * 0.66;

  const regions = [
    { key: 'onlyContacts', value: overlap.onlyContacts, ...at(150, onlyDist) },
    { key: 'onlyCalendar', value: overlap.onlyCalendar, ...at(30, onlyDist) },
    { key: 'onlyMessages', value: overlap.onlyMessages, ...at(270, onlyDist) },
    { key: 'contactsCalendar', value: overlap.contactsCalendar, ...at(90, pairDist) },
    { key: 'contactsMessages', value: overlap.contactsMessages, ...at(210, pairDist) },
    { key: 'calendarMessages', value: overlap.calendarMessages, ...at(330, pairDist) },
    { key: 'all', value: overlap.all, x: cx, y: cy },
  ] as const;

  const legend = [
    { key: 'contacts', label: 'Contacts', color: connectorColors.contacts, total: overlap.contactsTotal },
    { key: 'calendar', label: 'Calendar', color: connectorColors.calendar, total: overlap.calendarTotal },
    { key: 'messages', label: 'Messages', color: connectorColors.messages, total: overlap.messagesTotal },
  ] as const;

  const countFont = Math.max(12, Math.round(size * 0.05));

  return (
    <View style={styles.wrap}>
      <Svg width={size} height={size} accessibilityLabel="People by connection type">
        <Circle
          cx={contactsC.x}
          cy={contactsC.y}
          r={r}
          fill={connectorColors.contacts}
          fillOpacity={0.28}
          stroke={connectorColors.contacts}
          strokeWidth={1.5}
        />
        <Circle
          cx={calendarC.x}
          cy={calendarC.y}
          r={r}
          fill={connectorColors.calendar}
          fillOpacity={0.28}
          stroke={connectorColors.calendar}
          strokeWidth={1.5}
        />
        <Circle
          cx={messagesC.x}
          cy={messagesC.y}
          r={r}
          fill={connectorColors.messages}
          fillOpacity={0.28}
          stroke={connectorColors.messages}
          strokeWidth={1.5}
        />
        {regions.map((region) => (
          <SvgText
            key={region.key}
            x={region.x}
            y={region.y + countFont * 0.35}
            fill={region.value > 0 ? c.ink : c.faintest}
            fontFamily={COUNT_FONT_FAMILY}
            fontSize={countFont}
            fontWeight="700"
            textAnchor="middle">
            {region.value}
          </SvgText>
        ))}
      </Svg>

      <View style={styles.legend}>
        {legend.map((item) => (
          <View key={item.key} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: item.color }]} />
            <Muted style={styles.legendText}>
              {item.label} · {item.total}
            </Muted>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 14,
    marginTop: Spacing.md,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendText: {
    fontSize: 12.5,
  },
});
