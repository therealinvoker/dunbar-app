import { AvatarTints } from '@/constants/theme';
import type { NewFriend, Person } from '@/data/types';
import { DAY_MS } from '@/lib/rhythm';

// Anchor the mock timestamps once at load so the derived `lastContactAt` stays
// consistent with each person's fixed `lastContactDays`.
const MOCK_NOW = Date.now();
const daysAgoMs = (days: number): number => MOCK_NOW - days * DAY_MS;

export const PEOPLE: Person[] = [
  {
    id: 'priya',
    name: 'Priya Anand',
    initials: 'PA',
    circle: 'inner',
    cadence: 'Weekly',
    channelLabel: 'usually texts',
    lastContactDays: 9,
    lastContactAt: daysAgoMs(9),
    hasRealContact: true,
    rhythmProgress: 0.95,
    note: "It's been a while",
    noteTone: 'warm',
    reps: { texts: 12, calls: 3, inPerson: 2 },
    touchpoints: [
      { id: 't1', kind: 'Texted', detail: 'short exchange', daysAgo: 9, whenLabel: '9d ago' },
      { id: 't2', kind: 'Phone call', detail: '22 minutes', daysAgo: 24, whenLabel: '3w ago' },
      { id: 't3', kind: 'Met up', detail: 'coffee downtown', daysAgo: 41, whenLabel: '6w ago' },
    ],
  },
  {
    id: 'marcus',
    name: 'Marcus Reyes',
    initials: 'MR',
    circle: 'close',
    cadence: 'Monthly',
    channelLabel: 'usually calls',
    lastContactDays: 34,
    lastContactAt: daysAgoMs(34),
    hasRealContact: true,
    rhythmProgress: 1,
    note: 'Quieter lately',
    noteTone: 'warm',
    reps: { texts: 8, calls: 2, inPerson: 1 },
    touchpoints: [
      { id: 't1', kind: 'Texted', detail: 'short exchange', daysAgo: 34, whenLabel: '34d ago' },
      { id: 't2', kind: 'Phone call', detail: '42 minutes', daysAgo: 60, whenLabel: '2mo ago' },
      { id: 't3', kind: 'Met up', detail: 'lunch', daysAgo: 95, whenLabel: '3mo ago' },
    ],
  },
  {
    id: 'aisha',
    name: 'Aisha Mensah',
    initials: 'AM',
    circle: 'inner',
    cadence: 'Weekly',
    channelLabel: 'daily voice notes',
    lastContactDays: 3,
    lastContactAt: daysAgoMs(3),
    hasRealContact: true,
    rhythmProgress: 0.4,
    note: 'In rhythm',
    noteTone: 'calm',
    reps: { texts: 31, calls: 1, inPerson: 0 },
    touchpoints: [
      { id: 't1', kind: 'Voice note', detail: 'morning catch-up', daysAgo: 3, whenLabel: '3d ago' },
      { id: 't2', kind: 'Texted', detail: 'long thread', daysAgo: 5, whenLabel: '5d ago' },
    ],
  },
  {
    id: 'david',
    name: 'David Liu',
    initials: 'DL',
    circle: 'close',
    cadence: 'Monthly',
    channelLabel: 'old roommate',
    lastContactDays: 21,
    lastContactAt: daysAgoMs(21),
    hasRealContact: true,
    rhythmProgress: 0.7,
    note: 'On track',
    noteTone: 'calm',
    reps: { texts: 6, calls: 4, inPerson: 1 },
    touchpoints: [
      { id: 't1', kind: 'Phone call', detail: 'weekly call', daysAgo: 21, whenLabel: '3w ago' },
    ],
  },
  {
    id: 'grace',
    name: 'Grace Okonkwo',
    initials: 'GO',
    circle: 'friends',
    cadence: 'Quarterly',
    channelLabel: 'work friend',
    lastContactDays: 58,
    lastContactAt: daysAgoMs(58),
    hasRealContact: true,
    rhythmProgress: 0.6,
    reps: { texts: 4, calls: 0, inPerson: 2 },
    touchpoints: [
      { id: 't1', kind: 'Met up', detail: 'team offsite', daysAgo: 58, whenLabel: '2mo ago' },
    ],
  },
  {
    id: 'sofia',
    name: 'Sofia Marchetti',
    initials: 'SM',
    circle: 'friends',
    cadence: 'Quarterly',
    channelLabel: 'usually texts',
    lastContactDays: 84,
    lastContactAt: daysAgoMs(84),
    hasRealContact: true,
    rhythmProgress: 0.92,
    note: 'Drifting',
    noteTone: 'warm',
    reps: { texts: 2, calls: 1, inPerson: 0 },
    touchpoints: [
      { id: 't1', kind: 'Texted', detail: 'birthday wishes', daysAgo: 84, whenLabel: '3mo ago' },
    ],
  },
  {
    id: 'noah',
    name: 'Noah Bennett',
    initials: 'NB',
    circle: 'network',
    cadence: 'Yearly',
    channelLabel: 'former colleague',
    lastContactDays: 210,
    lastContactAt: daysAgoMs(210),
    hasRealContact: true,
    rhythmProgress: 0.5,
    reps: { texts: 1, calls: 0, inPerson: 0 },
    touchpoints: [
      { id: 't1', kind: 'Email', detail: 'intro thread', daysAgo: 210, whenLabel: '7mo ago' },
    ],
  },
];

export const NEW_FRIENDS: NewFriend[] = [
  { id: 'nf1', name: 'Elena Costa', initials: 'EC', meta: 'Met at the climbing gym' },
  { id: 'nf2', name: 'Tom Hargreave', initials: 'TH', meta: 'Friend of David' },
];

/**
 * Deterministic avatar tint from a person id. Pass a theme-specific palette
 * (see `avatarTintsFor`) to make initials avatars follow the active theme; the
 * same id maps to the same slot in any palette, so a person keeps their hue.
 */
export function avatarTint(id: string, tints: readonly { tint: string; ink: string }[] = AvatarTints) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return tints[hash % tints.length]!;
}
