/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Card } from '@/components/Card';
import { BrightColors } from '@/constants/theme';
import type { Person } from '@/data/types';
import {
  addInfoSuggestions,
  clearInfoSuggestions,
  type InfoSuggestion,
} from '@/hooks/use-info-suggestions';

import { currentFieldDisplay, proposedFieldDisplay, SuggestedUpdates } from './SuggestedUpdates';

// The theme hook reaches through the repository to the SQLite-backed db, absent
// under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockApply = jest.fn();
const mockApplyToPerson = jest.fn();
jest.mock('@/data/repository', () => ({
  applyInfoRequestAnswerByToken: (...a: unknown[]) => mockApply(...a),
  applyInfoAnswerToPerson: (...a: unknown[]) => mockApplyToPerson(...a),
}));

const mockShowSuccessToast = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (...a: unknown[]) => mockShowSuccessToast(...a),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const person: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner' as Person['circle'],
  cadence: 'weekly' as Person['cadence'],
  channelLabel: 'usually texts',
  email: 'old@doe.com',
  lastContactDays: 3,
  lastContactAt: 0,
  hasRealContact: true,
  rhythmProgress: 0.2,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

function suggestion(over: Partial<InfoSuggestion> = {}): InfoSuggestion {
  return {
    token: 'tok1',
    personId: 'p1',
    field: 'email',
    value: 'new@doe.com',
    replyExcerpt: 'my new email is new@doe.com',
    receivedAt: 1,
    ...over,
  };
}

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <SuggestedUpdates person={person} />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      n.props.accessibilityLabel === label &&
      typeof n.props.onPress === 'function',
  )[0];

describe('SuggestedUpdates', () => {
  beforeEach(() => {
    mockApply.mockReset();
    mockApply.mockResolvedValue(true);
    mockApplyToPerson.mockReset();
    mockApplyToPerson.mockResolvedValue(true);
    mockShowSuccessToast.mockReset();
    clearInfoSuggestions();
  });

  afterEach(() => {
    act(() => {
      clearInfoSuggestions();
    });
  });

  it('should render nothing when the friend has no suggestions', () => {
    const tree = render();

    const heading = tree.root.findAll(
      (n) => typeof n.children?.[0] === 'string' && n.children[0] === 'Suggested updates',
    );

    expect(heading).toHaveLength(0);
  });

  it('should show a proposed field as old → new with the reply excerpt', () => {
    act(() => {
      addInfoSuggestions([suggestion()]);
    });

    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Suggested updates');
    expect(json).toContain('old@doe.com');
    expect(json).toContain('new@doe.com');
    expect(json).toContain('my new email is new@doe.com');
  });

  it('should draw the card with the amber attention border (theme token, not a hardcoded hex)', () => {
    act(() => {
      addInfoSuggestions([suggestion()]);
    });
    const tree = render();

    const card = tree.root.findByType(Card);
    const style = StyleSheet.flatten(card.props.style);

    // Amber "attention" border via the theme token; width unchanged at 1.
    expect(style.borderColor).toBe(BrightColors.amber);
    expect(style.borderWidth).toBe(1);
  });

  it('should apply the field through the repository seam on Accept and clear the suggestion', async () => {
    act(() => {
      addInfoSuggestions([suggestion()]);
    });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Accept Email')?.props.onPress();
    });

    expect(mockApply).toHaveBeenCalledWith('tok1', { email: 'new@doe.com' });
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Email updated');
    expect(JSON.stringify(tree.toJSON())).not.toContain('Suggested updates');
  });

  it('should apply a TOKEN-LESS (vCard) suggestion via the personId seam on Accept', async () => {
    act(() => {
      addInfoSuggestions([
        suggestion({ token: undefined, field: 'mailing_address', value: '412 Main St, Reno, NV 89501' }),
      ]);
    });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Accept Mailing address')?.props.onPress();
    });

    // No token → the person-scoped seam is used, and the request-token seam is NOT touched.
    expect(mockApplyToPerson).toHaveBeenCalledWith('p1', { mailing_address: '412 Main St, Reno, NV 89501' });
    expect(mockApply).not.toHaveBeenCalled();
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Mailing address updated');
    expect(JSON.stringify(tree.toJSON())).not.toContain('Suggested updates');
  });

  it('should discard the suggestion on Reject without applying anything', () => {
    act(() => {
      addInfoSuggestions([suggestion()]);
    });
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Reject Email')?.props.onPress();
    });

    expect(mockApply).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).not.toContain('Suggested updates');
  });

  it('currentFieldDisplay/proposedFieldDisplay format known and empty values', () => {
    const oldEmail = currentFieldDisplay(person, 'email');
    const missingPhone = currentFieldDisplay({ ...person, phone: undefined }, 'phone');
    const newBirthday = proposedFieldDisplay('birthday', { month: 3, day: 14, year: 1990 });

    expect(oldEmail).toBe('old@doe.com');
    expect(missingPhone).toBe('Not set');
    expect(newBirthday).toBe('March 14, 1990');
  });
});
