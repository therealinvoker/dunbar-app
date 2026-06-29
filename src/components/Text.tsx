import { StyleSheet, Text, type TextProps } from 'react-native';

import { Fonts, type Palette } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type BaseProps = TextProps & { children: React.ReactNode };

/** Large editorial serif headline (Newsreader). */
export function Display({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.display, style]} {...rest} />;
}

/** Inline italic serif emphasis, e.g. the word "mind" / "rhythm". */
export function DisplayEm({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.displayEm, style]} {...rest} />;
}

/** Uppercase tracked eyebrow label above headlines / sections. */
export function Eyebrow({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.eyebrow, style]} {...rest} />;
}

/** Standard body copy. */
export function Body({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.body, style]} {...rest} />;
}

/** Muted secondary / meta text. */
export function Muted({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.muted, style]} {...rest} />;
}

/** Bold name / row title. */
export function Title({ style, ...rest }: BaseProps) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={[styles.title, style]} {...rest} />;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    display: {
    fontFamily: Fonts.serif,
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.3,
    color: c.ink,
  },
  displayEm: {
    fontFamily: Fonts.serifItalic,
    fontStyle: 'italic',
    color: c.ink,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    color: c.faint,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    color: c.inkSecondary,
  },
  muted: {
    fontSize: 12.5,
    lineHeight: 18,
    color: c.muted,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: c.ink,
  },
});
