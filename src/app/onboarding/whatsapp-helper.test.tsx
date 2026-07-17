/// <reference types="jest" />
import { strToU8, zipSync } from 'fflate';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { resetWhatsAppImport } from '@/lib/whatsapp-import';

import WhatsAppHelper from './whatsapp-helper';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the screen renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

// Self hints: the exporting user is "Me" with no saved phone.
jest.mock('@/hooks/use-user-display-name', () => ({ getUserDisplayName: () => 'Me' }));
jest.mock('@/hooks/use-user-profile', () => ({
  getUserProfile: () => ({ phone: '', email: '', mailingAddress: '', birthday: '', image: '' }),
}));

const mockImport = jest.fn(async (_rows: unknown) => ({ added: 1, updated: 0 }));
jest.mock('@/data/repository', () => ({
  importSpreadsheetPeople: (rows: unknown) => mockImport(rows),
}));
jest.mock('@/lib/scoring', () => ({ rescoreInBackground: jest.fn() }));

const mockGetDocument = jest.fn();
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: unknown[]) => mockGetDocument(...args),
}));

let mockBytes: Uint8Array<ArrayBufferLike> = new Uint8Array();
jest.mock('expo-file-system', () => ({
  File: class {
    async bytes() {
      return mockBytes;
    }
  },
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>,
    );
  });
  return tree;
}

function textOf(instance: ReactTestInstance): string {
  return instance.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

function findButton(tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((button) => textOf(button).includes(label))!;
}

/** Zip a `_chat.txt` transcript exactly like a WhatsApp export. */
function zipTranscript(transcript: string): Uint8Array {
  return zipSync({ '_chat.txt': strToU8(transcript) });
}

/** Flush the async import pipeline (picker → file → unzip → parse → import). */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  }
}

const DYAD = [
  '[15/05/2024, 14:31:00] Me: hi',
  '[15/05/2024, 14:32:00] John Smith: hey',
  '[16/05/2024, 9:00:00] John Smith: yo',
].join('\n');

const AMBIGUOUS = ['[15/05/2024, 14:31:00] Alice: hi', '[15/05/2024, 14:32:00] Bob: hey'].join('\n');

describe('WhatsAppHelper', () => {
  beforeEach(() => {
    mockBack.mockClear();
    mockImport.mockClear();
    mockGetDocument.mockReset();
    mockBytes = new Uint8Array();
    resetWhatsAppImport();
  });

  it('should render the per-conversation export instructions and honesty note', () => {
    const tree = render(<WhatsAppHelper />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Export Chat');
    expect(json).toContain('Without Media');
    expect(json).toContain('one chat at a time');
    expect(json).toContain('nothing is uploaded');
  });

  it('should parse the picked file and import the non-self sender', async () => {
    mockGetDocument.mockResolvedValue({ canceled: false, assets: [{ uri: 'file://chat.zip' }] });
    mockBytes = zipTranscript(DYAD);
    const tree = render(<WhatsAppHelper />);
    const button = findButton(tree, 'Choose your file');

    await act(async () => {
      button.props.onPress();
      await flush();
    });

    const rows = mockImport.mock.calls[0][0];
    expect(rows).toEqual([
      expect.objectContaining({ name: 'John Smith', phone: undefined, source: 'whatsapp', messageCount: 2 }),
    ]);
  });

  it('should show the self-chooser when self is ambiguous, then import the other person', async () => {
    mockGetDocument.mockResolvedValue({ canceled: false, assets: [{ uri: 'file://chat.zip' }] });
    mockBytes = zipTranscript(AMBIGUOUS);
    const tree = render(<WhatsAppHelper />);
    const button = findButton(tree, 'Choose your file');

    await act(async () => {
      button.props.onPress();
      await flush();
    });

    const hasChooser = JSON.stringify(tree.toJSON()).includes('Which of these is you?');
    expect(hasChooser).toBe(true);

    const aliceButton = findButton(tree, 'Alice');
    await act(async () => {
      aliceButton.props.onPress();
      await flush();
    });

    const rows = mockImport.mock.calls[0][0];
    expect(rows).toEqual([expect.objectContaining({ name: 'Bob', source: 'whatsapp' })]);
  });

  it('should expose accessible Choose-file and Close affordances', () => {
    const tree = render(<WhatsAppHelper />);

    const button = findButton(tree, 'Choose your file');
    const close = tree.root.find(
      (node) =>
        node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Close',
    );

    expect(button.props.accessibilityRole).toBe('button');
    expect(close.props.accessibilityLabel).toBe('Close');
  });
});
