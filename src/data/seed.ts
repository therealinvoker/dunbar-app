import { eq } from 'drizzle-orm';

import { db, expoDb } from '@/data/db';
import * as schema from '@/data/schema';
import { NEW_FRIENDS, PEOPLE } from '@/data/mock';
import { DAY_MS } from '@/lib/rhythm';

export const SETTINGS_DEFAULTS = {
  seeded: '1',
  daily_reachout_hour: '9',
  paused: '0',
  new_friends_target: '5',
  onboarding_complete: '0',
  // Not a preference anyone reads as a default — `use-added-location` tests `=== '1'`, so '0' and
  // absent behave identically. It is here to make the row PRESENT on a fresh install, which is what
  // makes the merge's local-wins rule protect it: an absent key is the one case `unionByKey` fills
  // from the peer. See the seeding note in `data/device-local-settings.ts`.
  location_priming_declined: '0',
} as const;

function alreadySeeded(): boolean {
  if (!db) return true;
  const row = db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, 'seeded'))
    .get();
  return row?.value === '1';
}

/**
 * Populate the database from the existing mock data on first launch. Idempotent:
 * guarded by the `seeded` setting and wrapped in a single transaction.
 */
export function seedIfNeeded(): void {
  if (!db || !expoDb) return;
  if (alreadySeeded()) return;

  const database = db;
  const now = Date.now();

  // In release builds (TestFlight / App Store) we never want demo people — the
  // app should start empty and fill from the user's real Contacts / Calendar /
  // Spreadsheet imports. Sample data is only loaded in development to exercise
  // the UI. Settings defaults are always written.
  if (!__DEV__) {
    expoDb.withTransactionSync(() => {
      for (const [key, value] of Object.entries(SETTINGS_DEFAULTS)) {
        database.insert(schema.settings).values({ key, value }).run();
      }
    });
    return;
  }

  expoDb.withTransactionSync(() => {
    for (const p of PEOPLE) {
      const lastContactAt = now - p.lastContactDays * DAY_MS;
      database.insert(schema.people)
        .values({
          id: p.id,
          name: p.name,
          initials: p.initials,
          circle: p.circle,
          cadence: p.cadence,
          channelLabel: p.channelLabel,
          // Demo people have no real signals, so lock them from auto-scoring.
          circleLocked: 1,
          lastContactAt,
          // Seeded dates are deliberate (real), so don't stagger them.
          contactAnchorReal: 1,
          anchorPhaseZero: 1,
          note: p.note ?? null,
          noteTone: p.noteTone ?? null,
          repsTexts: p.reps.texts,
          repsCalls: p.reps.calls,
          repsInPerson: p.reps.inPerson,
          source: 'seed',
          createdAt: now,
        })
        .run();

      for (const t of p.touchpoints) {
        database.insert(schema.touchpoints)
          .values({
            id: `${p.id}-${t.id}`,
            personId: p.id,
            kind: t.kind,
            detail: t.detail,
            occurredAt: now - t.daysAgo * DAY_MS,
            source: 'seed',
          })
          .run();
      }
    }

    for (const nf of NEW_FRIENDS) {
      database.insert(schema.newFriends)
        .values({
          id: nf.id,
          name: nf.name,
          initials: nf.initials,
          meta: nf.meta,
          createdAt: now,
        })
        .run();
    }

    for (const [key, value] of Object.entries(SETTINGS_DEFAULTS)) {
      database.insert(schema.settings).values({ key, value }).run();
    }
  });
}
