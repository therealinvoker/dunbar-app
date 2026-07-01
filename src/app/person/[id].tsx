import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { InputDialog } from '@/components/InputDialog';
import { Pill } from '@/components/Pill';
import type { CircleKey } from '@/constants/theme';
import { RhythmBar } from '@/components/RhythmBar';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { CircleColors, type Palette, Radius, RING_KEYS, Spacing } from '@/constants/theme';
import { circleMeta } from '@/data/mock';
import {
  addTouchpoint,
  hideContact,
  removeFromCircle,
  setCircle,
  setContactDetail,
  setNote,
  setPersonName,
} from '@/data/repository';
import { usePerson } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useReachOut } from '@/hooks/use-reach-out';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { formatPhonePretty } from '@/lib/format';
import { daysOverdue, isOverdue } from '@/lib/rhythm';

export default function PersonDetail() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const person = usePerson(id);
  const displayName = useDisplayName();
  const { reachOut, dialog } = useReachOut(person);

  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [editingField, setEditingField] = useState<'phone' | 'email' | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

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

  // Tapping the circle they're already in de-circles them (with confirm);
  // tapping a different circle moves them straight there — no modal.
  const onCirclePress = (key: CircleKey) => {
    if (key === person.circle) setConfirmRemove(true);
    else void setCircle(person.id, key);
  };

  const startEditNote = () => {
    setNoteDraft(person.contactNote ?? '');
    setEditingNote(true);
  };
  const saveNote = () => {
    void setNote(person.id, noteDraft);
    setEditingNote(false);
  };
  const cancelNote = () => setEditingNote(false);

  return (
    <Screen contentStyle={styles.content}>
      <Pressable onPress={() => router.back()} style={styles.close}>
        <Body style={styles.closeText}>‹ Close</Body>
      </Pressable>

      <View style={styles.header}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={56} />
        <View style={styles.headerText}>
          <Pressable
            onPress={() => setEditingName(true)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Edit name">
            <Display style={styles.name}>{displayName(person.name)}</Display>
          </Pressable>
          <Pill label={circle.label} tone="warm" />
        </View>
      </View>

      <View style={styles.circleSelector}>
        <Eyebrow style={styles.circleSelectorLabel}>Circle</Eyebrow>
        <View style={styles.selector}>
          {RING_KEYS.map((key) => {
            const active = key === person.circle;
            return (
              <Pressable
                key={key}
                onPress={() => onCirclePress(key)}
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

      <Card padded={false} style={styles.contactCard}>
        <Pressable
          style={styles.contactRow}
          onPress={() => setEditingField('phone')}
          accessibilityRole="button"
          accessibilityLabel={person.phone ? 'Edit phone' : 'Add phone'}>
          <Muted style={styles.contactLabel}>Phone</Muted>
          {person.phone ? (
            <Body style={styles.contactValue} numberOfLines={1}>
              {formatPhonePretty(person.phone)}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add phone</Body>
          )}
        </Pressable>
        <Pressable
          style={[styles.contactRow, styles.contactDivider]}
          onPress={() => setEditingField('email')}
          accessibilityRole="button"
          accessibilityLabel={person.email ? 'Edit email' : 'Add email'}>
          <Muted style={styles.contactLabel}>Email</Muted>
          {person.email ? (
            <Body style={styles.contactValue} numberOfLines={1}>
              {person.email}
            </Body>
          ) : (
            <Body style={styles.contactPlaceholder}>Add email</Body>
          )}
        </Pressable>
      </Card>

      <Card style={styles.notesCard}>
        <View style={styles.notesHeader}>
          <Eyebrow>Notes</Eyebrow>
          {!editingNote ? (
            <Pressable
              onPress={startEditNote}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={person.contactNote ? 'Edit note' : 'Add note'}>
              <Body style={styles.notesEdit}>{person.contactNote ? 'Edit' : 'Add'}</Body>
            </Pressable>
          ) : null}
        </View>

        {editingNote ? (
          <>
            <TextInput
              value={noteDraft}
              onChangeText={setNoteDraft}
              placeholder="Add a note about this person…"
              placeholderTextColor={c.faintest}
              multiline
              autoFocus
              textAlignVertical="top"
              style={styles.notesInput}
            />
            <View style={styles.notesActions}>
              <Pressable onPress={cancelNote} hitSlop={6} style={[styles.noteBtn, styles.noteCancel]}>
                <Body style={styles.noteCancelText}>Cancel</Body>
              </Pressable>
              <Pressable onPress={saveNote} hitSlop={6} style={[styles.noteBtn, styles.noteSave]}>
                <Body style={styles.noteSaveText}>Save</Body>
              </Pressable>
            </View>
          </>
        ) : person.contactNote ? (
          <Body style={styles.notesText}>{person.contactNote}</Body>
        ) : (
          <Pressable onPress={startEditNote} hitSlop={6}>
            <Muted style={styles.notesEmpty}>Add a note</Muted>
          </Pressable>
        )}
      </Card>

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

      <Pressable
        onPress={() => setConfirmHide(true)}
        style={styles.removeBtn}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${person.name} permanently`}>
        <Body style={styles.removeText}>Remove permanently</Body>
      </Pressable>

      <InputDialog
        visible={editingName}
        title="Name"
        placeholder="Name"
        initialValue={person.name}
        autoCapitalize="words"
        onCancel={() => setEditingName(false)}
        onSubmit={(value) => {
          void setPersonName(person.id, value);
          setEditingName(false);
        }}
      />

      <InputDialog
        visible={editingField !== null}
        title={editingField === 'phone' ? 'Phone number' : 'Email address'}
        placeholder={editingField === 'phone' ? 'Add phone' : 'Add email'}
        initialValue={
          editingField === 'phone'
            ? person.phone ?? ''
            : editingField === 'email'
              ? person.email ?? ''
              : ''
        }
        keyboardType={editingField === 'phone' ? 'phone-pad' : 'email-address'}
        autoCapitalize="none"
        onCancel={() => setEditingField(null)}
        onSubmit={(value) => {
          if (editingField) void setContactDetail(person.id, editingField, value);
          setEditingField(null);
        }}
      />

      <ConfirmDialog
        visible={confirmHide}
        title={`Remove ${person.name} permanently?`}
        message="They'll be hidden from every circle and list, and we won't add them back if they turn up again in a future import (contacts, calendar, email, messages or a spreadsheet). This can't be undone."
        confirmLabel="Remove permanently"
        destructive
        onCancel={() => setConfirmHide(false)}
        onConfirm={() => {
          setConfirmHide(false);
          void hideContact(person.id);
          router.back();
        }}
      />

      <ConfirmDialog
        visible={confirmRemove}
        title={`Remove ${person.name} from ${circle.label}?`}
        message="They'll move back to your Network to sort later. You can add them to a circle again anytime."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          void removeFromCircle(person.id);
        }}
      />

      {dialog}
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
  circleSelector: {
    marginTop: Spacing.lg,
    gap: 8,
  },
  circleSelectorLabel: {
    fontSize: 11,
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
  contactPlaceholder: {
    flexShrink: 1,
    fontSize: 14,
    color: c.faintest,
    textAlign: 'right',
  },
  notesCard: {
    gap: 10,
    marginTop: Spacing.xl,
  },
  notesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  notesEdit: {
    color: c.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  notesText: {
    color: c.ink,
  },
  notesEmpty: {
    fontSize: 13.5,
  },
  notesInput: {
    borderWidth: 1,
    borderColor: c.borderStrong,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 21,
    color: c.ink,
    backgroundColor: c.bg,
    minHeight: 90,
  },
  notesActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  noteBtn: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: Radius.md,
  },
  noteCancel: {
    backgroundColor: 'transparent',
  },
  noteCancelText: {
    color: c.muted,
    fontWeight: '600',
    fontSize: 14,
  },
  noteSave: {
    backgroundColor: c.accent,
  },
  noteSaveText: {
    color: c.white,
    fontWeight: '600',
    fontSize: 14,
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
  removeBtn: {
    alignItems: 'center',
    marginTop: Spacing.xl,
    paddingVertical: 12,
  },
  removeText: {
    color: c.accent,
    fontSize: 14,
    fontWeight: '600',
  },
  });
