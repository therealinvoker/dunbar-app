/// <reference types="jest" />
import { Modal } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import {
  REVIEW_PROMPT_CANCEL,
  REVIEW_PROMPT_CONFIRM,
  REVIEW_PROMPT_MESSAGE,
  REVIEW_PROMPT_TITLE,
  ReviewPrompt,
} from './ReviewPrompt';
import { requestReviewConsent, resetReviewPromptForTests } from '@/hooks/use-review-prompt';

// The dialog reads theme-aware styles via `use-theme`, which transitively pulls in the SQLite-backed
// circle registry; stub the db to the no-db path so these tests don't need a native binding.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ReviewPrompt />);
  });
  return tree;
}

/** Whether the dialog is actually on screen. */
function isVisible(tree: TestRenderer.ReactTestRenderer): boolean {
  return tree.root.findByType(Modal).props.visible === true;
}

/** Every string rendered anywhere in the tree. */
function texts(tree: TestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll((n) => typeof n.props?.children === 'string')
    .map((n) => n.props.children as string);
}

/** The innermost pressable whose label is `label`. */
function button(tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance {
  const matches = tree.root.findAll(
    (n) =>
      typeof n.props?.onPress === 'function' &&
      n.findAll((c) => c.props?.children === label).length > 0,
  );
  return matches[matches.length - 1];
}

function press(tree: TestRenderer.ReactTestRenderer, label: string): void {
  act(() => {
    button(tree, label).props.onPress();
  });
}

beforeEach(() => {
  resetReviewPromptForTests();
});

describe('ReviewPrompt', () => {
  it('should render nothing visible until an ask is raised', () => {
    const tree = render();

    expect(isVisible(tree)).toBe(false);
  });

  it('should show the ask, warning the user it will open the App Store', () => {
    const tree = render();

    act(() => {
      void requestReviewConsent();
    });

    expect(isVisible(tree)).toBe(true);
    expect(texts(tree)).toEqual(
      expect.arrayContaining([
        REVIEW_PROMPT_TITLE,
        REVIEW_PROMPT_MESSAGE,
        REVIEW_PROMPT_CONFIRM,
        REVIEW_PROMPT_CANCEL,
      ]),
    );
    // The honest cost of shipping this without a native build must be stated up front.
    expect(REVIEW_PROMPT_MESSAGE).toContain('App Store');
  });

  it('should resolve true and dismiss when the user consents', async () => {
    const tree = render();
    let consent!: Promise<boolean>;
    act(() => {
      consent = requestReviewConsent();
    });

    press(tree, REVIEW_PROMPT_CONFIRM);

    await expect(consent).resolves.toBe(true);
    expect(isVisible(tree)).toBe(false);
  });

  it('should resolve false and dismiss when the user declines', async () => {
    const tree = render();
    let consent!: Promise<boolean>;
    act(() => {
      consent = requestReviewConsent();
    });

    press(tree, REVIEW_PROMPT_CANCEL);

    await expect(consent).resolves.toBe(false);
    expect(isVisible(tree)).toBe(false);
  });

  it('should treat a backdrop tap or hardware back as declining', async () => {
    const tree = render();
    let consent!: Promise<boolean>;
    act(() => {
      consent = requestReviewConsent();
    });

    act(() => {
      tree.root.findByType(Modal).props.onRequestClose();
    });

    await expect(consent).resolves.toBe(false);
  });
});

describe('requestReviewConsent', () => {
  it('should decline rather than stack a second dialog on top of a live one', async () => {
    render();
    act(() => {
      void requestReviewConsent();
    });

    await expect(requestReviewConsent()).resolves.toBe(false);
  });

  it('should be askable again once the first ask has been answered', async () => {
    const tree = render();
    let first!: Promise<boolean>;
    act(() => {
      first = requestReviewConsent();
    });
    press(tree, REVIEW_PROMPT_CANCEL);
    await first;

    act(() => {
      void requestReviewConsent();
    });

    expect(isVisible(tree)).toBe(true);
  });
});
