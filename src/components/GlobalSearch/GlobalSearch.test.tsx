/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';
import type { MessageHit } from '@/lib/messages-bridge';

import { registerOverlayOpen } from '@/components/SidePanel/overlay-registry';

import {
  FRIENDS_GROUP_LABEL,
  GlobalSearch,
  MESSAGES_GROUP_LABEL,
  SEARCH_RESULTS_SCROLL_ID,
} from './GlobalSearch';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const mockPeopleList: Person[] = [];
let mockAllTags: { personId: string; tag: string }[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeopleList,
  useAllRelationships: () => [],
  useAllTags: () => mockAllTags,
}));

// Drag-to-merge reuses the SAME shared merge path as the Clean-up-contacts
// screen (`mergePeopleWithUndo`). Capture the call so we can assert the dragged
// + target ids are handed to the real repository routine; keep every other
// export real so the theme hook's no-db path still resolves.
const mockMergePeopleWithUndo = jest.fn((..._args: unknown[]) =>
  Promise.resolve({ survivorId: 'j1', undo: {} as unknown }),
);
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  mergePeopleWithUndo: (...args: unknown[]) => mockMergePeopleWithUndo(...args),
}));

// The message-search state machine is unit-tested on its own; here we mock it so
// the combined desktop dropdown can be driven deterministically (and so we can
// assert it is NEVER referenced on native).
type MessageState = ReturnType<typeof makeMessageState>;
const makeMessageState = () => ({
  hits: [] as MessageHit[],
  available: false,
  hasMore: false,
  loadingMore: false,
  loadMore: jest.fn(),
});
let mockMessageState: MessageState = makeMessageState();
const mockUseMessageSearch = jest.fn((..._args: unknown[]) => mockMessageState);
jest.mock('@/hooks/use-message-search', () => ({
  useMessageSearch: (...args: unknown[]) => mockUseMessageSearch(...args),
}));

const person = (over: Partial<Person> & Pick<Person, 'id' | 'name'>): Person =>
  ({
    initials: over.name.slice(0, 1),
    circle: 'inner',
    cadence: 'monthly',
    channelLabel: '',
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...over,
  }) as Person;

const makeHit = (over: Partial<MessageHit> = {}): MessageHit => ({
  personId: 'a',
  personName: 'Ada Lovelace',
  handle: '+15550001111',
  chatId: 7,
  isGroup: false,
  chatName: null,
  snippet: 'about coffee tomorrow',
  matchCount: 1,
  date: '2024-01-01T00:00:00Z',
  macSeconds: 987,
  messageRowId: 55,
  ...over,
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <GlobalSearch />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label);

const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === 'Search your people' && typeof n.props.onChangeText === 'function',
  )[0];

// The draggable friend-result wrappers are the DOM <div>s carrying `draggable`.
const dragRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.type === 'div' && n.props.draggable === true);

// A minimal HTML5 DataTransfer stand-in: onDragStart writes the dragged id,
// onDrop reads it back — the same channel the real drag uses.
const makeDataTransfer = () => {
  const store: Record<string, string> = {};
  return {
    effectAllowed: '',
    dropEffect: '',
    setData: (key: string, value: string) => {
      store[key] = value;
    },
    getData: (key: string) => store[key] ?? '',
  };
};

beforeEach(() => {
  mockPeopleList.length = 0;
  mockAllTags = [];
  mockPush.mockClear();
  mockMessageState = makeMessageState();
  mockUseMessageSearch.mockClear();
  mockMergePeopleWithUndo.mockClear();
});

describe('GlobalSearch (native)', () => {
  it('should render a search icon button that opens the /search overlay', () => {
    const tree = render();

    const button = byLabel(tree, 'Search your people')[0];
    act(() => button.props.onPress());

    expect(button.props.accessibilityRole).toBe('button');
    expect(mockPush).toHaveBeenCalledWith('/search');
  });

  it('should NOT reference the message-search hook on native (friends-only)', () => {
    render();

    expect(mockUseMessageSearch).not.toHaveBeenCalled();
  });
});

describe('GlobalSearch (web)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should filter people by the typed query and show matching results under a Friends group', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    mockPeopleList.push(person({ id: '2', name: 'Grace Hopper' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('grace'));

    const friendsGroup = byLabel(tree, FRIENDS_GROUP_LABEL);
    const graceRow = byLabel(tree, 'Open Grace Hopper');
    const adaRow = byLabel(tree, 'Open Ada Lovelace');

    expect(friendsGroup.length).toBeGreaterThan(0);
    expect(graceRow.length).toBeGreaterThan(0);
    expect(adaRow.length).toBe(0);
  });

  it('should surface a friend when query tokens span DIFFERENT fields (name + address), not skip to messages', () => {
    // The reported bug: "david whistler" found no single field holding the whole
    // phrase, so the Friends group was empty and the dropdown showed only
    // Messages. Tokenized AND-matching surfaces David (name) who lives in
    // Whistler (address).
    mockPeopleList.push(person({ id: 'd1', name: 'David Levine', mailingAddress: 'Whistler, BC' }));
    mockPeopleList.push(person({ id: 'g1', name: 'Grace Hopper' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('david whistler'));

    const friendsGroup = byLabel(tree, FRIENDS_GROUP_LABEL);
    const davidRow = byLabel(tree, 'Open David Levine');
    const graceRow = byLabel(tree, 'Open Grace Hopper');

    expect(friendsGroup.length).toBeGreaterThan(0);
    expect(davidRow.length).toBeGreaterThan(0);
    expect(graceRow.length).toBe(0);
  });

  it('should surface a friend when a token lands in a tag-like note and another in the name', () => {
    mockPeopleList.push(
      person({ id: 'd2', name: 'David Levine', contactNote: 'ski crew · whistler · summit' }),
    );
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('whistler david'));

    const davidRow = byLabel(tree, 'Open David Levine');

    expect(davidRow.length).toBeGreaterThan(0);
  });

  it('should surface a friend by one of their tags in the Friends group', () => {
    mockPeopleList.push(person({ id: 't1', name: 'Ada Lovelace' }));
    mockPeopleList.push(person({ id: 't2', name: 'Grace Hopper' }));
    mockAllTags = [{ personId: 't1', tag: 'Product Manager' }];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('product manager'));

    const friendsGroup = byLabel(tree, FRIENDS_GROUP_LABEL);
    const adaRow = byLabel(tree, 'Open Ada Lovelace');
    const graceRow = byLabel(tree, 'Open Grace Hopper');

    expect(friendsGroup.length).toBeGreaterThan(0);
    expect(adaRow.length).toBeGreaterThan(0);
    expect(graceRow.length).toBe(0);
  });

  it('should navigate to the person detail when a friend result is selected', () => {
    mockPeopleList.push(person({ id: '42', name: 'Grace Hopper' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('grace'));
    act(() => byLabel(tree, 'Open Grace Hopper')[0].props.onPress());

    expect(mockPush).toHaveBeenCalledWith('/person/42');
  });

  it('should show BOTH a Friends group and a Messages group of hits for one query', () => {
    // Friend name and message snippet both contain the query, so one search fills
    // both groups.
    mockPeopleList.push(person({ id: 'a', name: 'Ada Coffee' }));
    mockMessageState.hits = [makeHit({ personId: 'a', personName: 'Ada Lovelace' })];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));

    const friendsGroup = byLabel(tree, FRIENDS_GROUP_LABEL);
    const messagesGroup = byLabel(tree, MESSAGES_GROUP_LABEL);
    const friendRow = byLabel(tree, 'Open Ada Coffee');
    const messageRow = byLabel(tree, 'Open Ada Lovelace — message match');
    const emphasized = tree.root.findAll((n) => n.props?.children === 'coffee');

    expect(friendsGroup.length).toBeGreaterThan(0);
    expect(messagesGroup.length).toBeGreaterThan(0);
    expect(friendRow.length).toBeGreaterThan(0);
    expect(messageRow.length).toBeGreaterThan(0);
    expect(emphasized.length).toBeGreaterThan(0);
  });

  it('should render the matched person\u2019s photo in a message result row (shared avatar)', () => {
    // The person is known and has a photo, so the message row shows the SAME
    // avatar the Friends rows use — a photo, not the initials monogram.
    mockPeopleList.push(person({ id: 'a', name: 'Ada Lovelace', photoUri: 'data:image/png;base64,PHOTOA' }));
    mockMessageState.hits = [makeHit({ personId: 'a', personName: 'Ada Lovelace' })];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));

    const photos = tree.root.findAll((n) => n.props?.source?.uri === 'data:image/png;base64,PHOTOA');

    expect(photos.length).toBeGreaterThan(0);
  });

  it('should resolve the person by the message handle when the hit\u2019s personId does not match', () => {
    // Real data: a message hit can be attributed to a DIFFERENT person row than
    // the contact that carries the avatar (e.g. an imported `imp_<phone>` row vs
    // the Contacts row, or a not-yet-merged duplicate). The handle still resolves
    // the known person so the photo shows.
    mockPeopleList.push(
      person({
        id: 'contact_x',
        name: 'Warwick Holland',
        phone: '+16042577173',
        email: 'warwick.holland@rbc.com',
        photoUri: 'data:image/png;base64,PHOTOW',
      }),
    );
    mockMessageState.hits = [
      makeHit({ personId: 'imp_999', personName: 'Warwick Holland', handle: 'warwick.holland@rbc.com' }),
    ];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));

    const photos = tree.root.findAll((n) => n.props?.source?.uri === 'data:image/png;base64,PHOTOW');

    expect(photos.length).toBeGreaterThan(0);
  });

  it('should fall back to the initials monogram when a message hit resolves to no known person', () => {
    // An unresolvable hit (a raw handle with no contact) keeps rendering sensibly:
    // the initials monogram from the hit's name, and no photo.
    mockMessageState.hits = [
      makeHit({ personId: 'nobody', personName: 'Zed Zephyr', handle: '+1-000-000-0000' }),
    ];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));

    const monogram = tree.root.findAll((n) => n.props?.children === 'ZZ');
    const anyPhoto = tree.root.findAll((n) => typeof n.props?.source?.uri === 'string');

    expect(monogram.length).toBeGreaterThan(0);
    expect(anyPhoto.length).toBe(0);
  });

  it('should deep-link to the clicked THREAD when a message hit is selected', () => {
    mockMessageState.hits = [
      makeHit({ personId: 'z', personName: 'Zoe Zed', chatId: 12, messageRowId: 99, macSeconds: 555 }),
    ];
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));
    act(() => byLabel(tree, 'Open Zoe Zed — message match')[0].props.onPress());

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/person/[id]',
      params: {
        id: 'z',
        threadChatId: '12',
        threadMessageRowId: '99',
        threadMacSeconds: '555',
      },
    });
  });

  it('should page older message hits when the dropdown is scrolled near the bottom', () => {
    mockMessageState.hits = [makeHit()];
    mockMessageState.hasMore = true;
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('coffee'));
    const scroll = tree.root.findAll((n) => typeof n.props.onScroll === 'function')[0];
    act(() =>
      scroll.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 1000 },
          contentSize: { height: 1050 },
          layoutMeasurement: { height: 400 },
        },
      }),
    );

    expect(mockMessageState.loadMore).toHaveBeenCalled();
  });

  it('should show an empty message when neither friends nor messages match', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('zzzznomatch'));

    const empty = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children.startsWith('No matches for'),
    );

    expect(empty.length).toBeGreaterThan(0);
  });

  it('should theme the results scrollbar for the dropdown scroll container', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('ada'));

    const styleTags = tree.root.findAll(
      (n) =>
        n.type === 'style' &&
        typeof n.props.children === 'string' &&
        n.props.children.includes(`#${SEARCH_RESULTS_SCROLL_ID}`),
    );
    const css = styleTags[0]?.props.children as string;

    expect(styleTags.length).toBe(1);
    expect(css).toContain('scrollbar-color');
    expect(css).toContain('::-webkit-scrollbar-thumb');
  });

  it('should clear the query when the clear affordance is pressed', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('ada'));
    act(() => byLabel(tree, 'Clear search')[0].props.onPress());

    const input = searchInput(tree);

    expect(input.props.value).toBe('');
  });

  it('should make friend result rows draggable so they can be merged together', () => {
    mockPeopleList.push(person({ id: 'j1', name: 'Joel Hansen' }));
    mockPeopleList.push(person({ id: 'j2', name: 'Joel Hansen' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('joel'));

    const rows = dragRows(tree);

    expect(rows).toHaveLength(2);
    expect(typeof rows[0].props.onDragStart).toBe('function');
    expect(typeof rows[0].props.onDrop).toBe('function');
  });

  it('should merge the dragged contact into the drop target via the shared merge path', () => {
    mockPeopleList.push(person({ id: 'j1', name: 'Joel Hansen' }));
    mockPeopleList.push(person({ id: 'j2', name: 'Joel Hansen' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('joel'));
    const dt = makeDataTransfer();
    act(() => dragRows(tree)[0].props.onDragStart({ dataTransfer: dt, preventDefault() {} }));
    act(() => dragRows(tree)[1].props.onDrop({ dataTransfer: dt, preventDefault() {} }));

    const ids = mockMergePeopleWithUndo.mock.calls[0]?.[0] as string[];

    expect(mockMergePeopleWithUndo).toHaveBeenCalledTimes(1);
    expect([...ids].sort()).toEqual(['j1', 'j2']);
  });

  it('should be a no-op when a contact is dropped onto itself', () => {
    mockPeopleList.push(person({ id: 'j1', name: 'Joel Hansen' }));
    mockPeopleList.push(person({ id: 'j2', name: 'Joel Hansen' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('joel'));
    const dt = makeDataTransfer();
    act(() => dragRows(tree)[0].props.onDragStart({ dataTransfer: dt, preventDefault() {} }));
    act(() => dragRows(tree)[0].props.onDrop({ dataTransfer: dt, preventDefault() {} }));

    expect(mockMergePeopleWithUndo).not.toHaveBeenCalled();
  });

  it('should hide the search box while a SidePanel overlay is open, and restore it on close', () => {
    let release!: () => void;
    act(() => {
      release = registerOverlayOpen();
    });
    const tree = render();

    const hiddenWhileOpen = byLabel(tree, 'Search your people');

    expect(hiddenWhileOpen.length).toBe(0);

    act(() => release());

    const restoredAfterClose = byLabel(tree, 'Search your people');

    expect(restoredAfterClose.length).toBeGreaterThan(0);
  });
});
