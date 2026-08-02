/// <reference types="jest" />
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { Person } from '@/data/types';
import {
  addInfoSuggestions,
  clearInfoSuggestions,
  removeInfoSuggestion,
} from '@/hooks/use-info-suggestions';

import { SuggestionToastController } from './SuggestionToastController';

// Control the people list; the store is the real one (single source of truth).
let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
}));

// Spy the persistent-toast writes the controller drives.
const mockShow = jest.fn();
const mockClear = jest.fn();
jest.mock('@/hooks/use-persistent-toast', () => ({
  showPersistentToast: (...a: unknown[]) => mockShow(...a),
  clearPersistentToast: (...a: unknown[]) => mockClear(...a),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));

function person(id: string, name: string): Person {
  return {
    id,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    circle: 'inner',
    cadence: 'monthly',
    channelLabel: 'usually texts',
    lastContactDays: 1,
    lastContactAt: Date.now(),
  } as Person;
}

type ShowArgs = [string, { onPress: () => void; onDismiss?: () => void }];
const lastShow = (): ShowArgs => mockShow.mock.calls[mockShow.mock.calls.length - 1] as ShowArgs;

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(SuggestionToastController));
  });
};

describe('SuggestionToastController', () => {
  beforeEach(() => {
    mockPeople = [person('p1', 'Jane Doe'), person('p2', 'Sam Lee')];
    mockShow.mockReset();
    mockClear.mockReset();
    mockPush.mockReset();
    clearInfoSuggestions();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    clearInfoSuggestions();
  });

  it('should raise ONE aggregated toast whose tap opens the Assistant list', () => {
    mount();

    act(() => {
      addInfoSuggestions([
        { token: 't1', personId: 'p1', field: 'mailing_address', value: '1 New St', replyExcerpt: '', receivedAt: 1 },
        { token: 't2', personId: 'p2', field: 'email', value: 'sam@x.com', replyExcerpt: '', receivedAt: 2 },
      ]);
    });

    const [message, options] = lastShow();

    expect(message).toBe('2 suggested updates');

    options.onPress();

    expect(mockPush).toHaveBeenCalledWith('/request-info');
  });

  it('should clear the toast once every suggestion is resolved', () => {
    mount();

    act(() => {
      addInfoSuggestions([
        { token: 't1', personId: 'p1', field: 'email', value: 'jane@x.com', replyExcerpt: '', receivedAt: 1 },
      ]);
    });
    mockClear.mockReset();

    act(() => {
      removeInfoSuggestion('p1', 't1', 'email');
    });

    expect(mockClear).toHaveBeenCalled();
  });

  it('should stay dismissed until a NEWER suggestion arrives', () => {
    mount();

    act(() => {
      addInfoSuggestions([
        { token: 't1', personId: 'p1', field: 'email', value: 'jane@x.com', replyExcerpt: '', receivedAt: 1 },
      ]);
    });
    const [, options] = lastShow();
    mockShow.mockReset();

    // Dismiss the current set — the controller must not re-raise it for the same signature.
    act(() => {
      options.onDismiss?.();
    });

    expect(mockShow).not.toHaveBeenCalled();

    // A genuinely newer suggestion (later receivedAt) re-raises the toast.
    act(() => {
      addInfoSuggestions([
        { token: 't1', personId: 'p1', field: 'phone', value: '+14155550100', replyExcerpt: '', receivedAt: 5 },
      ]);
    });

    expect(mockShow).toHaveBeenCalled();
  });
});
