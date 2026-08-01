import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useInsideDialog } from '@/components/Dialog/context';
import { useInsideSidePanel } from '@/components/SidePanel/context';
import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { desktopRailInset } from '@/lib/desktop-shell';

type Props = {
  children: React.ReactNode;
  scroll?: boolean;
  contentStyle?: ViewStyle;
  /** extra bottom padding when the tab bar used to float over content (now in-flow; keep small) */
  tabBarPadding?: boolean;
  /** optional scroll listener (only used when scroll is enabled) */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** scroll event cadence in ms; pairs with onScroll */
  scrollEventThrottle?: number;
  /** ref to the underlying ScrollView, e.g. to scroll back to top on demand */
  scrollRef?: React.RefObject<ScrollView | null>;
};

export function Screen({
  children,
  scroll = true,
  contentStyle,
  tabBarPadding,
  onScroll,
  scrollEventThrottle,
  scrollRef,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  // A Screen rendered inside a web SidePanel drawer must NOT reserve the rail
  // inset: the drawer sits on the right, clear of the left nav rail, so the
  // inset would only strand its content in a narrow right strip (see
  // SidePanel/context). Outside a drawer this is false and the inset applies.
  const insideSidePanel = useInsideSidePanel();
  // A Screen rendered inside a centered web Dialog (portaled to <body>) must also
  // skip the rail inset: the dialog is not behind the nav rail, so the inset would
  // squeeze the form into a narrow right strip and push its content past the card.
  const insideDialog = useInsideDialog();
  const padTop = insets.top + Spacing.lg;
  // Tab bar sits in document flow under the screen; only need normal content padding.
  // `tabBarPadding` is kept for call-site compatibility (was for the old floating bar).
  void tabBarPadding;
  const padBottom = Spacing.xl;
  // Desktop shell (Electron) only: the app <webview> spans the full window with the translucent nav
  // rail overlaid on its LEFT edge, so inset content past the rail (rail width + the normal gutter)
  // to keep every screen's header/content visible and clickable. 0 on native/standalone web (no-op).
  // Applied LAST in each style array so it wins over any caller `contentStyle` paddingLeft.
  const railInset = insideSidePanel || insideDialog ? 0 : desktopRailInset();
  const railInsetStyle: ViewStyle | null = railInset
    ? { paddingLeft: railInset + Spacing.xl }
    : null;

  if (!scroll) {
    return (
      <View style={[styles.bg, { paddingTop: padTop }, contentStyle, railInsetStyle]}>
        {children}
      </View>
    );
  }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.bg}
      contentContainerStyle={[
        styles.content,
        { paddingTop: padTop, paddingBottom: padBottom },
        contentStyle,
        railInsetStyle,
      ]}
      onScroll={onScroll}
      scrollEventThrottle={scrollEventThrottle ?? (onScroll ? 16 : undefined)}
      // Let taps on buttons (e.g. circle pickers) register on the first press
      // while the keyboard is open, instead of being swallowed to dismiss it.
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    bg: {
      flex: 1,
      backgroundColor: c.bg,
    },
    content: {
      paddingHorizontal: Spacing.xl,
    },
  });
