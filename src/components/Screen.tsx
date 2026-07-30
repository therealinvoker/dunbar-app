import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { isDesktopEmbed } from '@/lib/desktop-embed';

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
  const padTop = insets.top + Spacing.lg;
  // Tab bar sits in document flow under the screen; only need normal content padding.
  // `tabBarPadding` is kept for call-site compatibility (was for the old floating bar).
  void tabBarPadding;
  const padBottom = Spacing.xl;

  if (!scroll) {
    return (
      <View style={[styles.bg, { paddingTop: padTop }, contentStyle]}>{children}</View>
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
      // Transparent in the desktop embed so the root Stack's slightly-translucent frost background
      // (windowFrostBg, ~90% opaque — see app/_layout.tsx) reads through the empty page and lets the
      // window vibrancy through; opaque themed bg on native + standalone web. Overlay routes that use
      // <Screen> inside a SidePanel/Dialog keep their own opaque surface behind this, so they stay solid.
      backgroundColor: isDesktopEmbed() ? 'transparent' : c.bg,
    },
    content: {
      paddingHorizontal: Spacing.xl,
    },
  });
