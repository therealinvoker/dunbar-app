/// <reference types="jest" />
import {
  computeTopInteractionsByYear,
  type InteractionPerson,
  type InteractionRow,
} from './top-interactions';

// Build a local-time timestamp so `getFullYear()` lands on `year` regardless of
// the machine's timezone (mid-year, mid-month avoids any DST/offset edge).
const at = (year: number, month = 5, day = 15): number =>
  new Date(year, month, day, 12, 0, 0).getTime();

const person = (id: string, name: string): InteractionPerson => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  circle: 'friends',
});

const PEOPLE: InteractionPerson[] = [
  person('a', 'Alice'),
  person('b', 'Bob'),
  person('c', 'Carol'),
];

describe('computeTopInteractionsByYear', () => {
  it('should return an empty list when there are no rows', () => {
    const result = computeTopInteractionsByYear([], PEOPLE);

    expect(result).toEqual([]);
  });

  it('should group interactions into their calendar year, most recent first', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2022) },
      { personId: 'a', occurredAt: at(2024) },
      { personId: 'b', occurredAt: at(2023) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE);
    const years = result.map((y) => y.year);

    expect(years).toEqual([2024, 2023, 2022]);
  });

  it('should count interactions per person within each year', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2024, 0) },
      { personId: 'a', occurredAt: at(2024, 6) },
      { personId: 'a', occurredAt: at(2024, 11) },
      { personId: 'b', occurredAt: at(2024, 3) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE);
    const [{ friends }] = result;

    expect(friends).toEqual([
      { person: PEOPLE[0], count: 3 },
      { person: PEOPLE[1], count: 1 },
    ]);
  });

  it('should rank friends within a year by count descending', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2024) },
      { personId: 'b', occurredAt: at(2024) },
      { personId: 'b', occurredAt: at(2024) },
      { personId: 'c', occurredAt: at(2024) },
      { personId: 'c', occurredAt: at(2024) },
      { personId: 'c', occurredAt: at(2024) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE);
    const order = result[0].friends.map((f) => f.person.id);

    expect(order).toEqual(['c', 'b', 'a']);
  });

  it('should break count ties by name, then id, for a deterministic order', () => {
    const tied: InteractionPerson[] = [
      person('z', 'Zoe'),
      person('a', 'Aaron'),
      person('m1', 'Sam'),
      person('m2', 'Sam'),
    ];
    const rows: InteractionRow[] = tied.map((p) => ({ personId: p.id, occurredAt: at(2024) }));

    const result = computeTopInteractionsByYear(rows, tied);
    const order = result[0].friends.map((f) => f.person.id);

    expect(order).toEqual(['a', 'm1', 'm2', 'z']);
  });

  it('should keep only the top 10 friends per year by default', () => {
    const many: InteractionPerson[] = Array.from({ length: 15 }, (_, i) =>
      person(`p${i}`, `Person ${i}`),
    );
    // Person i gets (i + 1) interactions, so higher-indexed people rank higher.
    const rows: InteractionRow[] = many.flatMap((p, i) =>
      Array.from({ length: i + 1 }, () => ({ personId: p.id, occurredAt: at(2024) })),
    );

    const result = computeTopInteractionsByYear(rows, many);
    const { friends } = result[0];

    expect(friends).toHaveLength(10);
    expect(friends[0].person.id).toBe('p14');
    expect(friends[0].count).toBe(15);
    expect(friends[9].person.id).toBe('p5');
  });

  it('should respect a custom limit', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2024) },
      { personId: 'b', occurredAt: at(2024) },
      { personId: 'c', occurredAt: at(2024) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE, 2);

    expect(result[0].friends).toHaveLength(2);
  });

  it('should return fewer than 10 friends for a sparse year', () => {
    const rows: InteractionRow[] = [{ personId: 'a', occurredAt: at(2021) }];

    const result = computeTopInteractionsByYear(rows, PEOPLE);

    expect(result[0].friends).toHaveLength(1);
    expect(result[0].year).toBe(2021);
  });

  it('should ignore rows for people missing from the metadata (hidden/deleted)', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2024) },
      { personId: 'ghost', occurredAt: at(2024) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE);
    const ids = result[0].friends.map((f) => f.person.id);

    expect(ids).toEqual(['a']);
  });

  it('should ignore rows with a non-finite timestamp', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: Number.NaN },
      { personId: 'b', occurredAt: at(2024) },
    ];

    const result = computeTopInteractionsByYear(rows, PEOPLE);

    expect(result).toHaveLength(1);
    expect(result[0].friends.map((f) => f.person.id)).toEqual(['b']);
  });

  it('should not mutate the input rows', () => {
    const rows: InteractionRow[] = [
      { personId: 'a', occurredAt: at(2024) },
      { personId: 'b', occurredAt: at(2023) },
    ];
    const snapshot = JSON.parse(JSON.stringify(rows));

    computeTopInteractionsByYear(rows, PEOPLE);

    expect(rows).toEqual(snapshot);
  });
});
