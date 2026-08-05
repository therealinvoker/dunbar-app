/// <reference types="jest" />
import { StyleSheet, Text, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { Pill } from './Pill';

// The theme hooks read the circle registry through the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path so the palette falls back to the defaults.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** The pill's own flattened container style (the outer View, not the label). */
const box = (tree: TestRenderer.ReactTestRenderer) =>
  StyleSheet.flatten(tree.root.findAllByType(View)[0].props.style) as Record<string, unknown>;

const labelStyle = (tree: TestRenderer.ReactTestRenderer) =>
  StyleSheet.flatten(tree.root.findAllByType(Text)[0].props.style) as Record<string, unknown>;

describe('Pill', () => {
  it('should fill with an explicit color', () => {
    const tree = render(<Pill label="Friends" color="#2E7D32" />);

    const style = box(tree);

    expect(style.backgroundColor).toBe('#2E7D32');
    expect(style.borderWidth).toBeUndefined();
  });

  // The Circle row puts an OUTLINED shared-circle pill beside a FILLED personal one. Both may wear
  // the same circle colour, so the fill/outline difference is what keeps the two kinds apart.
  it('should move an explicit color to the border and label when outlined', () => {
    const tree = render(<Pill label="VCs" color="#C0714B" outline />);

    const style = box(tree);
    const text = labelStyle(tree);

    expect(style.backgroundColor).toBe('transparent');
    expect(style.borderWidth).toBe(1);
    expect(style.borderColor).toBe('#C0714B');
    expect(text.color).toBe('#C0714B');
  });

  it('should outline in the tone’s own color when no color is given', () => {
    const tree = render(<Pill label="+2" tone="calm" outline />);

    const style = box(tree);
    const text = labelStyle(tree);

    // A nameless/overflow pill still has to be visible — it borrows the tone rather than
    // rendering an invisible transparent-on-transparent chip.
    expect(style.backgroundColor).toBe('transparent');
    expect(style.borderColor).toBe(text.color);
    expect(typeof style.borderColor).toBe('string');
  });
});
