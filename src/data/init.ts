import { createSchema, dropAllTables } from '@/data/db';
import { seedIfNeeded } from '@/data/seed';
import { loadThemePrefSync } from '@/hooks/use-theme';

let initialized = false;

/** Create tables and seed from mock data once per app launch. Idempotent. */
export function initDatabaseSync(): void {
  if (initialized) return;
  createSchema();
  seedIfNeeded();
  loadThemePrefSync();
  initialized = true;
}

/**
 * Wipe the database back to a first-launch state: drop all tables, recreate the
 * schema, and re-seed the sample data (which resets `onboarding_complete` to 0).
 */
export function resetDatabaseSync(): void {
  dropAllTables();
  createSchema();
  seedIfNeeded();
  loadThemePrefSync();
  initialized = true;
}
