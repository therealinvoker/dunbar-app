import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { CirclePicker } from '@/components/CirclePicker';
import { InputDialog } from '@/components/InputDialog';
import { Pill } from '@/components/Pill';
import type { CircleKey } from '@/constants/theme';
import { RhythmBar } from '@/components/RhythmBar';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { circleMeta } from '@/data/mock';
import { addTouchpoint, setCircle, setContactDetail } from '@/data/repository';
import { usePerson } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { daysOverdue, isOverdue } from '@/lib/rhythm';

export default function PersonDetail() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const person = usePerson(id);

  // When a reach-out is missing the needed detail, we open this dialog to
  // capture it (works on iOS + Android, unlike Alert.prompt).
  const [prompt, setPrompt] = useState<{ channel: 'text' | 'call' | 'email' } | null>(null);
  const [movePickerOpen, setMovePickerOpen] = useState(false);

  if (!person) {
    return (
      <Screen scroll={false}>
        <Body>Person not found.</Body>
      </Screen>
    );
  }

  const circle = circleMeta(person.circle);
  const rhythmInput = {
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  };
  const overdue = isOverdue(rhythmInput);
  const overdueDays = daysOverdue(rhythmInput);

  const urlFor = (channel: 'text' | 'call' | 'email', value: string) =>
    channel === 'text' ? `sms:${value}` : channel === 'call' ? `tel:${value}` : `mailto:${value}`;

  const openAndLog = async (channel: 'text' | 'call' | 'email', value: string) => {
    const url = urlFor(channel, value);
    const ok = await Linking.canOpenURL(url).catch(() => false);
    // Only log the touchpoint if we can actually hand off to the native app.
    // On the iOS Simulator there's no Phone/Messages/Mail app, so we surface a
    // clear message instead of silently logging a reach-out that never happened.
    if (!ok) {
      const verb = channel === 'call' ? 'Calling' : channel === 'text' ? 'Texting' : 'Email';
      Alert.alert(`${verb} isn't available here`, 'Try this on a real device.');
      return;
    }
    const opened = await Linking.openURL(url).then(() => true).catch(() => false);
    if (opened) void addTouchpoint(person.id, channel);
  };

  // Open the right native composer (Messages / dialer / Mail) using the
  // person's saved contact detail, then log the touchpoint so the rhythm
  // updates. If we don't have a number/email on file, prompt the user to add it.
  const reachOut = (channel: 'text' | 'call' | 'email') => {
    const existing = channel === 'email' ? person.email : person.phone;
    if (existing) {
      void openAndLog(channel, existing);
      return;
    }
    setPrompt({ channel });
  };

  const savePromptValue = (value: string) => {
    if (!prompt) return;
    const { channel } = prompt;
    const field = channel === 'email' ? 'email' : 'phone';
    setPrompt(null);
    void setContactDetail(person.id, field, value).then(() => openAndLog(channel, value));
  };

  const promptIsEmail = prompt?.channel === 'email';
  const promptWhat = promptIsEmail ? 'email address' : 'phone number';

  return (
    <Screen contentStyle={styles.content}>
      <Pressable onPress={() => router.back()} style={styles.close}>
        <Body style={styles.closeText}>‹ Close</Body>
      </Pressable>

      <View style={styles.header}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={56} />
        <View style={styles.headerText}>
          <Display style={styles.name}>{person.name}</Display>
          <View style={styles.circleRow}>
            <Pill label={circle.label} tone="warm" />
            <Pressable onPress={() => setMovePickerOpen(true)} hitSlop={8}>
              <Body style={styles.change}>change</Body>
            </Pressable>
          </View>
        </View>
      </View>

      {person.phone || person.email ? (
        <Card padded={false} style={styles.contactCard}>
          {person.phone ? (
            <View style={styles.contactRow}>
              <Muted style={styles.contactLabel}>Phone</Muted>
              <Body selectable style={styles.contactValue}>
                {person.phone}
              </Body>
            </View>
          ) : null}
          {person.email ? (
            <View style={[styles.contactRow, !!person.phone && styles.contactDivider]}>
              <Muted style={styles.contactLabel}>Email</Muted>
              <Body selectable style={styles.contactValue} numberOfLines={1}>
                {person.email}
              </Body>
            </View>
          ) : null}
        </Card>
      ) : null}

      <Card style={styles.rhythmCard}>
        <View style={styles.rhythmHeader}>
          <Title style={styles.rhythmTitle}>{person.cadence} rhythm</Title>
          <Body style={[styles.rhythmStatus, { color: overdue ? c.accent : c.sageInk }]}>
            {overdue ? `${overdueDays} ${overdueDays === 1 ? 'day' : 'days'} overdue` : 'In rhythm'}
          </Body>
        </View>
        <RhythmBar progress={person.rhythmProgress} color={circle.color} />
        <Muted style={styles.rhythmSub}>
          Last connected {person.lastContactDays} days ago.
        </Muted>
      </Card>

      <Card style={[styles.repsCard, styles.repsCardSpacing]}>
        <Rep value={person.reps.texts} label="texts" />
        <View style={styles.repDivider} />
        <Rep value={person.reps.calls} label="calls" />
        <View style={styles.repDivider} />
        <Rep value={person.reps.inPerson} label="in person" />
      </Card>

      <View style={styles.actions}>
        <Button
          label="Text"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('text')}
        />
        <Button
          label="Call"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('call')}
        />
        <Button
          label="Email"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('email')}
        />
      </View>
      <Button
        label="Log a plan"
        style={styles.planAction}
        onPress={() => addTouchpoint(person.id, 'plan')}
      />

      <Eyebrow style={styles.sectionLabel}>Recent touchpoints</Eyebrow>
      <Card padded={false}>
        {person.touchpoints.length === 0 ? (
          <View style={styles.tpRow}>
            <Muted style={styles.tpDetail}>No touchpoints yet — log one above.</Muted>
          </View>
        ) : (
          person.touchpoints.map((t, i) => (
            <View key={t.id} style={[styles.tpRow, i > 0 && styles.divider]}>
              <View style={[styles.tpDot, { backgroundColor: circle.color }]} />
              <Body style={styles.tpKind}>{t.kind}</Body>
              <Muted style={styles.tpDetail}>· {t.detail}</Muted>
              <Muted style={styles.tpWhen}>{t.whenLabel}</Muted>
            </View>
          ))
        )}
      </Card>

      <CirclePicker
        visible={movePickerOpen}
        name={person.name}
        current={person.circle as CircleKey}
        onCancel={() => setMovePickerOpen(false)}
        onSelect={(circle) => {
          setMovePickerOpen(false);
          if (circle !== person.circle) void setCircle(person.id, circle);
        }}
      />

      <InputDialog
        visible={prompt !== null}
        title={`Add ${promptWhat}`}
        message={`We don't have ${promptIsEmail ? 'an' : 'a'} ${promptWhat} for ${person.name}. Add one to reach out — we'll save it for next time.`}
        placeholder={promptIsEmail ? 'name@example.com' : 'Phone number'}
        submitLabel="Save & open"
        keyboardType={promptIsEmail ? 'email-address' : 'phone-pad'}
        onCancel={() => setPrompt(null)}
        onSubmit={savePromptValue}
      />
    </Screen>
  );
}

function Rep({ value, label }: { value: number; label: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.rep}>
      <Display style={styles.repValue}>{value}</Display>
      <Muted style={styles.repLabel}>{label}</Muted>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
    // Modal sheet: override Screen's safe-area top padding so Close sits near
    // the top of the sheet (the modal doesn't underlap the status bar).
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headerText: {
    flex: 1,
    gap: 8,
  },
  name: {
    fontSize: 26,
    lineHeight: 30,
  },
  circleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  change: {
    color: c.muted,
    fontSize: 13,
  },
  contactCard: {
    marginTop: Spacing.xl,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  contactDivider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  contactLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: c.faint,
  },
  contactValue: {
    flexShrink: 1,
    fontSize: 14,
    color: c.ink,
    textAlign: 'right',
  },
  rhythmCard: {
    gap: 10,
    marginTop: Spacing.xl,
  },
  rhythmHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rhythmTitle: {
    fontSize: 15,
  },
  rhythmStatus: {
    fontSize: 13,
    fontWeight: '600',
  },
  rhythmSub: {
    marginTop: 2,
  },
  sectionLabel: {
    marginTop: Spacing.xl,
    marginBottom: 10,
  },
  repsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 18,
  },
  repsCardSpacing: {
    marginTop: Spacing.xl,
  },
  rep: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
  },
  repValue: {
    fontSize: 30,
    lineHeight: 34,
  },
  repLabel: {
    color: c.ink,
    fontWeight: '600',
    fontSize: 12.5,
  },
  repDivider: {
    width: 1,
    height: 40,
    backgroundColor: c.border,
  },
  tpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  tpDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tpKind: {
    color: c.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  tpDetail: {
    flex: 1,
  },
  tpWhen: {
    color: c.faint,
  },
  actions: {
    flexDirection: 'row',
    gap: 9,
    marginTop: Spacing.xl,
  },
  action: {
    flex: 1,
    paddingVertical: 12,
  },
  planAction: {
    marginTop: Spacing.sm,
    paddingVertical: 12,
  },
  });
