import {
  addRelationships,
  createFriend,
  normalizeBirthday,
  updateFriend,
  type PersonFieldState,
  type WriteRepo,
} from './desktop-write-bridge';

type Call = { fn: string; args: unknown[] };

/**
 * Build a fake {@link WriteRepo} that records every call and returns a fixed person for `getPerson`.
 * `createManualPerson` yields a stable id so tests can assert the follow-up setter calls.
 * `addRelationship` mimics the repository's fill-empty dedupe: an identical (lowercased name,
 * relationship) already recorded resolves `false` (skipped), otherwise it records and resolves `true`.
 */
function makeRepo(
  current?: PersonFieldState,
  { missingPeople = [] as string[] } = {},
): { repo: WriteRepo; calls: Call[] } {
  const calls: Call[] = [];
  const missing = new Set(missingPeople);
  const existingRelationships = new Set<string>();
  // The repository's link path is idempotent by a deterministic (owner, related, relationship) id,
  // so a repeated link resolves 'skipped'.
  const existingLinks = new Set<string>();
  // Mirror the repository's case-insensitive tag union: a tag whose normalized key is
  // already present resolves as skipped, so `addTags` returns only the NEWLY added count.
  const existingTags = new Set<string>();
  const repo: WriteRepo = {
    getPerson: async (id) => {
      calls.push({ fn: 'getPerson', args: [id] });
      return missing.has(id) ? undefined : current;
    },
    createManualPerson: async (input) => {
      calls.push({ fn: 'createManualPerson', args: [input] });
      return 'new_id';
    },
    setContactDetail: async (id, field, value) => {
      calls.push({ fn: 'setContactDetail', args: [id, field, value] });
    },
    setMailingAddress: async (id, value) => {
      calls.push({ fn: 'setMailingAddress', args: [id, value] });
    },
    setLinkedinUrl: async (id, value) => {
      calls.push({ fn: 'setLinkedinUrl', args: [id, value] });
    },
    setBirthday: async (id, value) => {
      calls.push({ fn: 'setBirthday', args: [id, value] });
    },
    setNote: async (id, note) => {
      calls.push({ fn: 'setNote', args: [id, note] });
    },
    addRelationship: async (id, input) => {
      calls.push({ fn: 'addRelationship', args: [id, input] });
      const key = `${input.name.trim().toLowerCase()}\u0000${input.relationship.trim().toLowerCase()}`;
      if (existingRelationships.has(key)) return false;
      existingRelationships.add(key);
      return true;
    },
    linkRelationship: async (personId, relatedPersonId, relationship) => {
      calls.push({ fn: 'linkRelationship', args: [personId, relatedPersonId, relationship] });
      if (personId === relatedPersonId || !relationship.trim()) return 'refused';
      const key = `${personId}\u0000${relatedPersonId}\u0000${relationship.trim().toLowerCase()}`;
      if (existingLinks.has(key)) return 'skipped';
      existingLinks.add(key);
      return 'applied';
    },
    addTags: async (id, tags, source) => {
      calls.push({ fn: 'addTags', args: [id, tags, source ?? null] });
      let added = 0;
      for (const t of tags) {
        const key = t.trim().toLowerCase().replace(/\s+/g, ' ');
        if (!key || existingTags.has(key)) continue;
        existingTags.add(key);
        added += 1;
      }
      return added;
    },
    markInfoFieldsUpdated: async (id) => {
      calls.push({ fn: 'markInfoFieldsUpdated', args: [id] });
      return true;
    },
  };
  return { repo, calls };
}

describe('normalizeBirthday', () => {
  it('should accept an in-range month/day and default a missing year to null', () => {
    const result = normalizeBirthday({ month: 3, day: 14 });

    expect(result).toEqual({ month: 3, day: 14, year: null });
  });

  it('should keep a provided integer year', () => {
    const result = normalizeBirthday({ month: 12, day: 25, year: 1990 });

    expect(result).toEqual({ month: 12, day: 25, year: 1990 });
  });

  it('should reject an out-of-range month or day', () => {
    const badMonth = normalizeBirthday({ month: 13, day: 1 });
    const badDay = normalizeBirthday({ month: 1, day: 40 });

    expect(badMonth).toBeNull();
    expect(badDay).toBeNull();
  });

  it('should reject a missing/undefined payload', () => {
    const result = normalizeBirthday(undefined);

    expect(result).toBeNull();
  });
});

describe('createFriend', () => {
  it('should require a non-empty name', async () => {
    const { repo, calls } = makeRepo();

    const result = await createFriend({ name: '   ' }, repo);

    expect(result).toEqual({ ok: false, error: 'name is required' });
    expect(calls).toHaveLength(0);
  });

  it('should create the person and apply every provided field', async () => {
    const { repo, calls } = makeRepo();

    const result = await createFriend(
      {
        name: 'Ada Lovelace',
        phone: '415-555-0100',
        email: 'ada@example.com',
        mailingAddress: '1 Analytical Way',
        birthday: { month: 12, day: 10, year: 1815 },
        note: 'met at the symposium',
        circle: 'network',
      },
      repo,
    );

    expect(result).toEqual({
      ok: true,
      id: 'new_id',
      name: 'Ada Lovelace',
      fields: [
        { field: 'phone', status: 'applied' },
        { field: 'email', status: 'applied' },
        { field: 'mailingAddress', status: 'applied' },
        { field: 'birthday', status: 'applied' },
        { field: 'note', status: 'applied' },
      ],
    });
    const created = calls.find((c) => c.fn === 'createManualPerson');
    expect(created?.args[0]).toEqual({
      name: 'Ada Lovelace',
      phone: '415-555-0100',
      email: 'ada@example.com',
      circle: 'network',
    });
  });

  it('should union tags onto the new friend, stamped with the linkedin bridge source', async () => {
    const { repo, calls } = makeRepo();

    const result = await createFriend(
      { name: 'Ada Lovelace', tags: ['Product Manager', 'Acme Corp'] },
      repo,
    );

    const tagsOutcome = result.ok ? result.fields.find((f) => f.field === 'tags') : undefined;
    const addTagsCall = calls.find((c) => c.fn === 'addTags');
    expect(tagsOutcome).toEqual({ field: 'tags', status: 'applied' });
    expect(addTagsCall?.args).toEqual(['new_id', ['Product Manager', 'Acme Corp'], 'linkedin']);
  });

  it('should treat a missing/empty tags field as a safe no-op (no addTags call, no outcome)', async () => {
    const { repo, calls } = makeRepo();

    const missing = await createFriend({ name: 'No Tags' }, repo);
    const emptyList = await createFriend({ name: 'Blank Tags', tags: ['  ', ''] }, repo);

    const missingOutcome = missing.ok ? missing.fields.find((f) => f.field === 'tags') : undefined;
    const emptyOutcome = emptyList.ok ? emptyList.fields.find((f) => f.field === 'tags') : undefined;
    expect(missingOutcome).toBeUndefined();
    expect(emptyOutcome).toBeUndefined();
    expect(calls.filter((c) => c.fn === 'addTags')).toHaveLength(0);
  });

  it('should mark an out-of-range birthday invalid but still create the person', async () => {
    const { repo, calls } = makeRepo();

    const result = await createFriend({ name: 'Grace', birthday: { month: 0, day: 0 } }, repo);

    const birthdayOutcome = result.ok ? result.fields.find((f) => f.field === 'birthday') : undefined;
    expect(birthdayOutcome?.status).toBe('invalid');
    const setBirthdayCall = calls.find((c) => c.fn === 'setBirthday');
    expect(setBirthdayCall).toBeUndefined();
  });

  it('should error when the repository has no database (undefined id)', async () => {
    const { repo } = makeRepo();
    const noDbRepo: WriteRepo = { ...repo, createManualPerson: async () => undefined };

    const result = await createFriend({ name: 'Nobody' }, noDbRepo);

    expect(result).toEqual({ ok: false, error: 'failed to create person (no database)' });
  });
});

describe('updateFriend', () => {
  it('should error when id is missing', async () => {
    const { repo, calls } = makeRepo();

    const result = await updateFriend({ id: '  ' }, repo);

    expect(result).toEqual({ ok: false, error: 'id is required' });
    expect(calls).toHaveLength(0);
  });

  it('should error when the person is not found', async () => {
    const { repo } = makeRepo(undefined);

    const result = await updateFriend({ id: 'ghost', phone: '5551234' }, repo);

    expect(result).toEqual({ ok: false, error: 'no person found with id "ghost"' });
  });

  it('should fill an empty field but skip one that already has a value', async () => {
    const { repo, calls } = makeRepo({ phone: '+14155550100', email: null });

    const result = await updateFriend({ id: 'p1', phone: '999', email: 'new@example.com' }, repo);

    const outcomes = result.ok ? result.fields : [];
    expect(outcomes).toEqual([
      { field: 'phone', status: 'skipped', reason: 'already set (pass overwrite:true to replace)' },
      { field: 'email', status: 'applied' },
    ]);
    const contactCalls = calls.filter((c) => c.fn === 'setContactDetail');
    expect(contactCalls).toEqual([{ fn: 'setContactDetail', args: ['p1', 'email', 'new@example.com'] }]);
  });

  it('should overwrite an already-set field when overwrite is true', async () => {
    const { repo, calls } = makeRepo({ phone: '+14155550100' });

    const result = await updateFriend({ id: 'p1', phone: '650-555-0111', overwrite: true }, repo);

    const phoneOutcome = result.ok ? result.fields.find((f) => f.field === 'phone') : undefined;
    expect(phoneOutcome).toEqual({ field: 'phone', status: 'applied' });
    const contactCall = calls.find((c) => c.fn === 'setContactDetail');
    expect(contactCall?.args).toEqual(['p1', 'phone', '650-555-0111']);
  });

  it('should normalize and store a linkedin url on create', async () => {
    const { repo, calls } = makeRepo();

    const result = await createFriend(
      { name: 'Ada Lovelace', linkedinUrl: 'https://www.linkedin.com/in/ada/?trk=x' },
      repo,
    );

    const setCall = calls.find((c) => c.fn === 'setLinkedinUrl');
    expect(setCall?.args[1]).toBe('linkedin.com/in/ada');
    expect(result).toMatchObject({ ok: true });
    expect((result as { fields: unknown[] }).fields).toContainEqual({ field: 'linkedinUrl', status: 'applied' });
  });

  it('should fill an empty linkedin url but skip one already set (fill-empty-only)', async () => {
    const { repo: emptyRepo, calls: emptyCalls } = makeRepo({ linkedinUrl: null });
    const { repo: setRepo, calls: setCalls } = makeRepo({ linkedinUrl: 'linkedin.com/in/existing' });

    const filled = await updateFriend({ id: 'p1', linkedinUrl: 'https://ca.linkedin.com/in/ada' }, emptyRepo);
    const skipped = await updateFriend({ id: 'p1', linkedinUrl: 'https://www.linkedin.com/in/other' }, setRepo);

    expect((filled as { fields: unknown[] }).fields).toContainEqual({ field: 'linkedinUrl', status: 'applied' });
    expect(emptyCalls.find((c) => c.fn === 'setLinkedinUrl')?.args[1]).toBe('linkedin.com/in/ada');
    expect((skipped as { fields: unknown[] }).fields).toContainEqual({
      field: 'linkedinUrl',
      status: 'skipped',
      reason: 'already set (pass overwrite:true to replace)',
    });
    expect(setCalls.find((c) => c.fn === 'setLinkedinUrl')).toBeUndefined();
  });

  it('should treat a whitespace-only stored value as empty and fill it', async () => {
    const { repo } = makeRepo({ mailingAddress: '   ' });

    const result = await updateFriend({ id: 'p1', mailingAddress: '5 New St' }, repo);

    const outcome = result.ok ? result.fields.find((f) => f.field === 'mailingAddress') : undefined;
    expect(outcome).toEqual({ field: 'mailingAddress', status: 'applied' });
  });

  it('should gate the note field on contactNote, not the derived rhythm note', async () => {
    const { repo, calls } = makeRepo({ contactNote: 'existing note' });

    const result = await updateFriend({ id: 'p1', note: 'newer note' }, repo);

    const outcome = result.ok ? result.fields.find((f) => f.field === 'note') : undefined;
    expect(outcome?.status).toBe('skipped');
    const noteCall = calls.find((c) => c.fn === 'setNote');
    expect(noteCall).toBeUndefined();
  });

  it('should skip an already-set birthday and apply an empty one', async () => {
    const { repo: repoWithBday } = makeRepo({ birthday: { month: 1, day: 1, year: null } });
    const { repo: repoNoBday, calls: callsNoBday } = makeRepo({ birthday: null });

    const skipped = await updateFriend({ id: 'p1', birthday: { month: 5, day: 5 } }, repoWithBday);
    const applied = await updateFriend({ id: 'p2', birthday: { month: 5, day: 5 } }, repoNoBday);

    const skippedOutcome = skipped.ok ? skipped.fields[0] : undefined;
    const appliedOutcome = applied.ok ? applied.fields[0] : undefined;
    expect(skippedOutcome?.status).toBe('skipped');
    expect(appliedOutcome?.status).toBe('applied');
    const bdayCall = callsNoBday.find((c) => c.fn === 'setBirthday');
    expect(bdayCall?.args).toEqual(['p2', { month: 5, day: 5, year: null }]);
  });

  it('should union tags regardless of the overwrite flag (a union never clobbers)', async () => {
    const { repo, calls } = makeRepo({ phone: '+14155550100' });

    const result = await updateFriend({ id: 'p1', tags: ['Investor'] }, repo);

    const tagsOutcome = result.ok ? result.fields.find((f) => f.field === 'tags') : undefined;
    const addTagsCall = calls.find((c) => c.fn === 'addTags');
    expect(tagsOutcome).toEqual({ field: 'tags', status: 'applied' });
    expect(addTagsCall?.args).toEqual(['p1', ['Investor'], 'linkedin']);
  });

  it('should report tags skipped when every provided tag is already present', async () => {
    const { repo } = makeRepo({ phone: null });

    // First add seeds the tag; the second (case/whitespace variant) is a dedupe no-op.
    await updateFriend({ id: 'p1', tags: ['Product Manager'] }, repo);
    const result = await updateFriend({ id: 'p1', tags: ['  product   manager  '] }, repo);

    const tagsOutcome = result.ok ? result.fields.find((f) => f.field === 'tags') : undefined;
    expect(tagsOutcome).toEqual({ field: 'tags', status: 'skipped', reason: 'already present' });
  });

  it('should treat a missing tags field as a no-op on update', async () => {
    const { repo, calls } = makeRepo({ phone: null });

    await updateFriend({ id: 'p1', phone: '5551234' }, repo);

    expect(calls.filter((c) => c.fn === 'addTags')).toHaveLength(0);
  });

  it('should ignore fields that were not provided (only read the person once)', async () => {
    const { repo, calls } = makeRepo({ phone: null });

    const result = await updateFriend({ id: 'p1' }, repo);

    const outcomes = result.ok ? result.fields : [{ field: 'unexpected' }];
    expect(outcomes).toEqual([]);
    const getCalls = calls.filter((c) => c.fn === 'getPerson');
    expect(getCalls).toHaveLength(1);
  });
});

/**
 * The "Updated" pill for information the Assistant (or the contact poll) discovers on its own.
 *
 * Same seam and same rule as discovered relationships: everything reaching this bridge is automated by
 * construction, so the stamp can live here — while the friend card, which calls the repository setters
 * directly, never passes through and stays unbadged.
 *
 * What differs is that `updateFriend` can write things that are NOT the friend's information, so the
 * stamp is scoped to the four fields that are (see `BADGE_WORTHY_FIELDS`).
 */
describe('updateFriend — the "Updated" pill for discovered information', () => {
  const stamps = (calls: Call[]): Call[] => calls.filter((c) => c.fn === 'markInfoFieldsUpdated');

  it('should stamp a DISCOVERED BIRTHDAY — the gap this closes', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', birthday: { month: 4, day: 12 } }, repo);

    expect(stamps(calls)).toHaveLength(1);
    expect(stamps(calls)[0].args).toEqual(['p1']);
  });

  it('should stamp a phone, email, or address the contact poll filled in', async () => {
    for (const patch of [
      { phone: '+15551234567' },
      { email: 'ada@example.com' },
      { mailingAddress: 'Vancouver, BC, Canada' },
    ]) {
      const { repo, calls } = makeRepo({});

      await updateFriend({ id: 'p1', ...patch }, repo);

      expect(stamps(calls)).toHaveLength(1);
    }
  });

  it('should NOT stamp a NOTE — that is a record of activity, not of who they are', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', note: 'Talked about their move to Whistler.' }, repo);

    expect(calls.some((c) => c.fn === 'setNote')).toBe(true); // the note was written…
    expect(stamps(calls)).toHaveLength(0); // …and correctly said nothing
  });

  it('should NOT stamp TAGS — those are the user’s own filing labels', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', tags: ['climbing', 'whistler'] }, repo);

    expect(calls.some((c) => c.fn === 'addTags')).toBe(true);
    expect(stamps(calls)).toHaveLength(0);
  });

  it('should NOT stamp a LINKEDIN URL — a profile link is not a change in their details', async () => {
    // Also the bulk path: enrichment touches hundreds of people, where "everyone is Updated" says nothing.
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', linkedinUrl: 'https://www.linkedin.com/in/ada' }, repo);

    expect(calls.some((c) => c.fn === 'setLinkedinUrl')).toBe(true);
    expect(stamps(calls)).toHaveLength(0);
  });

  it('should stamp when an informational field rides along with a note', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', birthday: { month: 4, day: 12 }, note: 'From our chat.' }, repo);

    expect(stamps(calls)).toHaveLength(1);
  });

  it('should NOT stamp a fill-empty pass that SKIPPED everything', async () => {
    // The contact poll's normal run: every field already has a value, so nothing was written. This is the
    // case that would otherwise re-light the pill on every pass, forever.
    const { repo, calls } = makeRepo({
      phone: '+15550000000',
      email: 'held@example.com',
      mailingAddress: 'Somewhere',
      birthday: { month: 1, day: 1, year: null },
    });

    const result = await updateFriend(
      {
        id: 'p1',
        phone: '+15551234567',
        email: 'ada@example.com',
        mailingAddress: 'Vancouver, BC',
        birthday: { month: 4, day: 12 },
      },
      repo,
    );

    expect(result.ok ? result.fields.every((f) => f.status === 'skipped') : false).toBe(true);
    expect(stamps(calls)).toHaveLength(0);
  });

  it('should NOT stamp an INVALID value, or an empty payload', async () => {
    const { repo, calls } = makeRepo({});
    await updateFriend({ id: 'p1', birthday: { month: 99, day: 99 } }, repo);

    const { repo: emptyRepo, calls: emptyCalls } = makeRepo({});
    await updateFriend({ id: 'p1' }, emptyRepo);

    expect(stamps(calls)).toHaveLength(0);
    expect(stamps(emptyCalls)).toHaveLength(0);
  });

  it('should NOT stamp an unknown person', async () => {
    const { repo, calls } = makeRepo();

    await updateFriend({ id: 'ghost', birthday: { month: 4, day: 12 } }, repo);

    expect(stamps(calls)).toHaveLength(0);
  });

  it('should stamp ONCE for a multi-field update', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend(
      { id: 'p1', phone: '+15551234567', email: 'ada@example.com', birthday: { month: 4, day: 12 } },
      repo,
    );

    expect(stamps(calls)).toHaveLength(1);
  });

  it('should stamp AFTER the field is written, never before', async () => {
    const { repo, calls } = makeRepo({});

    await updateFriend({ id: 'p1', birthday: { month: 4, day: 12 } }, repo);

    const names = calls.map((c) => c.fn);
    expect(names.indexOf('markInfoFieldsUpdated')).toBeGreaterThan(names.indexOf('setBirthday'));
  });

  it('should NOT stamp on createFriend — a brand-new friend is New, not Updated', async () => {
    const { repo, calls } = makeRepo({});

    await createFriend({ name: 'Ada Lovelace', birthday: { month: 4, day: 12 } }, repo);

    expect(calls.some((c) => c.fn === 'setBirthday')).toBe(true);
    expect(stamps(calls)).toHaveLength(0);
  });
});

describe('addRelationships', () => {
  it('should error when id is missing', async () => {
    const { repo, calls } = makeRepo();

    const result = await addRelationships({ id: '  ', relationships: [] }, repo);

    expect(result).toEqual({ ok: false, error: 'id is required' });
    expect(calls).toHaveLength(0);
  });

  it('should error when the target person does not exist, writing nothing', async () => {
    // `makeRepo()` with no person is the "getPerson resolves undefined" case — which is exactly what
    // the synthetic self/"You" id produced. Writing anyway would insert a relationship anchored to
    // nothing: reported as a success, then invisible forever.
    const { repo, calls } = makeRepo();

    const result = await addRelationships(
      { id: 'you', relationships: [{ name: 'Ellie', relationship: 'daughter' }] },
      repo,
    );

    expect(result).toEqual({ ok: false, error: 'no person found with id "you"' });
    expect(calls.filter((c) => c.fn === 'addRelationship')).toHaveLength(0);
  });

  it('should add a new relationship and report it applied', async () => {
    const { repo, calls } = makeRepo({});

    const result = await addRelationships(
      { id: 'p1', relationships: [{ name: 'Jamie Doe', relationship: 'wife' }] },
      repo,
    );

    const outcomes = result.ok ? result.relationships : [];
    expect(outcomes).toEqual([{ name: 'Jamie Doe', relationship: 'wife', status: 'applied' }]);
    const addCall = calls.find((c) => c.fn === 'addRelationship');
    expect(addCall?.args).toEqual(['p1', { name: 'Jamie Doe', relationship: 'wife', birthday: null }]);
  });

  it('should skip an identical (name, relationship) that is already present (fill-empty-only)', async () => {
    const { repo } = makeRepo({});

    // Seed the same relationship first, then add it again — the second is a no-op skip.
    await addRelationships({ id: 'p1', relationships: [{ name: 'Sam', relationship: 'son' }] }, repo);
    const result = await addRelationships(
      // Case/whitespace differences must still dedupe to the same relationship.
      { id: 'p1', relationships: [{ name: '  sam  ', relationship: 'SON' }] },
      repo,
    );

    const outcome = result.ok ? result.relationships[0] : undefined;
    expect(outcome).toEqual({ name: 'sam', relationship: 'SON', status: 'skipped', reason: 'already present' });
  });

  it('should dedupe duplicates WITHIN a single payload (applied once, then skipped)', async () => {
    const { repo } = makeRepo({});

    const result = await addRelationships(
      {
        id: 'p1',
        relationships: [
          { name: 'Alex', relationship: 'daughter' },
          { name: 'Alex', relationship: 'daughter' },
        ],
      },
      repo,
    );

    const statuses = result.ok ? result.relationships.map((r) => r.status) : [];
    expect(statuses).toEqual(['applied', 'skipped']);
  });

  it('should pass a valid birthday through and drop an out-of-range one (still add the row)', async () => {
    const { repo, calls } = makeRepo({});

    const result = await addRelationships(
      {
        id: 'p1',
        relationships: [
          { name: 'Mom', relationship: 'mother', birthday: { month: 6, day: 2, year: 1960 } },
          { name: 'Dad', relationship: 'father', birthday: { month: 13, day: 40 } },
        ],
      },
      repo,
    );

    const statuses = result.ok ? result.relationships.map((r) => r.status) : [];
    expect(statuses).toEqual(['applied', 'applied']);
    const addCalls = calls.filter((c) => c.fn === 'addRelationship');
    expect(addCalls[0].args[1]).toEqual({
      name: 'Mom',
      relationship: 'mother',
      birthday: { month: 6, day: 2, year: 1960 },
    });
    // The invalid birthday is dropped to null; the relationship is still added.
    expect(addCalls[1].args[1]).toEqual({ name: 'Dad', relationship: 'father', birthday: null });
  });

  it('should mark a blank name or relationship invalid and not write it', async () => {
    const { repo, calls } = makeRepo({});

    const result = await addRelationships(
      { id: 'p1', relationships: [{ name: '   ', relationship: 'wife' }] },
      repo,
    );

    const outcome = result.ok ? result.relationships[0] : undefined;
    expect(outcome?.status).toBe('invalid');
    expect(calls.filter((c) => c.fn === 'addRelationship')).toHaveLength(0);
  });

  // ── LINKING an existing person ────────────────────────────────────────────────────────────────
  // `relatedPersonId` is what makes a relationship row a real edge rather than a name: the repository
  // writes the reciprocal pair, so linking someone's wife also puts them on her card as her husband.
  describe('relatedPersonId (linking)', () => {
    it('should link through the repository instead of writing a free-text row', async () => {
      const { repo, calls } = makeRepo({});

      const result = await addRelationships(
        { id: 'p1', relationships: [{ name: 'Jamie Doe', relationship: 'wife', relatedPersonId: 'p2' }] },
        repo,
      );

      const outcomes = result.ok ? result.relationships : [];
      expect(outcomes).toEqual([
        { name: 'Jamie Doe', relationship: 'wife', linked: true, status: 'applied' },
      ]);
      expect(calls.find((c) => c.fn === 'linkRelationship')?.args).toEqual(['p1', 'p2', 'wife']);
      // The free-text path must not ALSO run — that would leave a duplicate unlinked row behind.
      expect(calls.filter((c) => c.fn === 'addRelationship')).toHaveLength(0);
    });

    it('should report an already-linked pair as skipped', async () => {
      const { repo } = makeRepo({});
      const input = { id: 'p1', relationships: [{ name: 'Jamie', relationship: 'wife', relatedPersonId: 'p2' }] };

      await addRelationships(input, repo);
      const result = await addRelationships(input, repo);

      const outcome = result.ok ? result.relationships[0] : undefined;
      expect(outcome).toEqual({
        name: 'Jamie', relationship: 'wife', linked: true, status: 'skipped', reason: 'already linked',
      });
    });

    it('should refuse a self-link, matching repository.linkRelationship', async () => {
      const { repo, calls } = makeRepo({});

      const result = await addRelationships(
        { id: 'p1', relationships: [{ name: 'Themselves', relationship: 'brother', relatedPersonId: 'p1' }] },
        repo,
      );

      const outcome = result.ok ? result.relationships[0] : undefined;
      expect(outcome).toEqual({
        name: 'Themselves',
        relationship: 'brother',
        linked: true,
        status: 'invalid',
        reason: 'a person cannot be their own relative',
      });
      expect(calls.filter((c) => c.fn === 'linkRelationship')).toHaveLength(0);
    });

    it('should refuse a link to an id with no people row, on the SAME rule as the target', async () => {
      // The synthetic self/"You" id is how an invisible row got written in the first place; a link's
      // far end has to clear the same bar as its near end.
      const { repo, calls } = makeRepo({}, { missingPeople: ['ghost'] });

      const result = await addRelationships(
        { id: 'p1', relationships: [{ name: 'Nobody', relationship: 'son', relatedPersonId: 'ghost' }] },
        repo,
      );

      const outcome = result.ok ? result.relationships[0] : undefined;
      expect(outcome?.status).toBe('invalid');
      expect(outcome?.reason).toBe('no person found with id "ghost"');
      expect(calls.filter((c) => c.fn === 'linkRelationship')).toHaveLength(0);
    });

    it('should surface a repository refusal rather than reporting the link applied', async () => {
      // linkRelationship refuses on a bar the bridge does NOT check: either person must have a
      // stored NAME, not merely a row. The picker can offer a nameless person (they match on a phone
      // number), so this is reachable — and a silent 'applied' here is the invisible-write bug again.
      const { repo } = makeRepo({});
      repo.linkRelationship = async () => 'refused';

      const result = await addRelationships(
        { id: 'p1', relationships: [{ name: 'Jamie', relationship: 'wife', relatedPersonId: 'p2' }] },
        repo,
      );

      expect(result.ok ? result.relationships[0] : undefined).toEqual({
        name: 'Jamie', relationship: 'wife', linked: true, status: 'invalid', reason: 'the link was refused',
      });
    });

    it('should ignore a birthday on a linked item — the relative has a card of their own', async () => {
      const { repo, calls } = makeRepo({});

      await addRelationships(
        {
          id: 'p1',
          relationships: [
            { name: 'Jamie', relationship: 'wife', relatedPersonId: 'p2', birthday: { month: 6, day: 2 } },
          ],
        },
        repo,
      );

      expect(calls.find((c) => c.fn === 'linkRelationship')?.args).toEqual(['p1', 'p2', 'wife']);
      expect(calls.filter((c) => c.fn === 'setBirthday')).toHaveLength(0);
    });

    it('should still require a name and a relationship on a linked item', async () => {
      const { repo, calls } = makeRepo({});

      const result = await addRelationships(
        { id: 'p1', relationships: [{ name: 'Jamie', relationship: '  ', relatedPersonId: 'p2' }] },
        repo,
      );

      expect(result.ok ? result.relationships[0].status : undefined).toBe('invalid');
      expect(calls.filter((c) => c.fn === 'linkRelationship')).toHaveLength(0);
    });

    it('should mix linked and free-text items in ONE payload', async () => {
      const { repo, calls } = makeRepo({});

      const result = await addRelationships(
        {
          id: 'p1',
          relationships: [
            { name: 'Jamie', relationship: 'wife', relatedPersonId: 'p2' },
            { name: 'Rufus', relationship: 'son' },
          ],
        },
        repo,
      );

      const outcomes = result.ok ? result.relationships : [];
      expect(outcomes.map((r) => [r.status, Boolean(r.linked)])).toEqual([
        ['applied', true],
        ['applied', false],
      ]);
      expect(calls.filter((c) => c.fn === 'linkRelationship')).toHaveLength(1);
      expect(calls.filter((c) => c.fn === 'addRelationship')).toHaveLength(1);
    });
  });

  /**
   * Learning who someone's partner or children are is learning their information, so a DISCOVERED
   * relationship earns the "Updated" pill and a New-and-Updated appearance. Everything arriving here is
   * the desktop Assistant calling in; a manual in-app add goes straight to the repository and never
   * passes through this bridge, which is what keeps it unbadged.
   *
   * The one rule is truthfulness: the stamp follows a real write, never an intention to write.
   */
  describe('the "Updated" pill for discovered relationships', () => {
    const stamps = (calls: Call[]): Call[] => calls.filter((c) => c.fn === 'markInfoFieldsUpdated');

    it('should stamp when a free-text relationship was actually written', async () => {
      const { repo, calls } = makeRepo({});

      await addRelationships({ id: 'p1', relationships: [{ name: 'Jamie', relationship: 'wife' }] }, repo);

      expect(stamps(calls)).toHaveLength(1);
      expect(stamps(calls)[0].args).toEqual(['p1']);
    });

    it('should stamp when a LINKED relationship was written', async () => {
      const { repo, calls } = makeRepo({});

      await addRelationships(
        { id: 'p1', relationships: [{ name: 'Jamie', relationship: 'wife', relatedPersonId: 'p2' }] },
        repo,
      );

      expect(stamps(calls)).toHaveLength(1);
    });

    it('should NOT stamp when every relationship was already present', async () => {
      // The Assistant re-running a discovery pass finds the same family again. Nothing changed, so
      // nothing should be announced — otherwise the pill re-lights on every pass forever.
      const { repo } = makeRepo({});
      await addRelationships({ id: 'p1', relationships: [{ name: 'Sam', relationship: 'son' }] }, repo);

      const { repo: repo2, calls } = makeRepo({});
      await addRelationships({ id: 'p1', relationships: [{ name: 'Sam', relationship: 'son' }] }, repo2);
      calls.length = 0; // ignore the seeding pass on this repo
      await addRelationships({ id: 'p1', relationships: [{ name: 'Sam', relationship: 'son' }] }, repo2);

      expect(stamps(calls)).toHaveLength(0);
    });

    it('should NOT stamp when every item was invalid', async () => {
      const { repo, calls } = makeRepo({});

      await addRelationships({ id: 'p1', relationships: [{ name: '  ', relationship: '  ' }] }, repo);

      expect(stamps(calls)).toHaveLength(0);
    });

    it('should NOT stamp when a link was refused', async () => {
      // A self-link is refused by the repository, so nothing was written.
      const { repo, calls } = makeRepo({});

      await addRelationships(
        { id: 'p1', relationships: [{ name: 'Themself', relationship: 'wife', relatedPersonId: 'p1' }] },
        repo,
      );

      expect(stamps(calls)).toHaveLength(0);
    });

    it('should NOT stamp for an empty payload, or an unknown person', async () => {
      const { repo, calls } = makeRepo({});
      await addRelationships({ id: 'p1', relationships: [] }, repo);

      const { repo: missingRepo, calls: missingCalls } = makeRepo();
      await addRelationships({ id: 'ghost', relationships: [{ name: 'A', relationship: 'son' }] }, missingRepo);

      expect(stamps(calls)).toHaveLength(0);
      expect(stamps(missingCalls)).toHaveLength(0);
    });

    it('should stamp ONCE for a batch, not once per relationship', async () => {
      // A discovery pass finding a whole family is one change to that person's information.
      const { repo, calls } = makeRepo({});

      await addRelationships(
        {
          id: 'p1',
          relationships: [
            { name: 'Jamie', relationship: 'wife' },
            { name: 'Rufus', relationship: 'son' },
            { name: 'Ellie', relationship: 'daughter' },
          ],
        },
        repo,
      );

      expect(stamps(calls)).toHaveLength(1);
    });

    it('should stamp when SOME items applied and others were skipped', async () => {
      // Partial progress is still progress — one new family member is a real change.
      const { repo, calls } = makeRepo({});
      await addRelationships({ id: 'p1', relationships: [{ name: 'Sam', relationship: 'son' }] }, repo);
      calls.length = 0;

      await addRelationships(
        {
          id: 'p1',
          relationships: [
            { name: 'Sam', relationship: 'son' }, // already present
            { name: 'Ada', relationship: 'daughter' }, // new
          ],
        },
        repo,
      );

      expect(stamps(calls)).toHaveLength(1);
    });

    it('should stamp AFTER the relationship rows are written, never before', async () => {
      // Ordering is the mechanical half of truthfulness: if the stamp landed first, a write that then
      // threw would leave a pill claiming a change that never happened.
      const { repo, calls } = makeRepo({});

      await addRelationships({ id: 'p1', relationships: [{ name: 'Jamie', relationship: 'wife' }] }, repo);

      const names = calls.map((c) => c.fn);
      expect(names.indexOf('markInfoFieldsUpdated')).toBeGreaterThan(names.indexOf('addRelationship'));
    });
  });
});
