/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';

import { CoverageByField, computeFieldCoverage } from './CoverageByField';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The Assistant launcher gates on router + settings; here we only verify the CTA
// wires into it, so stub the hook and capture the launch options.
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

type Fields = {
  email?: boolean;
  phone?: boolean;
  birthday?: boolean;
  mailingAddress?: boolean;
};

const makePerson = (id: string, has: Fields = {}): Person => ({
  id,
  name: `Person ${id}`,
  initials: id.slice(0, 2).toUpperCase(),
  circle: 'friends',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.2,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
  ...(has.email ? { email: 'a@b.com' } : {}),
  ...(has.phone ? { phone: '+15550100' } : {}),
  ...(has.birthday ? { birthday: { month: 5, day: 4, year: null } } : {}),
  ...(has.mailingAddress ? { mailingAddress: '1 Main St' } : {}),
});

// Four friends with a distinct gap per field, so most-missing ordering is
// unambiguous: birthday missing for 4, mailing for 3, phone for 2, email for 1.
const SPREAD: Person[] = [
  makePerson('a', { email: true, phone: true, mailingAddress: true }),
  makePerson('b', { email: true, phone: true }),
  makePerson('c', { email: true }),
  makePerson('d', {}),
];

// Match only host instances (string `type`, e.g. 'View'/'Text') so a single
// logical element isn't double-counted through its composite wrapper.
const barRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.type === 'string' &&
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.includes('on file') &&
      n.props.accessibilityLabel.includes('missing'),
  );

const joinChildren = (children: unknown): string =>
  (Array.isArray(children) ? children : [children]).map(String).join('');

const textNodes = (tree: TestRenderer.ReactTestRenderer, value: string): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => typeof n.type === 'string' && joinChildren(n.props.children) === value,
  );

const cta = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) =>
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityRole === 'button' &&
      String(n.props.accessibilityLabel).startsWith('Ask friends'),
  );

afterEach(() => {
  mockStartAssistant.mockClear();
});

describe('computeFieldCoverage', () => {
  it('should count present/missing per field with the correct percentage', () => {
    const coverage = computeFieldCoverage(SPREAD);
    const byField = Object.fromEntries(coverage.map((r) => [r.field, r]));

    expect(byField.email).toMatchObject({ present: 3, missing: 1, total: 4, pct: 75 });
    expect(byField.phone).toMatchObject({ present: 2, missing: 2, total: 4, pct: 50 });
    expect(byField.mailing_address).toMatchObject({ present: 1, missing: 3, total: 4, pct: 25 });
    expect(byField.birthday).toMatchObject({ present: 0, missing: 4, total: 4, pct: 0 });
  });

  it('should order the rows most-missing first', () => {
    const order = computeFieldCoverage(SPREAD).map((r) => r.field);

    expect(order).toEqual(['birthday', 'mailing_address', 'phone', 'email']);
  });

  it('should treat an empty list as four all-zero rows', () => {
    const coverage = computeFieldCoverage([]);

    expect(coverage).toHaveLength(4);
    expect(coverage.every((r) => r.total === 0 && r.missing === 0 && r.pct === 0)).toBe(true);
  });
});

describe('CoverageByField', () => {
  it('should render the "Fill in the gaps" eyebrow', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const eyebrow = textNodes(tree, 'Fill in the gaps');

    expect(eyebrow.length).toBeGreaterThan(0);
  });

  it('should forward the layout style onto its surface card', () => {
    const tree = render(<CoverageByField people={SPREAD} style={{ flex: 1 }} />);

    const styledCards = tree.root.findAll((n) => {
      if (typeof n.type !== 'string') return false;
      const flat = StyleSheet.flatten(n.props.style) as
        | { borderRadius?: number; borderWidth?: number; flex?: number }
        | undefined;
      return !!flat && flat.borderRadius === Radius.xl && flat.borderWidth === 1 && flat.flex === 1;
    });

    expect(styledCards).toHaveLength(1);
  });

  it('should render one coverage bar per requestable field', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const rows = barRows(tree);

    expect(rows).toHaveLength(4);
  });

  it('should order the bars most-missing first', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const labels = barRows(tree).map((n) => String(n.props.accessibilityLabel));

    expect(labels[0]).toContain('Birthday');
    expect(labels[1]).toContain('Mailing address');
    expect(labels[2]).toContain('Phone');
    expect(labels[3]).toContain('Email');
  });

  it('should show an "N missing" count for each field', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    expect(textNodes(tree, '4 missing').length).toBeGreaterThan(0);
    expect(textNodes(tree, '1 missing').length).toBeGreaterThan(0);
  });

  it('should launch the assistant seeded with the missing fields, most-missing first', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    act(() => {
      cta(tree).props.onPress();
    });

    expect(mockStartAssistant).toHaveBeenCalledWith({
      presetFields: ['birthday', 'mailing_address', 'phone', 'email'],
    });
  });

  it('should label the CTA "✦ Use Assistant to ask friends to fill the gaps"', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const label = textNodes(tree, '✦ Use Assistant to ask friends to fill the gaps');

    expect(label).toHaveLength(1);
  });

  it('should center the CTA and separate it from the bars with top margin', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const flat = StyleSheet.flatten(cta(tree).props.style) as {
      alignSelf?: string;
      marginTop?: number;
    };

    expect(flat.alignSelf).toBe('center');
    expect(flat.marginTop).toBe(Spacing.md);
  });

  it('should show the caught-up message when every field is complete for everyone', () => {
    const complete = [
      makePerson('a', { email: true, phone: true, birthday: true, mailingAddress: true }),
    ];

    const tree = render(<CoverageByField people={complete} />);

    expect(textNodes(tree, "You're all caught up — Dunbar has every detail.").length).toBe(1);
    expect(barRows(tree)).toHaveLength(0);
  });

  it('should show the caught-up message when there are no friends', () => {
    const tree = render(<CoverageByField people={[]} />);

    expect(textNodes(tree, "You're all caught up — Dunbar has every detail.").length).toBe(1);
    expect(barRows(tree)).toHaveLength(0);
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(<CoverageByField people={SPREAD} />);

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});
