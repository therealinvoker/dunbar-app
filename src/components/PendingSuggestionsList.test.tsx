/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';
import { addInfoSuggestions, clearInfoSuggestions } from '@/hooks/use-info-suggestions';

import { PendingSuggestionsList } from './PendingSuggestionsList';

// Stub the db so the theme hook takes the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The people list + name-order + router are the only external inputs; control them directly.
let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
}));
jest.mock('@/hooks/use-name-order', () => ({
  useDisplayName: () => (name: string) => name,
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));

// Avatar reaches native image/tint paths; render an inert stub so the row is focused on copy + nav.
jest.mock('@/components/Avatar', () => ({
  Avatar: () => null,
}));

function person(over: Partial<Person> = {}): Person {
  return {
    id: 'p1',
    name: 'Jane Doe',
    initials: 'JD',
    circle: 'inner',
    cadence: 'monthly',
    channelLabel: 'usually texts',
    lastContactDays: 1,
    lastContactAt: Date.now(),
  } as Person;
}

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PendingSuggestionsList />);
  });
  return tree;
}

function row(tree: TestRenderer.ReactTestRenderer, name: string): ReactTestInstance | undefined {
  return tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === `Review suggested updates for ${name}`,
  )[0];
}

describe('PendingSuggestionsList', () => {
  beforeEach(() => {
    mockPeople = [];
    mockPush.mockReset();
    clearInfoSuggestions();
  });

  afterEach(() => {
    act(() => {
      clearInfoSuggestions();
    });
  });

  it('should render nothing when there are no pending suggestions', () => {
    const tree = render();

    expect(tree.toJSON()).toBeNull();
  });

  it('should list a pending suggestion with the friend name and proposed field', () => {
    mockPeople = [person()];
    const tree = render();

    act(() => {
      addInfoSuggestions([
        {
          token: 'tok1',
          personId: 'p1',
          field: 'mailing_address',
          value: '1 New St',
          replyExcerpt: '',
          receivedAt: 1,
        },
      ]);
    });

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Jane Doe');
    expect(json).toContain('New mailing address');
  });

  it('should open the friend detail card when a row is tapped', () => {
    mockPeople = [person()];
    const tree = render();

    act(() => {
      addInfoSuggestions([
        {
          token: 'tok1',
          personId: 'p1',
          field: 'email',
          value: 'jane@doe.com',
          replyExcerpt: '',
          receivedAt: 1,
        },
      ]);
    });
    act(() => {
      row(tree, 'Jane Doe')?.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/person/p1');
  });
});
