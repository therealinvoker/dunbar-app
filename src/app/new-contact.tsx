import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import {
  CIRCLE_KEYS,
  CircleColors,
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { createManualPerson } from '@/data/repository';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

export default function NewContact() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [circle, setCircle] = useState<CircleKey>('network');
  const [saving, setSaving] = useState(false);

  const canSave = name.trim().length > 0 && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const id = await createManualPerson({
      name,
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      circle,
    });
    if (id) router.replace(`/person/${id}`);
    else router.back();
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.close}>
          <Body style={styles.closeText}>‹ Close</Body>
        </Pressable>

        <Eyebrow>Add someone</Eyebrow>
        <Display style={styles.headline}>
          New <DisplayEm>contact</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>
          Add a person by hand — the only required field is a name.
        </Muted>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Name</Eyebrow>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Full name"
            placeholderTextColor={c.faintest}
            autoCapitalize="words"
            autoFocus
            returnKeyType="next"
            style={styles.input}
          />
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Phone</Eyebrow>
          <TextInput
            value={phone}
            onChangeText={setPhone}
            placeholder="Add phone"
            placeholderTextColor={c.faintest}
            keyboardType="phone-pad"
            style={styles.input}
          />
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Email</Eyebrow>
          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="Add email"
            placeholderTextColor={c.faintest}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Circle</Eyebrow>
          <View style={styles.selector}>
            {CIRCLE_KEYS.map((key) => {
              const active = key === circle;
              return (
                <Pressable
                  key={key}
                  onPress={() => setCircle(key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[styles.segment, active && { backgroundColor: CircleColors[key].color }]}>
                  <Body
                    numberOfLines={1}
                    style={[styles.segmentText, active && styles.segmentTextActive]}>
                    {CircleColors[key].shortLabel}
                  </Body>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Pressable
          onPress={save}
          disabled={!canSave}
          accessibilityRole="button"
          style={[styles.saveBtn, !canSave && styles.saveBtnDisabled]}>
          <Body style={styles.saveBtnText}>Add contact</Body>
        </Pressable>
      </Screen>
    </View>
  );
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
    close: {
      alignSelf: 'flex-start',
      marginLeft: -Spacing.xs,
      marginBottom: Spacing.md,
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.xs,
    },
    closeText: {
      color: c.muted,
      fontSize: 15,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    field: {
      gap: 8,
      marginTop: Spacing.lg,
    },
    label: {
      fontSize: 11,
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
    selector: {
      flexDirection: 'row',
      gap: 6,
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
    segmentText: {
      fontSize: 11.5,
      fontWeight: '600',
      color: c.muted,
    },
    segmentTextActive: {
      color: c.white,
    },
    saveBtn: {
      alignItems: 'center',
      marginTop: Spacing.xl,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    saveBtnDisabled: {
      opacity: 0.45,
    },
    saveBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });
