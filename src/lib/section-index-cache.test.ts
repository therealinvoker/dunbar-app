/// <reference types="jest" />

// Guards the incremental A-Z sectioned model behind the Circles board's big
// rings. Two contracts matter, and the second is a performance contract with
// teeth:
//   (1) a folded model is INDISTINGUISHABLE from a full rebuild, and
//   (2) folding does not touch rows that didn't change.
// (2) is asserted by counting `getName` calls. That is not a proxy for
// convenience — `getName`'s result is what gets name-parsed and collated, so the
// call count IS the expensive work, which makes the guard exact and immune to
// machine speed. A regression that reverts to rebuilding every bump shows up here
// as n calls instead of 0.

import {
  buildSectionedRowsCached,
  createSectionedCache,
  createSectionedFoldStats,
} from './section-index-cache';
import { buildSectionedRows, type SectionedModel } from './section-index';

type Contact = { id: string; name: string };

const getName = (c: Contact) => c.name;
const getId = (c: Contact) => c.id;

/** The model's rendered shape, flattened so two models compare by value. */
function shapeOf(model: SectionedModel<Contact>): string[] {
  return model.rows.map((r) => (r.type === 'header' ? `H:${r.letter}` : `${r.person.name}#${r.person.id}`));
}

/** A stable pool of contacts big enough that a full rebuild is obviously wasteful. */
function makeContacts(count: number): Contact[] {
  const firsts = ['Ada', 'Bea', 'Cara', 'Dan', 'Eve', 'Finn', 'Gus', 'Hana', 'Ivo', 'Jo'];
  const lasts = ['Adams', 'Bell', 'Cole', 'Diaz', 'Ellis', 'Ford'];
  return Array.from({ length: count }, (_, i) => ({
    id: `p${String(i).padStart(5, '0')}`,
    name: `${firsts[i % firsts.length]} ${lasts[i % lasts.length]}`,
  }));
}

describe('buildSectionedRowsCached', () => {
  it('should produce exactly what a full build produces on a cold cache', () => {
    const members = makeContacts(50);
    const cache = createSectionedCache<Contact>();

    const cached = buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);

    expect(shapeOf(cached)).toEqual(shapeOf(buildSectionedRows(members, getName, getId)));
  });

  it('should hand back the SAME model object when nothing changed, touching no row', () => {
    const members = makeContacts(500);
    const cache = createSectionedCache<Contact>();
    const first = buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    const spy = jest.fn(getName);
    const stats = createSectionedFoldStats();

    // A background store bump re-runs the memo with the very same member objects.
    const second = buildSectionedRowsCached(cache, 'net', members, spy, getId, getName, stats);

    // Same object, so downstream memos and the FlatList see identical `data`.
    expect(second).toBe(first);
    // The whole point: not one name was re-read, let alone re-parsed or collated.
    expect(spy).not.toHaveBeenCalled();
    expect(stats).toEqual({ full: 0, fold: 0, reuse: 1 });
  });

  it('should fold a one-person circle move without re-keying anyone else', () => {
    const members = makeContacts(500);
    const cache = createSectionedCache<Contact>();
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    // The move: this person left the ring, so they are simply absent now. Every
    // other row is the exact same object the people-list fold kept.
    const moved = members[200]!;
    const remaining = members.filter((c) => c.id !== moved.id);
    const spy = jest.fn(getName);
    const stats = createSectionedFoldStats();

    const folded = buildSectionedRowsCached(cache, 'net', remaining, spy, getId, getName, stats);

    // Identical to rebuilding from scratch, and the mover is gone.
    expect(shapeOf(folded)).toEqual(shapeOf(buildSectionedRows(remaining, getName, getId)));
    expect(shapeOf(folded)).not.toContain(`${moved.name}#${moved.id}`);
    // A departure needs no name work at all: the order minus a row is still sorted.
    expect(spy).not.toHaveBeenCalled();
    expect(stats).toEqual({ full: 0, fold: 1, reuse: 0 });
  });

  it('should fold an arrival into the right section, parsing only the newcomer', () => {
    const members = makeContacts(500);
    const cache = createSectionedCache<Contact>();
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    const arrival: Contact = { id: 'zz-new', name: 'Mona Quill' };
    const next = [...members, arrival];
    const spy = jest.fn(getName);
    const stats = createSectionedFoldStats();

    const folded = buildSectionedRowsCached(cache, 'net', next, spy, getId, getName, stats);

    expect(shapeOf(folded)).toEqual(shapeOf(buildSectionedRows(next, getName, getId)));
    // Exactly one name read: the newcomer's. Everyone else was reference-identical.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(arrival);
    expect(stats).toEqual({ full: 0, fold: 1, reuse: 0 });
  });

  it('should swap a fresh object reference in place without reordering', () => {
    const members = makeContacts(100);
    const cache = createSectionedCache<Contact>();
    const before = buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    // A reload handed back an equal-but-new object for one person (same name).
    const replaced = { ...members[40]! };
    const next = members.map((c) => (c.id === replaced.id ? replaced : c));

    const after = buildSectionedRowsCached(cache, 'net', next, getName, getId, getName);

    // Order is untouched, but the model now carries the NEW reference, so the row
    // re-renders with fresh data instead of showing a stale object.
    expect(shapeOf(after)).toEqual(shapeOf(before));
    const row = after.rows.find((r) => r.type === 'row' && r.person.id === replaced.id);
    expect(row).toMatchObject({ type: 'row' });
    expect(row!.type === 'row' && row!.person).toBe(replaced);
  });

  it('should re-place a renamed person under their new letter', () => {
    const members = makeContacts(60);
    const cache = createSectionedCache<Contact>();
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    const renamed = { ...members[3]!, name: 'Zane Zeal' };
    const next = members.map((c) => (c.id === renamed.id ? renamed : c));

    const folded = buildSectionedRowsCached(cache, 'net', next, getName, getId, getName);

    expect(shapeOf(folded)).toEqual(shapeOf(buildSectionedRows(next, getName, getId)));
    // Landed in Z, not left behind under their old letter.
    const names = folded.rows.filter((r) => r.type === 'row').map((r) => r.person.name);
    expect(names[names.length - 1]).toBe('Zane Zeal');
  });

  it('should rebuild fully when the name-order token changes', () => {
    const members = makeContacts(40);
    const cache = createSectionedCache<Contact>();
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    // A last-name-first preference flip mints a new formatter identity.
    const flipped = (c: Contact) => c.name;
    const stats = createSectionedFoldStats();

    buildSectionedRowsCached(cache, 'net', members, flipped, getId, flipped, stats);

    expect(stats).toEqual({ full: 1, fold: 0, reuse: 0 });
  });

  it('should fall back to a full sort — still correct — when most of the circle churns', () => {
    const members = makeContacts(200);
    const cache = createSectionedCache<Contact>();
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);
    // Half the ring renamed: past the fold budget, so folding would lose.
    const churned = members.map((c, i) =>
      i % 2 === 0 ? { ...c, name: `Zed ${c.id}` } : c,
    );
    const stats = createSectionedFoldStats();

    const rebuilt = buildSectionedRowsCached(cache, 'net', churned, getName, getId, getName, stats);

    expect(stats).toEqual({ full: 1, fold: 0, reuse: 0 });
    expect(shapeOf(rebuilt)).toEqual(shapeOf(buildSectionedRows(churned, getName, getId)));
  });

  it('should keep each circle on its own cached order', () => {
    const net = makeContacts(30);
    const inner = makeContacts(10).map((c) => ({ ...c, id: `i-${c.id}` }));
    const cache = createSectionedCache<Contact>();

    const netModel = buildSectionedRowsCached(cache, 'net', net, getName, getId, getName);
    const innerModel = buildSectionedRowsCached(cache, 'inner', inner, getName, getId, getName);

    expect(shapeOf(netModel)).toEqual(shapeOf(buildSectionedRows(net, getName, getId)));
    expect(shapeOf(innerModel)).toEqual(shapeOf(buildSectionedRows(inner, getName, getId)));
  });

  it('should stay identical to a full build across a long run of mixed changes', () => {
    // Folds compound: each one builds on the last cached order, so a single
    // mis-placed insert would silently corrupt every later pass. Walk a realistic
    // sequence and re-check against the ground truth every step.
    const cache = createSectionedCache<Contact>();
    let members = makeContacts(300);
    buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);

    for (let step = 0; step < 25; step += 1) {
      if (step % 3 === 0) {
        members = members.filter((_, i) => i !== step % members.length);
      } else if (step % 3 === 1) {
        members = [...members, { id: `new-${step}`, name: `Kit Rowe${step}` }];
      } else {
        const target = members[step % members.length]!;
        members = members.map((c) =>
          c.id === target.id ? { ...c, name: `Nia Vale${step}` } : c,
        );
      }

      const folded = buildSectionedRowsCached(cache, 'net', members, getName, getId, getName);

      expect(shapeOf(folded)).toEqual(shapeOf(buildSectionedRows(members, getName, getId)));
    }
  });
});
