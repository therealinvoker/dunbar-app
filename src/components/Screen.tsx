import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  children: React.ReactNode;
  scroll?: boolean;
  contentStyle?: ViewStyle;
  /** extra bottom padding so content clears the floating tab bar */
  tabBarPadding?: boolean;
};

export function Screen({ children, scroll = true, contentStyle, tabBarPadding }: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const padTop = insets.top + Spacing.lg;
  const padBottom = (tabBarPadding ? 96 : Spacing.xl) + insets.bottom;

  if (!scroll) {
    return (
      <View style={[styles.bg, { paddingTop: padTop }, contentStyle]}>{children}</View>
    );
  }

  return (
    <ScrollView
      style={styles.bg}
      contentContainerStyle={[
        styles.content,
        { paddingTop: padTop, paddingBottom: padBottom },
        contentStyle,
      ]}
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
