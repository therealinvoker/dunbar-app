/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { Circle, Text as SvgText } from 'react-native-svg';

import { Muted } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import type { ConnectionOverlap } from '@/lib/connection-overlap';

import { ConnectionVenn } from './ConnectionVenn';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const OVERLAP: ConnectionOverlap = {
  onlyContacts: 3,
  onlyCalendar: 2,
  onlyMessages: 1,
  contactsCalendar: 4,
  contactsMessages: 5,
  calendarMessages: 6,
  all: 7,
  contactsTotal: 19,
  calendarTotal: 19,
  messagesTotal: 19,
  none: 0,
  total: 28,
};

const svgTextValues = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAllByType(SvgText)
    .map((n: ReactTestInstance) => n.props.children)
    .map((v) => String(v));

describe('ConnectionVenn', () => {
  it('should draw three circles, one per connector', () => {
    const tree = render(<ConnectionVenn overlap={OVERLAP} />);

    const circles = tree.root.findAllByType(Circle);

    expect(circles).toHaveLength(3);
  });

  it('should label every one of the seven Venn regions with its count', () => {
    const tree = render(<ConnectionVenn overlap={OVERLAP} />);

    const labels = svgTextValues(tree);

    expect(labels).toEqual(['3', '2', '1', '4', '5', '6', '7']);
  });

  it('should render the region counts in a sans (non-serif) font family', () => {
    const tree = render(<ConnectionVenn overlap={OVERLAP} />);

    const fontFamilies = tree.root
      .findAllByType(SvgText)
      .map((n: ReactTestInstance) => n.props.fontFamily);

    // Every count sets an explicit sans family (the app sans token under Jest's
    // native path) so the browser never falls back to its default SVG serif.
    expect(fontFamilies).toHaveLength(7);
    for (const family of fontFamilies) {
      expect(family).toBe(Fonts.sans);
      expect(String(family)).not.toMatch(/serif|Newsreader|Times/i);
    }
  });

  it('should render a legend entry with the total for each connector', () => {
    const tree = render(<ConnectionVenn overlap={OVERLAP} />);

    const legendText = tree.root
      .findAllByType(Muted)
      .map((n: ReactTestInstance) =>
        (Array.isArray(n.props.children) ? n.props.children : [n.props.children])
          .map(String)
          .join(''),
      );

    expect(legendText).toEqual(['Contacts · 19', 'Calendar · 19', 'Messages · 19']);
  });

  it('should still render all region labels when every count is zero', () => {
    const empty: ConnectionOverlap = {
      onlyContacts: 0,
      onlyCalendar: 0,
      onlyMessages: 0,
      contactsCalendar: 0,
      contactsMessages: 0,
      calendarMessages: 0,
      all: 0,
      contactsTotal: 0,
      calendarTotal: 0,
      messagesTotal: 0,
      none: 0,
      total: 0,
    };

    const tree = render(<ConnectionVenn overlap={empty} />);
    const labels = svgTextValues(tree);

    expect(labels).toEqual(['0', '0', '0', '0', '0', '0', '0']);
  });
});
