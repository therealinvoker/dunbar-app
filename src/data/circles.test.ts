/// <reference types="jest" />
import { BUILTIN_CIRCLES, orderedKeys } from '@/lib/circles';

import {
  addCircle,
  ensureIntakeCircle,
  getCirclesSync,
  listCircles,
  renameCircle,
  seedCirclesIfNeeded,
  setCircleCadenceDays,
} from './circles';

// The registry reads through the SQLite-backed db; on the no-db (web) path it
// falls back to the built-in five. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

describe('circle registry (no-db fallback)', () => {
  it('should fall back to the built-in five in order', () => {
    const keys = orderedKeys(getCirclesSync());

    expect(keys).toEqual(['inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should resolve the same list from the async accessor', async () => {
    const circles = await listCircles();

    expect(circles.map((c) => c.key)).toEqual(BUILTIN_CIRCLES.map((c) => c.key));
  });

  it('should no-op seeding without a database', () => {
    expect(() => seedCirclesIfNeeded()).not.toThrow();
  });

  it('should no-op the intake-circle migration without a database', () => {
    expect(() => ensureIntakeCircle()).not.toThrow();
  });

  it('should not create a circle without a database', async () => {
    const key = await addCircle({ label: 'Work', color: '#2F6FE0', cadenceDays: 30, afterKey: null });

    expect(key).toBeUndefined();
  });

  it('should no-op a cadence write without a database', async () => {
    await expect(setCircleCadenceDays('inner', 14)).resolves.toBeUndefined();
  });

  it('should no-op a rename without a database', async () => {
    await expect(renameCircle('inner', 'Besties')).resolves.toBeUndefined();
  });

  it('should not rename to an empty label', async () => {
    await expect(renameCircle('inner', '   ')).resolves.toBeUndefined();
  });
});
