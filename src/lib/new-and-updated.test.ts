/// <reference types="jest" />
import {
  isRecentlyUpdated,
  isRecentlyUpdatedForBadge,
  NEW_UPDATE_RECENCY_DAYS,
  RECENTLY_UPDATED_BADGE_MS,
  selectNewAndUpdatedMembers,
  selectRecentlyUpdatedMembers,
  type UpdatableMember,
} from './new-and-updated';
import { DAY_MS } from '@/lib/rhythm';

const NOW = 1_700_000_000_000;
const WINDOW_MS = NEW_UPDATE_RECENCY_DAYS * DAY_MS;
const HOUR_MS = 60 * 60 * 1000;

const member = (over: Partial<UpdatableMember> & { id: string }): UpdatableMember => ({
  circle: 'inner',
  infoUpdatedAt: null,
  hidden: 0,
  ...over,
});

describe('isRecentlyUpdated', () => {
  it('should be true for a stamp inside the window', () => {
    const recent = isRecentlyUpdated(NOW - WINDOW_MS + DAY_MS, NOW);

    expect(recent).toBe(true);
  });

  it('should be true exactly at the window boundary (inclusive, mirrors age-out)', () => {
    const atBoundary = isRecentlyUpdated(NOW - WINDOW_MS, NOW);

    expect(atBoundary).toBe(true);
  });

  it('should be false once strictly past the window', () => {
    const stale = isRecentlyUpdated(NOW - WINDOW_MS - 1, NOW);

    expect(stale).toBe(false);
  });

  it('should treat a future stamp as recent (clock-skew safe)', () => {
    const future = isRecentlyUpdated(NOW + DAY_MS, NOW);

    expect(future).toBe(true);
  });

  it('should treat missing / non-finite stamps as not updated', () => {
    const missing = isRecentlyUpdated(null, NOW);
    const undef = isRecentlyUpdated(undefined, NOW);
    const nan = isRecentlyUpdated(Number.NaN, NOW);

    expect(missing).toBe(false);
    expect(undef).toBe(false);
    expect(nan).toBe(false);
  });
});

describe('isRecentlyUpdatedForBadge', () => {
  it('should use a ~1-hour window (constant is 60 minutes)', () => {
    expect(RECENTLY_UPDATED_BADGE_MS).toBe(HOUR_MS);
  });

  it('should show the badge for a stamp within the last hour', () => {
    const withinHour = isRecentlyUpdatedForBadge(NOW - (HOUR_MS - 60_000), NOW);

    expect(withinHour).toBe(true);
  });

  it('should be inclusive exactly at the one-hour boundary', () => {
    const atBoundary = isRecentlyUpdatedForBadge(NOW - HOUR_MS, NOW);

    expect(atBoundary).toBe(true);
  });

  it('should NOT show the badge once past the hour (the yesterday bug)', () => {
    const justOverAnHour = isRecentlyUpdatedForBadge(NOW - HOUR_MS - 1, NOW);
    const yesterday = isRecentlyUpdatedForBadge(NOW - DAY_MS, NOW);

    expect(justOverAnHour).toBe(false);
    expect(yesterday).toBe(false);
  });

  it('should treat a future stamp as recent (clock-skew safe)', () => {
    const future = isRecentlyUpdatedForBadge(NOW + HOUR_MS, NOW);

    expect(future).toBe(true);
  });

  it('should treat missing / non-finite stamps as not updated', () => {
    const missing = isRecentlyUpdatedForBadge(null, NOW);
    const undef = isRecentlyUpdatedForBadge(undefined, NOW);
    const nan = isRecentlyUpdatedForBadge(Number.NaN, NOW);

    expect(missing).toBe(false);
    expect(undef).toBe(false);
    expect(nan).toBe(false);
  });
});

describe('selectRecentlyUpdatedMembers', () => {
  it('should surface an in-window, home-ring contact', () => {
    const people = [member({ id: 'a', circle: 'close', infoUpdatedAt: NOW - DAY_MS })];

    const out = selectRecentlyUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['a']);
  });

  it('should exclude out-of-window contacts', () => {
    const people = [member({ id: 'a', circle: 'close', infoUpdatedAt: NOW - WINDOW_MS - 1 })];

    const out = selectRecentlyUpdatedMembers(people, NOW);

    expect(out).toEqual([]);
  });

  it('should exclude hidden contacts even when recently updated', () => {
    const people = [member({ id: 'a', circle: 'close', infoUpdatedAt: NOW - DAY_MS, hidden: 1 })];

    const out = selectRecentlyUpdatedMembers(people, NOW);

    expect(out).toEqual([]);
  });

  it('should exclude intake (new) members — those are surfaced by membership, not update', () => {
    const people = [member({ id: 'a', circle: 'new', infoUpdatedAt: NOW - DAY_MS })];

    const out = selectRecentlyUpdatedMembers(people, NOW);

    expect(out).toEqual([]);
  });
});

describe('selectNewAndUpdatedMembers', () => {
  it('should union intake members with recently-updated home-ring members', () => {
    const people = [
      member({ id: 'new1', circle: 'new' }),
      member({ id: 'upd1', circle: 'inner', infoUpdatedAt: NOW - DAY_MS }),
      member({ id: 'plain', circle: 'close', infoUpdatedAt: NOW - WINDOW_MS - DAY_MS }),
    ];

    const out = selectNewAndUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['new1', 'upd1']);
  });

  it('should list intake members first, preserving input order within each group', () => {
    const people = [
      member({ id: 'upd1', circle: 'inner', infoUpdatedAt: NOW - DAY_MS }),
      member({ id: 'new1', circle: 'new' }),
      member({ id: 'upd2', circle: 'close', infoUpdatedAt: NOW - 2 * DAY_MS }),
    ];

    const out = selectNewAndUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['new1', 'upd1', 'upd2']);
  });

  it('should dedupe a contact who is BOTH new and recently updated (appears once)', () => {
    const people = [member({ id: 'a', circle: 'new', infoUpdatedAt: NOW - DAY_MS })];

    const out = selectNewAndUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['a']);
  });

  it('should exclude hidden contacts from both sides of the union', () => {
    const people = [
      member({ id: 'new1', circle: 'new', hidden: 1 }),
      member({ id: 'upd1', circle: 'inner', infoUpdatedAt: NOW - DAY_MS, hidden: 1 }),
    ];

    const out = selectNewAndUpdatedMembers(people, NOW);

    expect(out).toEqual([]);
  });

  it('should exclude intake members whose name is only a phone number (no human name)', () => {
    const people = [
      member({ id: 'named', circle: 'new', name: 'Paul Smith' }),
      member({ id: 'number', circle: 'new', name: '18885341418' }),
      member({ id: 'e164', circle: 'new', name: '+1 (604) 555-1234' }),
      member({ id: 'blank', circle: 'new', name: '' }),
    ];

    const out = selectNewAndUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['named']);
  });

  it('should keep intake members that carry no name field at all (name decided elsewhere)', () => {
    const people = [member({ id: 'new1', circle: 'new' })];

    const out = selectNewAndUpdatedMembers(people, NOW).map((p) => p.id);

    expect(out).toEqual(['new1']);
  });
});
