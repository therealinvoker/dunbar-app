/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * Settings ▸ Reset app must ANNOUNCE that it replaced the database.
 *
 * `resetDatabaseSync()` drops every table and re-seeds first-launch data IN PLACE — no JS reload — so
 * anything cached in module scope from the old database is still live when it returns. The paired
 * call-home caches exactly such a fact ("this database is the merge of the Mac's body"), and acting on
 * it after a wipe uploads the emptied database to a Mac that hydrates it wholesale.
 *
 * The pairing record is dropped with everything else, so re-pairing already moves the call-home's scope
 * on its own — this announcement is the second, independent reason that memo dies, and the one that does
 * not depend on what the subsequent re-pair happens to write. Pinned here because it is a one-line call
 * inside a long routine, i.e. exactly the kind of thing a later edit removes without noticing.
 *
 * Scoped narrowly: this asserts the announcement, not the wipe (which the reset's own callers cover).
 * Everything `init.ts` reaches for is stubbed so the assertion cannot fail for an unrelated reason.
 */

import { dropAllTables } from '@/data/db';
import { resetDatabaseSync } from '@/data/init';
import { readLocalDbGeneration } from '@/lib/local-db-generation';

// `jest.mock` is hoisted above the imports above by babel-jest, so `init.ts` still loads through these.
jest.mock('@/data/db', () => ({
  expoDb: null,
  db: null,
  hasDatabase: false,
  createSchema: jest.fn(),
  dropAllTables: jest.fn(),
}));
jest.mock('@/data/circles', () => ({
  ensureIntakeCircle: jest.fn(),
  healDeletedSharedCircleMappings: jest.fn(),
  healOrphanedCircleMembers: jest.fn(),
  loadCirclesSync: jest.fn(),
  seedCirclesIfNeeded: jest.fn(),
}));
jest.mock('@/data/repository', () => ({
  backfillCalendarDottedNames: jest.fn(),
  backfillEmailBrackets: jest.fn(),
  backfillEmbeddedEmails: jest.fn(),
  backfillImportedContactTouchpoints: jest.fn(),
  correctSkipMasqueradeAnchors: jest.fn(),
  deleteNumericOnlyNamePeople: jest.fn(),
  reconcileImportedTouchpoints: jest.fn(),
  repairImportStampAnchors: jest.fn(),
}));
jest.mock('@/data/seed', () => ({ seedIfNeeded: jest.fn() }));
jest.mock('@/hooks/use-name-order', () => ({ loadNameOrderSync: jest.fn() }));
jest.mock('@/hooks/use-onboarding-hints', () => ({
  incrementAppRunCount: jest.fn(),
  loadAppRunCountSync: jest.fn(),
}));
jest.mock('@/hooks/use-linked-contact', () => ({ loadUserContactIdSync: jest.fn() }));
jest.mock('@/hooks/use-self-person', () => ({ loadSelfPersonIdSync: jest.fn() }));
jest.mock('@/hooks/use-theme', () => ({ loadCircleThemeSync: jest.fn(), loadThemePrefSync: jest.fn() }));
jest.mock('@/hooks/use-user-display-name', () => ({ loadUserDisplayNameSync: jest.fn() }));
jest.mock('@/hooks/use-user-profile', () => ({ loadUserProfileSync: jest.fn() }));
jest.mock('@/lib/imessage-bridge', () => ({
  clearImessageCircles: jest.fn(),
  clearImessageContacts: jest.fn(),
}));
jest.mock('@/lib/user-data-version-trace', () => ({
  beginUserDataVersionSpan: jest.fn(() => jest.fn()),
}));

describe('resetDatabaseSync', () => {
  it('announces that it replaced the database, so caches about the old one are void', () => {
    const before = readLocalDbGeneration();

    resetDatabaseSync();

    expect(readLocalDbGeneration()).not.toBe(before);
  });

  it('announces BEFORE it starts dropping, so a failure part-way still invalidates', () => {
    // The wipe is not atomic: it drops, recreates and re-seeds in sequence. A throw anywhere in there
    // leaves a partially-destroyed database — the state where a stale "we already merged the Mac's body"
    // memo is most dangerous — so the announcement must not be the last thing the routine does.
    (dropAllTables as jest.Mock).mockImplementationOnce(() => {
      throw new Error('disk is gone');
    });
    const before = readLocalDbGeneration();

    expect(() => resetDatabaseSync()).toThrow('disk is gone');

    expect(readLocalDbGeneration()).not.toBe(before);
  });
});
