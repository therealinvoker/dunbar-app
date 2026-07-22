/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import ImportFromMac from './import';

// The import route reaches the theme/repository through the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Params are swapped per-test so we can exercise both the routine (message CSV) and destructive
// (mode=fulldb) launches. `useRouter` is stubbed so the "Cancel"/"Done" actions are inert.
let mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), canGoBack: () => false, replace: jest.fn() }),
}));

const mockIngestFullDb = jest.fn().mockResolvedValue({ bytes: 10 });
jest.mock('@/lib/db-handoff', () => ({
  ingestFullDbFromLan: (...args: unknown[]) => mockIngestFullDb(...args),
}));

const mockImportMessages = jest.fn().mockResolvedValue({ added: 2, updated: 1 });
jest.mock('@/lib/messages-handoff', () => ({
  importMessagesFromMac: (...args: unknown[]) => mockImportMessages(...args),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

/** Render the screen inside act(), flushing the mount effect. */
async function renderScreen(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ImportFromMac />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** Find a Pressable (Button) whose rendered text descendants match `label`. */
function findButton(tree: TestRenderer.ReactTestRenderer, label: RegExp): ReactTestInstance | undefined {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((node) => {
      const texts = node.findAll(
        (child) => typeof child.type === 'string' && (child.type as string) === 'Text',
      );
      return texts.some((t) => {
        const kids = t.props.children;
        const text = Array.isArray(kids) ? kids.join('') : String(kids ?? '');
        return label.test(text);
      });
    });
}

describe('ImportFromMac route', () => {
  beforeEach(() => {
    mockIngestFullDb.mockClear();
    mockImportMessages.mockClear();
    mockParams = {};
  });

  it('should run the routine message import immediately (no destructive gate)', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok' };

    await renderScreen();

    expect(mockImportMessages).toHaveBeenCalledTimes(1);
    expect(mockIngestFullDb).not.toHaveBeenCalled();
  });

  it('should NOT overwrite the phone on a mode=fulldb scan until the user confirms', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'fulldb' };

    const tree = await renderScreen();

    // The destructive ingest must not have fired just from scanning.
    expect(mockIngestFullDb).not.toHaveBeenCalled();
    // A confirmation button is presented instead.
    const confirm = findButton(tree, /Replace all data on this phone/i);
    expect(confirm).toBeDefined();
  });

  it('should overwrite the phone only after the explicit destructive confirmation', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'fulldb' };

    const tree = await renderScreen();
    const confirm = findButton(tree, /Replace all data on this phone/i);

    await act(async () => {
      confirm?.props.onPress();
    });

    expect(mockIngestFullDb).toHaveBeenCalledTimes(1);
    expect(mockIngestFullDb).toHaveBeenCalledWith({ host: '10.0.0.2', port: '5555', token: 'tok' });
  });
});
