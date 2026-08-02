/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { InfoRequestExplainer } from './InfoRequestExplainer';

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

const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label);
const pressableByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  );
const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
  tree.root.findAll((n) => typeof n.props.children === 'string' && n.props.children.includes(needle))
    .length > 0;

const press = (node: ReactTestInstance) =>
  act(() => {
    node.props.onPress();
  });

const TEXT_BACK_BODY =
  'They can just reply by text — Dunbar reads the reply on this Mac and updates their card ' +
  'for you automatically. On-device only; nothing leaves your Mac.';

describe('InfoRequestExplainer', () => {
  it('should render both options, the exact text-back copy, and the on-device assistant mark', () => {
    const tree = render(<InfoRequestExplainer path2Available onContinue={jest.fn()} />);

    const link = byLabel(tree, 'Send a secure link');
    const textBack = byLabel(tree, 'Let them text back');
    const mark = byLabel(tree, 'On-device assistant');

    expect(link.props.accessibilityRole).toBe('radio');
    expect(textBack.props.accessibilityRole).toBe('radio');
    expect(mark).toBeTruthy();
    expect(hasText(tree, TEXT_BACK_BODY)).toBe(true);
  });

  it('should keep Continue disabled and inert until an option is selected', () => {
    const onContinue = jest.fn();
    const tree = render(<InfoRequestExplainer path2Available onContinue={onContinue} />);

    const continueBtn = byLabel(tree, 'Continue');

    expect(continueBtn.props.accessibilityState).toEqual({ disabled: true });
    expect(continueBtn.props.disabled).toBe(true);
    press(continueBtn);

    expect(onContinue).not.toHaveBeenCalled();
  });

  it('should enable Continue after a pick and report the chosen option (link)', () => {
    const onContinue = jest.fn();
    const tree = render(<InfoRequestExplainer path2Available onContinue={onContinue} />);

    press(byLabel(tree, 'Send a secure link'));
    const continueBtn = byLabel(tree, 'Continue');

    expect(continueBtn.props.accessibilityState).toEqual({ disabled: false });
    press(continueBtn);

    expect(onContinue).toHaveBeenCalledWith('link', false);
  });

  it('should report the text-back option when selected', () => {
    const onContinue = jest.fn();
    const tree = render(<InfoRequestExplainer path2Available onContinue={onContinue} />);

    press(byLabel(tree, 'Let them text back'));
    press(byLabel(tree, 'Continue'));

    expect(onContinue).toHaveBeenCalledWith('textback', false);
  });

  it('should pass dontAskAgain=true once the checkbox is ticked alongside a pick', () => {
    const onContinue = jest.fn();
    const tree = render(<InfoRequestExplainer path2Available onContinue={onContinue} />);

    const checkbox = byLabel(tree, "Don't ask again");
    expect(checkbox.props.accessibilityRole).toBe('checkbox');
    expect(checkbox.props.accessibilityState).toEqual({ checked: false });

    press(checkbox);
    press(byLabel(tree, 'Let them text back'));
    press(byLabel(tree, 'Continue'));

    expect(onContinue).toHaveBeenCalledWith('textback', true);
  });

  it('should NOT let the checkbox alone satisfy the required choice', () => {
    const onContinue = jest.fn();
    const tree = render(<InfoRequestExplainer path2Available onContinue={onContinue} />);

    press(byLabel(tree, "Don't ask again"));
    press(byLabel(tree, 'Continue'));

    expect(onContinue).not.toHaveBeenCalled();
  });

  it('should show text-back as a non-selectable note (with the enable hint) when path2 is unavailable', () => {
    const tree = render(<InfoRequestExplainer path2Available={false} onContinue={jest.fn()} />);

    const linkPressables = pressableByLabel(tree, 'Send a secure link');
    const textBackPressables = pressableByLabel(tree, 'Let them text back');
    const mark = byLabel(tree, 'On-device assistant');

    expect(linkPressables).toHaveLength(1); // link stays selectable
    expect(textBackPressables).toHaveLength(0); // text-back is an informational note, not a radio
    expect(mark).toBeTruthy(); // the assistant mark still brands the note
    expect(hasText(tree, 'Turn on Full Disk Access')).toBe(true);
  });
});
