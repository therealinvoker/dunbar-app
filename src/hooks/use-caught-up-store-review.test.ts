/// <reference types="jest" />
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useCaughtUpStoreReview } from './use-caught-up-store-review';

// The policy is exercised in `lib/store-review.test.ts`; here we only assert the WIRING — that the
// Today deck's active page turns into exactly one trigger call at the right moment.
const mockNoteCaughtUpReached = jest.fn();
jest.mock('@/lib/store-review', () => ({
  noteCaughtUpReached: () => mockNoteCaughtUpReached(),
}));

const Host = ({ atCaughtUpCard }: { atCaughtUpCard: boolean }) => {
  useCaughtUpStoreReview(atCaughtUpCard);
  return null;
};

let renderer: ReactTestRenderer | null = null;

function mount(atCaughtUpCard: boolean): void {
  act(() => {
    renderer = create(createElement(Host, { atCaughtUpCard }));
  });
}

function update(atCaughtUpCard: boolean): void {
  act(() => {
    renderer?.update(createElement(Host, { atCaughtUpCard }));
  });
}

describe('useCaughtUpStoreReview', () => {
  beforeEach(() => {
    mockNoteCaughtUpReached.mockClear();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should not fire while the deck sits on a card the user still has to act on', () => {
    mount(false);

    expect(mockNoteCaughtUpReached).not.toHaveBeenCalled();
  });

  it('should fire when the deck settles on the caught-up card', () => {
    mount(false);
    update(true);

    expect(mockNoteCaughtUpReached).toHaveBeenCalledTimes(1);
  });

  it('should fire immediately when the caught-up card is the deck\u2019s opening page', () => {
    // The empty-deck case: with no birthdays and no due nudges the caught-up card IS index 0, so a
    // brand-new user lands on it the instant the Today tab mounts.
    mount(true);

    expect(mockNoteCaughtUpReached).toHaveBeenCalledTimes(1);
  });

  it('should fire once per arrival, not once per render', () => {
    // The Today tab re-renders constantly — the lazy feed grows, celebrations start and stop, the
    // day key rolls. Only a false→true transition is an arrival.
    mount(true);
    update(true);
    update(true);

    expect(mockNoteCaughtUpReached).toHaveBeenCalledTimes(1);
  });

  it('should fire again when the user swipes away and comes back', () => {
    // The hook reports arrivals honestly; collapsing repeats to one ask is the policy's job (and the
    // persisted once-ever flag's), not something to bury in a screen-level effect.
    mount(true);
    update(false);
    update(true);

    expect(mockNoteCaughtUpReached).toHaveBeenCalledTimes(2);
  });
});
