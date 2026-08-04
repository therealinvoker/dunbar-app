/// <reference types="jest" />
import type { Person } from '@/data/types';
import { CIRCLE_COLOR_PRESETS, type CircleDef } from '@/lib/circles';

// The bridge imports the repository + circles gateway (and thus the SQLite db)
// and expo-file-system at load time; stub them so the pure logic + op routing
// run in isolation. `jest.mock` is hoisted above the import by babel.
const mockListPeople = jest.fn();
const mockSetCircle = jest.fn();
const mockCreateManualPerson = jest.fn();
const mockGetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  listPeople: (...args: unknown[]) => mockListPeople(...args),
  setCircle: (...args: unknown[]) => mockSetCircle(...args),
  createManualPerson: (...args: unknown[]) => mockCreateManualPerson(...args),
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
}));

const mockListCircles = jest.fn();
const mockGetCirclesSync = jest.fn();
const mockAddCircle = jest.fn();
jest.mock('@/data/circles', () => ({
  listCircles: (...args: unknown[]) => mockListCircles(...args),
  getCirclesSync: (...args: unknown[]) => mockGetCirclesSync(...args),
  addCircle: (...args: unknown[]) => mockAddCircle(...args),
}));

jest.mock('expo-file-system', () => ({
  File: class {},
  Directory: class {},
  Paths: {},
}));

import {
  applyCircleOp,
  drainCircleOps,
  serializeImessageCircles,
  serializeImessageContacts,
  serializeImessageCustomStarters,
} from './imessage-bridge';

/** Build a full-enough `Person` for the serializer (only id/name/initials read). */
function person(overrides: Partial<Person>): Person {
  return {
    id: 'p',
    name: 'Someone',
    initials: 'S',
    circle: 'friends',
    cadence: 'monthly',
    channelLabel: 'texts',
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    ...overrides,
  } as Person;
}

/** Build a `CircleDef` with sensible defaults for the circle serializer. */
function circle(overrides: Partial<CircleDef>): CircleDef {
  return {
    key: 'friends',
    label: 'Friends',
    shortLabel: 'Friends',
    position: 2,
    cadenceDays: 90,
    isBuiltin: true,
    isTerminal: false,
    ...overrides,
  };
}

describe('serializeImessageContacts', () => {
  it('should project people into a lean id/name/initials snapshot', () => {
    const people = [person({ id: 'p1', name: 'Ada Lovelace', initials: 'AL' })];

    const snapshot = serializeImessageContacts(people);

    expect(snapshot).toEqual([{ personId: 'p1', displayName: 'Ada Lovelace', initials: 'AL' }]);
  });

  it('should carry only id, displayName, and initials (no relationship data)', () => {
    const people = [
      person({
        id: 'p1',
        name: 'Grace Hopper',
        initials: 'GH',
        phone: '+15551234567',
        email: 'grace@example.com',
        circle: 'inner',
      }),
    ];

    const snapshot = serializeImessageContacts(people);
    const keys = Object.keys(snapshot[0]!).sort();

    expect(keys).toEqual(['displayName', 'initials', 'personId']);
  });

  it('should omit initials when blank and skip blank-name / id-less rows', () => {
    const people = [
      person({ id: 'p1', name: '  Alan  ', initials: '' }),
      person({ id: '', name: 'No Id' }),
      person({ id: 'p3', name: '   ' }),
    ];

    const snapshot = serializeImessageContacts(people);

    expect(snapshot).toEqual([{ personId: 'p1', displayName: 'Alan' }]);
  });

  it('should de-duplicate by person id', () => {
    const people = [
      person({ id: 'p1', name: 'First', initials: 'F' }),
      person({ id: 'p1', name: 'Dup', initials: 'D' }),
    ];

    const snapshot = serializeImessageContacts(people);

    expect(snapshot).toEqual([{ personId: 'p1', displayName: 'First', initials: 'F' }]);
  });
});

describe('serializeImessageCircles', () => {
  it('should map each circle to key/label/color', () => {
    const circles = [circle({ key: 'work', label: 'Work', color: '#123456' })];

    const snapshot = serializeImessageCircles(circles);

    expect(snapshot).toEqual([{ key: 'work', label: 'Work', color: '#123456' }]);
  });

  it('should fall back to the built-in palette color for a theme-driven built-in', () => {
    const circles = [circle({ key: 'inner', label: 'Inner', color: undefined })];

    const snapshot = serializeImessageCircles(circles);

    expect(snapshot[0]).toEqual({ key: 'inner', label: 'Inner', color: '#C0714B' });
  });

  it('should fall back to a neutral grey for an unknown colorless key', () => {
    const circles = [circle({ key: 'mystery', label: 'Mystery', color: undefined })];

    const snapshot = serializeImessageCircles(circles);

    expect(snapshot[0]!.color).toBe('#9C948A');
  });
});

describe('serializeImessageCustomStarters', () => {
  it('should trim, drop blanks, and de-duplicate the starter strings', () => {
    const snapshot = serializeImessageCustomStarters(['  Hey there  ', '   ', 'Hey there', 'Miss you']);

    expect(snapshot).toEqual(['Hey there', 'Miss you']);
  });

  it('should keep the {firstname} token intact for the extension to resolve', () => {
    const snapshot = serializeImessageCustomStarters(['Hi {firstname}, long time…']);

    expect(snapshot).toEqual(['Hi {firstname}, long time…']);
  });
});

describe('drainCircleOps', () => {
  it('should return [] for malformed JSON', () => {
    const ops = drainCircleOps('not json {');

    expect(ops).toEqual([]);
  });

  it('should return [] for non-array JSON', () => {
    const ops = drainCircleOps('{"circleKey":"inner"}');

    expect(ops).toEqual([]);
  });

  it('should parse valid existing and new-name ops', () => {
    const raw = JSON.stringify([
      { personId: 'p1', circleKey: 'inner', at: 10 },
      { newName: 'New Person', circleKey: 'close', at: 20 },
    ]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([
      { personId: 'p1', circleKey: 'inner', at: 10 },
      { newName: 'New Person', circleKey: 'close', at: 20 },
    ]);
  });

  it('should drop ops with an absent or blank circleKey', () => {
    const raw = JSON.stringify([
      { personId: 'p1', at: 1 },
      { personId: 'p2', circleKey: '   ', at: 2 },
      { personId: 'p3', circleKey: 'inner', at: 3 },
    ]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([{ personId: 'p3', circleKey: 'inner', at: 3 }]);
  });

  it('should drop ops whose circleKey is not in the known set', () => {
    const raw = JSON.stringify([
      { personId: 'p1', circleKey: 'ghost', at: 1 },
      { personId: 'p2', circleKey: 'inner', at: 2 },
    ]);

    const ops = drainCircleOps(raw, ['inner', 'close']);

    expect(ops).toEqual([{ personId: 'p2', circleKey: 'inner', at: 2 }]);
  });

  it('should drop ops that name neither a person nor a new name', () => {
    const raw = JSON.stringify([
      { circleKey: 'inner', at: 1 },
      { personId: '  ', newName: '  ', circleKey: 'inner', at: 2 },
    ]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([]);
  });

  it('should de-dupe by person id keeping the last (latest) choice', () => {
    const raw = JSON.stringify([
      { personId: 'p1', circleKey: 'inner', at: 1 },
      { personId: 'p1', circleKey: 'close', at: 2 },
    ]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([{ personId: 'p1', circleKey: 'close', at: 2 }]);
  });

  it('should de-dupe new names case-insensitively keeping the last choice', () => {
    const raw = JSON.stringify([
      { newName: 'sam rivera', circleKey: 'inner', at: 1 },
      { newName: 'Sam Rivera', circleKey: 'friends', at: 2 },
    ]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([{ newName: 'Sam Rivera', circleKey: 'friends', at: 2 }]);
  });

  it('should default a missing/invalid `at` to 0', () => {
    const raw = JSON.stringify([{ personId: 'p1', circleKey: 'inner' }]);

    const ops = drainCircleOps(raw);

    expect(ops).toEqual([{ personId: 'p1', circleKey: 'inner', at: 0 }]);
  });

  it('should accept newCircleLabel ops with an empty circleKey and still drop untargeted ones', () => {
    const raw = JSON.stringify([
      { personId: 'p1', newCircleLabel: 'Gym', circleKey: '', at: 5 },
      { newName: 'Jo', newCircleLabel: 'Gym', at: 6 },
      { newCircleLabel: 'Gym', at: 7 },
    ]);

    const ops = drainCircleOps(raw, ['inner']);

    expect(ops).toEqual([
      { personId: 'p1', newCircleLabel: 'Gym', at: 5 },
      { newName: 'Jo', newCircleLabel: 'Gym', at: 6 },
    ]);
  });
});

describe('applyCircleOp', () => {
  beforeEach(() => {
    mockListPeople.mockReset().mockResolvedValue([]);
    mockSetCircle.mockReset().mockResolvedValue(undefined);
    mockCreateManualPerson.mockReset().mockResolvedValue('new-id');
    mockGetCirclesSync.mockReset().mockReturnValue([]);
    mockAddCircle.mockReset().mockResolvedValue('new-circle-key');
  });

  it('should setCircle for an existing personId op', async () => {
    await applyCircleOp({ personId: 'p1', circleKey: 'inner', at: 1 });

    expect(mockSetCircle).toHaveBeenCalledWith('p1', 'inner');
    expect(mockCreateManualPerson).not.toHaveBeenCalled();
  });

  it('should setCircle on a case-insensitive name match for a new-name op', async () => {
    mockListPeople.mockResolvedValue([person({ id: 'match', name: 'Sam Rivera' })]);

    await applyCircleOp({ newName: 'sam rivera', circleKey: 'close', at: 1 });

    expect(mockSetCircle).toHaveBeenCalledWith('match', 'close');
    expect(mockCreateManualPerson).not.toHaveBeenCalled();
  });

  it('should createManualPerson when a new-name op matches nobody', async () => {
    mockListPeople.mockResolvedValue([person({ id: 'other', name: 'Someone Else' })]);

    await applyCircleOp({ newName: 'Brand New', circleKey: 'friends', at: 1 });

    expect(mockCreateManualPerson).toHaveBeenCalledWith({ name: 'Brand New', circle: 'friends' });
    expect(mockSetCircle).not.toHaveBeenCalled();
  });

  it('should reuse an existing circle key for a newCircleLabel op matched case-insensitively', async () => {
    mockGetCirclesSync.mockReturnValue([circle({ key: 'work', label: 'Work' })]);

    await applyCircleOp({ personId: 'p1', newCircleLabel: 'work', at: 1 });

    expect(mockAddCircle).not.toHaveBeenCalled();
    expect(mockSetCircle).toHaveBeenCalledWith('p1', 'work');
  });

  it('should addCircle with defaults for a novel newCircleLabel then apply the person', async () => {
    mockGetCirclesSync.mockReturnValue([circle({ key: 'friends', label: 'Friends' })]);
    mockAddCircle.mockResolvedValue('circle_new');

    await applyCircleOp({ newName: 'Jamie', newCircleLabel: 'Gym', at: 1 });

    expect(mockAddCircle).toHaveBeenCalledWith({
      label: 'Gym',
      color: CIRCLE_COLOR_PRESETS[0]!.color,
      cadenceDays: 30,
      afterKey: 'friends',
    });
    expect(mockCreateManualPerson).toHaveBeenCalledWith({ name: 'Jamie', circle: 'circle_new' });
  });

  it('should skip a newCircleLabel op when the circle cannot be created', async () => {
    mockGetCirclesSync.mockReturnValue([]);
    mockAddCircle.mockResolvedValue(undefined);

    await applyCircleOp({ personId: 'p1', newCircleLabel: 'Gym', at: 1 });

    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(mockCreateManualPerson).not.toHaveBeenCalled();
  });
});
