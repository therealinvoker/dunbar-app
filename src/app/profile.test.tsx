/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { DarkColors, LightColors } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { RelationshipRow } from '@/data/schema';

import Profile, {
  ADDRESS_SCROLL_ID,
  addressScrollbarCss,
  resolveProfileAvatarUri,
} from './profile';

// On web the screen wraps its content in a desktop-only `SidePanel`, whose
// default (native) build renders `null`. Stub it to pass children straight
// through so the web branch's content is present under the test renderer.
jest.mock('@/components/SidePanel', () => ({
  SidePanel: ({ children }: { children: React.ReactNode }) => children,
}));

// The web branch offers a person picker to link yourself from imported people.
// Stub it to capture the props it receives (so tests can assert it opens and
// drive its onSelect) without rendering the real searchable list.
const mockPeoplePicker = jest.fn();
jest.mock('@/components/PeoplePicker', () => ({
  PeoplePicker: (props: Record<string, unknown>) => {
    mockPeoplePicker(props);
    return null;
  },
}));

// The user's imported people, read by the web branch (empty ⇒ guidance fallback)
// AND by the top avatar to source the self person's photo.
const mockPeopleList: Person[] = [];
// The Household section reads the self person's own relationship rows off the same hook module.
let mockRelationships: RelationshipRow[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeopleList,
  useRelationships: () => mockRelationships,
}));

// The designated self person id (drives which imported person backs the "You"
// card and the Profile avatar's photo fallback). Empty ⇒ none designated.
const mockSelfPersonId = { value: '' };
jest.mock('@/hooks/use-self-person', () => ({
  setSelfPersonId: jest.fn(),
  useSelfPersonId: () => mockSelfPersonId.value,
}));

const makePerson = (over: Partial<Person> & Pick<Person, 'id' | 'name'>): Person =>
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

const lastPickerProps = (): Record<string, unknown> =>
  mockPeoplePicker.mock.calls.at(-1)?.[0] ?? {};

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  // The modal re-reads the linked contact on focus; keep it inert.
  useFocusEffect: () => {},
  useRouter: () => ({ dismissTo: mockDismissTo }),
}));

// The Test flow now creates/reuses a local "Dunbar Test" contact + info request
// through the repository; drive those directly (the real module reaches SQLite).
const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
const mockGetPerson = jest.fn();
const mockCreateManualPerson = jest.fn();
const mockSetCircle = jest.fn();
const mockCreateInfoRequest = jest.fn();
const mockLinkRelationship = jest.fn();
const mockAddRelationship = jest.fn();
const mockDeleteRelationship = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  getPerson: (...args: unknown[]) => mockGetPerson(...args),
  createManualPerson: (...args: unknown[]) => mockCreateManualPerson(...args),
  setCircle: (...args: unknown[]) => mockSetCircle(...args),
  createInfoRequest: (...args: unknown[]) => mockCreateInfoRequest(...args),
  linkRelationship: (...args: unknown[]) => mockLinkRelationship(...args),
  addRelationship: (...args: unknown[]) => mockAddRelationship(...args),
  deleteRelationship: (...args: unknown[]) => mockDeleteRelationship(...args),
}));

// The Test button now opens a native composer (SMS preferred, else Mail) instead
// of a browser link, so drive those directly.
const mockSmsAvailable = jest.fn();
const mockSendSMS = jest.fn();
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => mockSmsAvailable(),
  sendSMSAsync: (...args: unknown[]) => mockSendSMS(...args),
}));

// Email routes through the shared chosen-email-app composer; capture its calls
// and resolve to a launched hand-off. The first-run picker + per-client routing
// are covered by dedicated tests.
const mockComposeEmail = jest.fn();
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

const mockName = { value: 'Alex Rivera' };
jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: mockName.value, setName: jest.fn() }),
}));

const mockProfile = { phone: '', email: '', mailingAddress: '', birthday: '', image: '' };
const mockLinkMyContactCard = jest.fn();
const mockLinkProfileFromPerson = jest.fn();
const mockUnlinkMyContactCard = jest.fn();
const mockSetImage = jest.fn();
jest.mock('@/hooks/use-user-profile', () => ({
  useUserProfile: () => ({
    profile: mockProfile,
    setPhone: jest.fn(),
    setEmail: jest.fn(),
    setMailingAddress: jest.fn(),
    setBirthday: jest.fn(),
    setImage: (...args: unknown[]) => mockSetImage(...args),
  }),
  getUserProfile: () => mockProfile,
  linkMyContactCard: (...args: unknown[]) => mockLinkMyContactCard(...args),
  linkProfileFromPerson: (...args: unknown[]) => mockLinkProfileFromPerson(...args),
  unlinkMyContactCard: (...args: unknown[]) => mockUnlinkMyContactCard(...args),
}));

// The profile photo picker reuses the system image picker + the avatar-storage
// localizer (the SAME flow the person-detail "Change photo" uses); both hit
// native, so stub them. `mock`-prefixed names are allowed in the hoisted factory.
const mockLaunchImageLibrary = jest.fn();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunchImageLibrary(...args),
}));

const mockPersistPhoto = jest.fn();
jest.mock('@/lib/avatar-storage', () => ({
  persistContactPhoto: (...args: unknown[]) => mockPersistPhoto(...args),
}));

const mockLinked = { contactId: '', notFound: false };
jest.mock('@/hooks/use-linked-contact', () => ({
  useLinkedContact: () => mockLinked,
  clearUserContactId: jest.fn(),
  refreshLinkedContactName: jest.fn().mockResolvedValue(undefined),
}));

const mockShowSuccessToast = jest.fn();
const mockShowInfoPill = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (...args: unknown[]) => mockShowSuccessToast(...args),
  showInfoPill: (...args: unknown[]) => mockShowInfoPill(...args),
}));

const mockMint = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/info-request-sync', () => ({ mintInfoRequest: (...args: unknown[]) => mockMint(...args) }));

jest.mock('@/lib/analytics', () => ({ getOrCreateAnonId: jest.fn().mockResolvedValue('anon-1') }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Profile />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

beforeEach(() => {
  mockRelationships = [];
  mockLinkRelationship.mockReset();
  mockAddRelationship.mockReset();
  mockDeleteRelationship.mockReset();
  mockName.value = 'Alex Rivera';
  mockProfile.phone = '';
  mockProfile.email = '';
  mockProfile.mailingAddress = '';
  mockProfile.birthday = '';
  mockProfile.image = '';
  mockLinked.contactId = '';
  mockLinked.notFound = false;
  mockLinkMyContactCard.mockReset();
  mockLinkProfileFromPerson.mockReset();
  mockUnlinkMyContactCard.mockReset();
  mockShowSuccessToast.mockReset();
  mockShowInfoPill.mockReset();
  mockSetImage.mockReset();
  mockLaunchImageLibrary
    .mockReset()
    .mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///picked.jpg' }] });
  mockPersistPhoto.mockReset().mockResolvedValue('contact-avatars/user.jpg');
  mockPeoplePicker.mockClear();
  mockPeopleList.length = 0;
  mockSelfPersonId.value = '';
  mockMint.mockClear();
  mockSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
  mockDismissTo.mockReset();
  // Default: no stored test contact yet → the flow creates a fresh one.
  mockGetSetting.mockReset().mockResolvedValue(undefined);
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockGetPerson.mockReset().mockResolvedValue(undefined);
  mockCreateManualPerson.mockReset().mockResolvedValue('test-person-1');
  mockSetCircle.mockReset().mockResolvedValue(undefined);
  mockCreateInfoRequest.mockReset().mockResolvedValue(undefined);
});

describe('resolveProfileAvatarUri', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should fall back to the self person photo when the profile image is a native ref unloadable on web (reported bug)', () => {
    Platform.OS = 'web';
    // A contact linked on native persists a contact-avatars/… file ref, which
    // `resolveStoredPhotoUri` drops on web; the self person carries the inline
    // data: thumbnail the "You" circle renders, which resolves on web.
    const chosen = resolveProfileAvatarUri('contact-avatars/user.jpg', 'data:image/png;base64,SELF');

    expect(chosen).toBe('data:image/png;base64,SELF');
  });

  it('should prefer the user\'s own profile image when it is loadable', () => {
    Platform.OS = 'web';
    const chosen = resolveProfileAvatarUri('data:image/png;base64,OWN', 'data:image/png;base64,SELF');

    expect(chosen).toBe('data:image/png;base64,OWN');
  });

  it('should return undefined (→ initials) when no photo is stored anywhere', () => {
    Platform.OS = 'web';
    const chosen = resolveProfileAvatarUri('', undefined);

    expect(chosen).toBeUndefined();
  });
});

describe('Profile avatar photo', () => {
  const originalOS = Platform.OS;
  const imageSources = (tree: TestRenderer.ReactTestRenderer, uri: string) =>
    tree.root.findAll((n) => (n.props as { source?: { uri?: string } }).source?.uri === uri);

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should render the self person photo even when the linked contact is no longer resolvable', () => {
    Platform.OS = 'web';
    // The exact reported state: a card linked on native (contact now "not found"
    // on web) with a contact-avatars/… profile image that cannot resolve on web.
    mockLinked.contactId = 'OS-42';
    mockLinked.notFound = true;
    mockProfile.image = 'contact-avatars/user.jpg';
    const selfPhoto = 'data:image/png;base64,SELF';
    mockSelfPersonId.value = 'self-1';
    mockPeopleList.push(makePerson({ id: 'self-1', name: 'Ryan Holmes', photoUri: selfPhoto }));
    const tree = render();

    const photo = imageSources(tree, selfPhoto);

    expect(photo.length).toBeGreaterThan(0);
  });

  it('should draw the initials monogram when no photo is stored anywhere', () => {
    Platform.OS = 'web';
    mockProfile.image = '';
    mockSelfPersonId.value = '';
    const tree = render();

    const anyImage = tree.root.findAll((n) =>
      Boolean((n.props as { source?: { uri?: string } }).source?.uri),
    );

    expect(anyImage).toHaveLength(0);
  });
});

describe('Profile Address scrollbar theming', () => {
  it('should scope the multiline Address field with the themed-scrollbar id', () => {
    const tree = render();

    const address = tree.root.find((n) => n.props.accessibilityLabel === 'Mailing address');

    // The id wires the field to the CSS in `addressScrollbarCss`, which targets it.
    expect(address.props.id).toBe(ADDRESS_SCROLL_ID);
  });

  it('should build themed-scrollbar CSS scoped to the Address id, following the palette', () => {
    const darkCss = addressScrollbarCss(DarkColors);
    const lightCss = addressScrollbarCss(LightColors);

    // Scoped by id, both layers present (standard scrollbar-color + WebKit pseudo-elements).
    expect(darkCss).toContain(`#${ADDRESS_SCROLL_ID}::-webkit-scrollbar`);
    expect(darkCss).toContain('scrollbar-width: thin');
    // Token-driven, so the thumb color follows the active light/dark palette
    // (a subtle translucent bar in both modes) instead of the OS light default.
    expect(darkCss).toContain(`scrollbar-color: ${DarkColors.borderStrong} transparent`);
    expect(lightCss).toContain(`scrollbar-color: ${LightColors.borderStrong} transparent`);
    expect(darkCss).not.toBe(lightCss);
  });
});

describe('Profile modal', () => {
  it('should render editable name/phone/email/address/birthday fields', () => {
    const tree = render();

    for (const label of ['Name', 'Phone', 'Email', 'Mailing address', 'Birthday']) {
      const field = tree.root.findAll((n) => n.props.accessibilityLabel === label);
      expect(field.length).toBeGreaterThan(0);
    }
  });

  it('should offer the Link row when nothing is linked', () => {
    const tree = render();

    const link = buttonByLabel(tree, 'Link my contact card');

    expect(link.props.accessibilityRole).toBe('button');
  });

  it('should call the OS-picker link flow (and NOT open the web person picker) on native', async () => {
    mockLinkMyContactCard.mockResolvedValue({ status: 'cancelled' });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Link my contact card').props.onPress();
    });

    expect(mockLinkMyContactCard).toHaveBeenCalledTimes(1);
    // Native renders content directly (no SidePanel/PeoplePicker), so the web
    // person picker is never mounted.
    expect(mockPeoplePicker).not.toHaveBeenCalled();
  });

  it('should open the imported-people picker (not the OS flow) when tapped on desktop web', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    mockPeopleList.push(makePerson({ id: 'p1', name: 'Sam Self' }));
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Link my contact card').props.onPress();
    });

    const pickerProps = lastPickerProps();

    expect(pickerProps.visible).toBe(true);
    expect(mockLinkMyContactCard).not.toHaveBeenCalled();
    expect(mockShowSuccessToast).not.toHaveBeenCalled();

    Platform.OS = originalOS;
  });

  it('should fill the profile from the picked person and confirm on desktop web', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    const chosen = makePerson({ id: 'p2', name: 'Sam Self', phone: '+1 604 555 0100' });
    mockPeopleList.push(chosen);
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Link my contact card').props.onPress();
    });

    const onSelect = lastPickerProps().onSelect as (p: Person) => void;
    act(() => {
      onSelect(chosen);
    });

    const toastMessage = mockShowSuccessToast.mock.calls[0][0];

    expect(mockLinkProfileFromPerson).toHaveBeenCalledWith(chosen);
    expect(toastMessage).toBe('Contact card linked');
    expect(mockLinkMyContactCard).not.toHaveBeenCalled();

    Platform.OS = originalOS;
  });

  it('should fall back to guidance when tapped on desktop web with no imported people', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Link my contact card').props.onPress();
    });

    // Neutral guidance surfaces as an Info pill, never a success toast.
    const pillMessage = mockShowInfoPill.mock.calls[0][0];
    const pickerProps = lastPickerProps();

    expect(pillMessage).toContain('import');
    expect(mockShowSuccessToast).not.toHaveBeenCalled();
    expect(pickerProps.visible).toBe(false);
    expect(mockLinkMyContactCard).not.toHaveBeenCalled();
    expect(mockLinkProfileFromPerson).not.toHaveBeenCalled();

    Platform.OS = originalOS;
  });

  it('should offer Refresh and Unlink actions once a card is linked', () => {
    mockLinked.contactId = 'OS-42';
    const tree = render();

    const refresh = buttonByLabel(tree, 'Refresh from contact');
    const unlink = buttonByLabel(tree, 'Unlink contact card');

    expect(refresh.props.accessibilityRole).toBe('button');
    expect(unlink.props.accessibilityRole).toBe('button');
  });

  it('should clear the link (keeping fields) when Unlink is tapped', () => {
    mockLinked.contactId = 'OS-42';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Unlink contact card').props.onPress();
    });

    expect(mockUnlinkMyContactCard).toHaveBeenCalledTimes(1);
  });

  it('should mint a request and text the assistant message to the user on Test', async () => {
    mockProfile.phone = '+1 604 555 0100';
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    const mintArgs = mockMint.mock.calls[0][0];
    expect(mintArgs.fields).toEqual(['mailing_address', 'birthday', 'email', 'phone']);
    expect(mintArgs.requesterName).toBe('Alex Rivera');
    expect(mintArgs.knownName).toBe('Alex Rivera');
    // The backend copy is flagged as a self-test.
    expect(mintArgs.test).toBe(true);

    const [recipients, body] = mockSendSMS.mock.calls[0];
    expect(recipients).toEqual(['+1 604 555 0100']);
    expect(body).toContain("assistant Dunbar");
    expect(body).toContain('/friend-update/');
    // Personalized with the user's OWN first name — it's a self-test.
    expect(body).toContain('Hi Alex,');
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should email the assistant message to the user when only an email is on file', async () => {
    mockProfile.email = 'me@example.com';
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    const composeArgs = mockComposeEmail.mock.calls[0][0];
    expect(composeArgs.to).toBe('me@example.com');
    expect(composeArgs.body).toContain('/friend-update/');
    expect(mockSendSMS).not.toHaveBeenCalled();
  });

  it('should open a composer with no recipient when the user has no phone or email', async () => {
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    const [recipients] = mockSendSMS.mock.calls[0];
    expect(recipients).toEqual([]);
  });

  it('should disable the Test action until a name is set', () => {
    mockName.value = '';
    const tree = render();

    const test = buttonByLabel(tree, 'Test Dunbar Assistant');

    expect(test.props.disabled).toBe(true);
  });

  it('should create a fresh "Dunbar Test" contact in New Friends with a local info request on Test', async () => {
    mockProfile.phone = '+1 604 555 0100';
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    // A fresh test contact is created in the intake ("new") circle and remembered.
    expect(mockCreateManualPerson).toHaveBeenCalledWith({ name: 'Dunbar Test', circle: 'new' });
    expect(mockSetCircle).toHaveBeenCalledWith('test-person-1', 'new');
    expect(mockSetSetting).toHaveBeenCalledWith('test_contact_id', 'test-person-1');

    // A local info request is tracked against that contact (text, since a phone is on file).
    const reqArgs = mockCreateInfoRequest.mock.calls[0][0];
    expect(reqArgs.personId).toBe('test-person-1');
    expect(reqArgs.medium).toBe('text');
    expect(reqArgs.fields).toEqual(['mailing_address', 'birthday', 'email', 'phone']);
    expect(typeof reqArgs.token).toBe('string');

    // The same token is minted on the backend as a test.
    expect(mockMint.mock.calls[0][0].token).toBe(reqArgs.token);

    // The user is taken to the New Friends circle to see the contact.
    expect(mockDismissTo).toHaveBeenCalledWith({
      pathname: '/(tabs)/circles',
      params: { focus: 'new' },
    });
  });

  it('should reuse the existing "Dunbar Test" contact instead of creating a duplicate', async () => {
    mockProfile.phone = '+1 604 555 0100';
    mockGetSetting.mockResolvedValue('test-person-existing');
    mockGetPerson.mockResolvedValue({ id: 'test-person-existing', hidden: false });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    expect(mockCreateManualPerson).not.toHaveBeenCalled();
    const reqArgs = mockCreateInfoRequest.mock.calls[0][0];
    expect(reqArgs.personId).toBe('test-person-existing');
    expect(mockDismissTo).toHaveBeenCalledWith({
      pathname: '/(tabs)/circles',
      params: { focus: 'new' },
    });
  });

  it('should create a fresh contact when the stored test contact was deleted', async () => {
    mockGetSetting.mockResolvedValue('test-person-stale');
    // A deleted contact is soft-hidden.
    mockGetPerson.mockResolvedValue({ id: 'test-person-stale', hidden: true });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Test Dunbar Assistant').props.onPress();
    });

    expect(mockCreateManualPerson).toHaveBeenCalledWith({ name: 'Dunbar Test', circle: 'new' });
    const reqArgs = mockCreateInfoRequest.mock.calls[0][0];
    expect(reqArgs.personId).toBe('test-person-1');
    // No phone/email on file → the local request falls back to email.
    expect(reqArgs.medium).toBe('email');
  });
});

// The user can set/replace their OWN profile photo directly from the library —
// the SAME picker + avatar-storage localize flow the person-detail screen uses —
// without having to link a contact card. Works on native and desktop web.
describe('Profile photo picker', () => {
  // Both the avatar itself and the text button carry the same label, so grab the
  // first pressable match rather than `buttonByLabel` (which requires exactly one).
  const firstButton = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
    )[0];

  it('should offer "Add photo" when no profile image is set', () => {
    mockProfile.image = '';
    const tree = render();

    const add = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Add photo',
    );

    expect(add.length).toBeGreaterThan(0);
  });

  it('should offer "Change photo" when a profile image is already set', () => {
    mockProfile.image = 'contact-avatars/existing.jpg';
    const tree = render();

    const change = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Change photo',
    );

    expect(change.length).toBeGreaterThan(0);
  });

  it('should pick, localize, and persist the profile photo', async () => {
    mockProfile.image = '';
    const tree = render();
    const addButton = firstButton(tree, 'Add photo');

    await act(async () => {
      await addButton.props.onPress();
    });

    expect(mockLaunchImageLibrary).toHaveBeenCalledTimes(1);
    expect(mockPersistPhoto).toHaveBeenCalledWith('file:///picked.jpg', 'user');
    expect(mockSetImage).toHaveBeenCalledWith('contact-avatars/user.jpg');
  });

  it('should fall back to the picked uri when localization fails', async () => {
    mockProfile.image = '';
    mockPersistPhoto.mockResolvedValue(undefined);
    const tree = render();
    const addButton = firstButton(tree, 'Add photo');

    await act(async () => {
      await addButton.props.onPress();
    });

    expect(mockSetImage).toHaveBeenCalledWith('file:///picked.jpg');
  });

  it('should no-op when the picker is cancelled', async () => {
    mockProfile.image = '';
    mockLaunchImageLibrary.mockResolvedValue({ canceled: true, assets: [] });
    const tree = render();
    const addButton = firstButton(tree, 'Add photo');

    await act(async () => {
      await addButton.props.onPress();
    });

    expect(mockPersistPhoto).not.toHaveBeenCalled();
    expect(mockSetImage).not.toHaveBeenCalled();
  });
});

// The HOUSEHOLD section: the one place the user's own partner/children are editable when no
// `/person/[id]` card backs the "You" card, and where the Assistant's pre-scan prompt sends them to
// revisit their answer. Its rows are what dunbar-desktop reads back as the household.
describe('Profile household', () => {
  const makeRelationship = (over: Partial<RelationshipRow>): RelationshipRow =>
    ({
      id: 'rel_1',
      personId: 'me',
      name: 'Paola',
      normalizedName: 'paola',
      relationship: 'Partner/Spouse',
      relatedPersonId: null,
      birthdayMonth: null,
      birthdayDay: null,
      birthdayYear: null,
      source: 'manual',
      createdAt: 0,
      ...over,
    }) as RelationshipRow;

  it('should offer to add a household member once a self person is designated', () => {
    mockSelfPersonId.value = 'me';

    const tree = render();
    const addButton = buttonByLabel(tree, 'Add household member');

    expect(addButton).toBeTruthy();
  });

  it('should ask the user to link their contact card before offering the household', () => {
    mockSelfPersonId.value = '';

    const tree = render();
    const addButtons = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Add household member',
    );

    expect(addButtons).toEqual([]);
  });

  it('should show only partner/child rows, not every relative on the card', () => {
    mockSelfPersonId.value = 'me';
    mockRelationships = [
      makeRelationship({ id: 'r_spouse', name: 'Paola', relationship: 'Partner/Spouse' }),
      makeRelationship({ id: 'r_kid', name: 'Ellie', relationship: 'Child' }),
      makeRelationship({ id: 'r_uncle', name: 'Rick Holmes', relationship: 'Aunt/Uncle' }),
    ];

    const tree = render();
    // De-duplicated: one Pressable surfaces its label on several nodes of the rendered tree.
    const removeLabels = [...new Set(tree.root
      .findAll((n) => typeof n.props.accessibilityLabel === 'string'
        && n.props.accessibilityLabel.endsWith(' from your household'))
      .map((n) => n.props.accessibilityLabel as string))];

    expect(removeLabels).toEqual([
      'Remove Paola from your household',
      'Remove Ellie from your household',
    ]);
  });

  it('should LINK a picked person so the reciprocal row lands on their card too', () => {
    mockSelfPersonId.value = 'me';
    mockPeopleList.push(makePerson({ id: 'p_paola', name: 'Paola Velasquez Holmes' }));

    const tree = render();
    act(() => {
      buttonByLabel(tree, 'Add household member').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Link Paola Velasquez Holmes').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Partner/Spouse').props.onPress();
    });

    expect(mockLinkRelationship.mock.calls).toEqual([['me', 'p_paola', 'Partner/Spouse']]);
    expect(mockAddRelationship).not.toHaveBeenCalled();
    mockPeopleList.length = 0;
  });

  it('should remove a household member from the user\u2019s own card', () => {
    mockSelfPersonId.value = 'me';
    mockRelationships = [makeRelationship({ id: 'r_spouse', name: 'Paola' })];

    const tree = render();
    act(() => {
      buttonByLabel(tree, 'Remove Paola from your household').props.onPress();
    });

    expect(mockDeleteRelationship.mock.calls).toEqual([['r_spouse']]);
  });
});
