/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import type { GroupCircleMemberRow, GroupCircleRow } from '@/data/schema';
import type { Person } from '@/data/types';

import { type GroupColumn, useGroupCircles } from './use-group-circles';

// Importing the store pulls in `@/data/db`, whose real module opens native
// SQLite (unavailable under the test renderer). Stub it — the hook only needs the
// store's version, not a live database (mirrors sibling hook tests).
jest.mock('@/data/db', () => ({
  get hasDatabase() {
    return false;
  },
}));

const mockListGroupCircles = jest.fn();
const mockListGroupCircleMembers = jest.fn();
jest.mock('@/data/repository', () => ({
  listGroupCircles: (...a: unknown[]) => mockListGroupCircles(...a),
  listGroupCircleMembers: (...a: unknown[]) => mockListGroupCircleMembers(...a),
}));

const person = (id: string, name: string): Person => ({ id, name }) as unknown as Person;

const group = (id: string, name: string): GroupCircleRow => ({
  id,
  name,
  normalizedKey: name.toLowerCase(),
  createdAt: 1,
  updatedAt: 1,
});

const member = (groupId: string, personId: string): GroupCircleMemberRow => ({
  id: `${groupId}:${personId}`,
  groupId,
  personId,
  createdAt: 1,
});

const people: Person[] = [person('p1', 'Ada'), person('p2', 'Kai'), person('p3', 'Zoe')];

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderGroups(
  peopleArg: Person[],
  enabled: boolean,
): Promise<{ current: GroupColumn[] }> {
  const handle = { current: [] as GroupColumn[] };
  function Probe() {
    handle.current = useGroupCircles(peopleArg, enabled);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return handle;
}

beforeEach(() => {
  mockListGroupCircles.mockReset().mockResolvedValue([]);
  mockListGroupCircleMembers.mockReset().mockResolvedValue([]);
});

describe('useGroupCircles', () => {
  it('should build a column per group with members resolved in board order', async () => {
    mockListGroupCircles.mockResolvedValue([group('gc_vancouver', 'Vancouver')]);
    // Deliberately out of board order to prove the hook re-orders by `people`.
    mockListGroupCircleMembers.mockResolvedValue([
      member('gc_vancouver', 'p3'),
      member('gc_vancouver', 'p1'),
    ]);

    const handle = await renderGroups(people, true);
    const [column] = handle.current;

    expect(handle.current).toHaveLength(1);
    expect(column.key).toBe('gc_vancouver');
    expect(column.label).toBe('Vancouver');
    expect(column.members.map((m) => m.id)).toEqual(['p1', 'p3']);
  });

  it('should omit a group whose members are all unresolvable (hidden/removed)', async () => {
    mockListGroupCircles.mockResolvedValue([group('gc_ghost', 'Ghosts')]);
    mockListGroupCircleMembers.mockResolvedValue([member('gc_ghost', 'missing')]);

    const handle = await renderGroups(people, true);

    expect(handle.current).toEqual([]);
  });

  it('should stay an inert empty result and read nothing when disabled', async () => {
    const handle = await renderGroups(people, false);

    expect(handle.current).toEqual([]);
    expect(mockListGroupCircles).not.toHaveBeenCalled();
    expect(mockListGroupCircleMembers).not.toHaveBeenCalled();
  });
});
