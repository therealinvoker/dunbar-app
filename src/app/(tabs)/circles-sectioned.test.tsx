/// <reference types="jest" />
//
// PERFORMANCE guard for the Circles board's A-Z sectioned model — the derivation
// that made a single circle move freeze the JS thread for 2-3 seconds.
//
// The board splits its per-circle work in two: `byCircle` buckets and sorts the
// circles rendered as FLAT lists, while an over-threshold circle on the default
// sort is deliberately left UNSORTED there because `buildSectionedRows` re-sorts
// whatever it is given. So the biggest ring's sort lives in the `sectionedByKey`
// memo — whose inputs are freshly-allocated objects on every bucketing pass. Every
// store bump therefore rebuilt it from scratch: thousands of name parses plus an
// O(n log n) collating sort, none of it inside the `PERF bucketing` probe, which
// is why the log read `bucketing 3-15ms` while the thread was gone for seconds.
//
// These assert the contract that stops it coming back, using the screen's own
// `PERF sectioned full=/fold=/reuse=` breadcrumb: a bump that changed nobody must
// REUSE, and a one-person move must FOLD. A regression to rebuilding shows up as
// `full=1`.

import {
  act,
  getMockPeople,
  makePerson,
  render,
  rerender,
  setMockPeople,
  setMockSettings,
} from '@/test-support/circles-screen-harness';

import { getUndoDebugEvents } from '@/lib/undo-debug';

/** Members enough to put the ring over `SECTION_THRESHOLD` (200) and section it. */
const RING_SIZE = 250;

/** Spread the names across the alphabet so the model has many real sections. */
function makeRing(size: number): ReturnType<typeof makePerson>[] {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return Array.from({ length: size }, (_, i) =>
    makePerson(`p${String(i).padStart(4, '0')}`, `${letters[i % 26]}name${i} Last${i % 7}`, 'network'),
  );
}

/** The screen's most recent `PERF sectioned` breadcrumb. */
function lastSectionedLine(): string {
  const lines = getUndoDebugEvents()
    .map((e) => e.line)
    .filter((l) => l.startsWith('PERF sectioned'));
  return lines[lines.length - 1] ?? '';
}

describe('Circles ▸ sectioned model is not rebuilt on every store bump', () => {
  afterEach(() => {
    setMockPeople([]);
    setMockSettings({});
  });

  it('should build the big ring once on mount', () => {
    setMockPeople(makeRing(RING_SIZE));

    const tree = render();

    // One honest full build for the cold cache — nothing to fold against yet.
    expect(lastSectionedLine()).toContain('full=1');

    act(() => tree.unmount());
  });

  it('should REUSE the model across a bump that changed nobody', () => {
    setMockPeople(makeRing(RING_SIZE));
    const tree = render();

    // A background write hands back a fresh people array holding the very same
    // person objects — by far the most common bump on device.
    setMockPeople([...getMockPeople()]);
    rerender(tree);

    // No parse, no sort, no reassembly: the previous model object is handed back,
    // so the list below is given identical `data` and skips too.
    expect(lastSectionedLine()).toContain('full=0 fold=0 reuse=1');

    act(() => tree.unmount());
  });

  it('should FOLD a one-person circle move instead of rebuilding the ring', () => {
    setMockPeople(makeRing(RING_SIZE));
    const tree = render();
    const mover = getMockPeople()[100]!;

    // Exactly what the picker's deferred `setCircle` produces: one person's row is
    // replaced with a moved copy, every other row is the object the fold kept.
    setMockPeople(
      getMockPeople().map((p) => (p.id === mover.id ? { ...p, circle: 'inner' } : p)),
    );
    rerender(tree);

    // The ring the mover LEFT folds — the remaining order is still sorted, so this
    // costs a linear reference scan and a reassembly, not a re-sort.
    expect(lastSectionedLine()).toContain('full=0 fold=1');

    act(() => tree.unmount());
  });

  it('should drop the mover from the sectioned rows it renders', () => {
    setMockPeople(makeRing(RING_SIZE));
    const tree = render();
    const mover = getMockPeople()[100]!;

    setMockPeople(
      getMockPeople().map((p) => (p.id === mover.id ? { ...p, circle: 'inner' } : p)),
    );
    rerender(tree);

    // Folding must not merely be cheap, it must be RIGHT: the moved person is gone
    // from the ring's rendered rows, and the rest of the ring is intact.
    const ids = sectionedRowIds(tree);
    expect(ids).toHaveLength(RING_SIZE - 1);
    expect(ids).not.toContain(mover.id);

    act(() => tree.unmount());
  });
});

/**
 * The ids of every person carried by a rendered sectioned list (headers dropped).
 *
 * De-duplicated because the `data` array is threaded through several nested nodes
 * (the list and its wrappers), so a plain `findAll` reports the same rows once per
 * level.
 */
function sectionedRowIds(tree: ReturnType<typeof render>): string[] {
  const lists = tree.root.findAll(
    (n) =>
      Array.isArray(n.props.data) &&
      n.props.data.some(
        (row: unknown) =>
          typeof row === 'object' && row != null && 'type' in row && 'person' in row,
      ),
    { deep: true },
  );
  const ids = new Set<string>();
  for (const list of lists) {
    for (const row of list.props.data as { type: string; person?: { id: string } }[]) {
      if (row.type === 'row' && row.person) ids.add(row.person.id);
    }
  }
  return [...ids];
}
