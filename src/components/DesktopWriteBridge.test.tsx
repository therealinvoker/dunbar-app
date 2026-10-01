/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopWriteBridge } from './DesktopWriteBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
jest.mock('@/lib/desktop-write-bridge', () => ({
  createFriend: (...a: unknown[]) => mockCreate(...a),
  updateFriend: (...a: unknown[]) => mockUpdate(...a),
}));

const mockApplyContactPhoto = jest.fn();
const mockGroupPeopleAs = jest.fn();
const mockAddTouchpoint = jest.fn();
// The component only wires the live repository as deps; stub it so importing the component never
// touches the real data layer.
jest.mock('@/data/repository', () => ({
  getPerson: jest.fn(),
  createManualPerson: jest.fn(),
  setContactDetail: jest.fn(),
  setMailingAddress: jest.fn(),
  setBirthday: jest.fn(),
  setNote: jest.fn(),
  applyContactPhotoUpdate: (...a: unknown[]) => mockApplyContactPhoto(...a),
  groupPeopleAs: (...a: unknown[]) => mockGroupPeopleAs(...a),
  addTouchpoint: (...a: unknown[]) => mockAddTouchpoint(...a),
}));

type CreateBridge = (input: unknown) => Promise<unknown>;
type UpdateBridge = (input: unknown) => Promise<unknown>;
type ApplyContactPhotoBridge = (input: unknown) => Promise<unknown>;
type GroupPeopleBridge = (input: unknown) => Promise<unknown>;
type AddTouchpointsBridge = (input: unknown) => Promise<unknown>;

const createBridge = (): CreateBridge =>
  (window as unknown as { __dunbarCreateFriend: CreateBridge }).__dunbarCreateFriend;
const updateBridge = (): UpdateBridge =>
  (window as unknown as { __dunbarUpdateFriend: UpdateBridge }).__dunbarUpdateFriend;
const photoBridge = (): ApplyContactPhotoBridge =>
  (window as unknown as { __dunbarApplyContactPhoto: ApplyContactPhotoBridge }).__dunbarApplyContactPhoto;
const groupBridge = (): GroupPeopleBridge =>
  (window as unknown as { __dunbarGroupPeopleAs: GroupPeopleBridge }).__dunbarGroupPeopleAs;
const touchpointsBridge = (): AddTouchpointsBridge =>
  (window as unknown as { __dunbarAddTouchpoints: AddTouchpointsBridge }).__dunbarAddTouchpoints;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopWriteBridge />);
  });
  return tree;
}

describe('DesktopWriteBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockCreate.mockReset();
    mockUpdate.mockReset();
    mockApplyContactPhoto.mockReset();
    mockGroupPeopleAs.mockReset();
    mockAddTouchpoint.mockReset();
    delete (window as unknown as { __dunbarCreateFriend?: unknown }).__dunbarCreateFriend;
    delete (window as unknown as { __dunbarUpdateFriend?: unknown }).__dunbarUpdateFriend;
    delete (window as unknown as { __dunbarApplyContactPhoto?: unknown }).__dunbarApplyContactPhoto;
    delete (window as unknown as { __dunbarGroupPeopleAs?: unknown }).__dunbarGroupPeopleAs;
    delete (window as unknown as { __dunbarAddTouchpoints?: unknown }).__dunbarAddTouchpoints;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridges on native', () => {
    Platform.OS = 'ios';

    render();

    expect(createBridge()).toBeUndefined();
    expect(updateBridge()).toBeUndefined();
    expect(photoBridge()).toBeUndefined();
    expect(groupBridge()).toBeUndefined();
    expect(touchpointsBridge()).toBeUndefined();
  });

  it('should route create_friend to the lib and resolve with its result on web', async () => {
    Platform.OS = 'web';
    mockCreate.mockResolvedValue({ ok: true, id: 'new_id', name: 'Ada', fields: [] });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await createBridge()({ name: 'Ada' });
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ ok: true, id: 'new_id', name: 'Ada', fields: [] });
  });

  it('should route update_friend to the lib and resolve with its result on web', async () => {
    Platform.OS = 'web';
    mockUpdate.mockResolvedValue({ ok: true, id: 'p1', fields: [] });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await updateBridge()({ id: 'p1', phone: '555' });
    });

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ ok: true, id: 'p1', fields: [] });
  });

  it('should route a contact photo change to the repository and resolve with the applied flag on web', async () => {
    Platform.OS = 'web';
    mockApplyContactPhoto.mockResolvedValue(true);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await photoBridge()({ id: 'p1', photo: 'data:image/jpeg;base64,QUFBQQ==' });
    });

    expect(mockApplyContactPhoto).toHaveBeenCalledWith('p1', 'data:image/jpeg;base64,QUFBQQ==');
    expect(resolved).toEqual({ ok: true, applied: true });
  });

  it('should resolve the contact-photo bridge with a structured error instead of rejecting when it throws', async () => {
    Platform.OS = 'web';
    mockApplyContactPhoto.mockRejectedValue(new Error('photo boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await photoBridge()({ id: 'p1', photo: 'data:image/jpeg;base64,QUFBQQ==' });
    });

    expect(resolved).toEqual({ ok: false, error: 'photo boom' });
  });

  it('should resolve with a structured error instead of rejecting when the lib throws', async () => {
    Platform.OS = 'web';
    mockUpdate.mockRejectedValue(new Error('boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await updateBridge()({ id: 'p1' });
    });

    expect(resolved).toEqual({ ok: false, error: 'boom' });
  });

  it('should route create_circle to groupPeopleAs and map the result on web', async () => {
    Platform.OS = 'web';
    mockGroupPeopleAs.mockResolvedValue({
      group: { id: 'grp_vancouver', name: 'Vancouver' },
      added: ['p1', 'p3'],
    });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await groupBridge()({ name: 'Vancouver', personIds: ['p1', 'p2', 'p3'] });
    });

    expect(mockGroupPeopleAs).toHaveBeenCalledWith('Vancouver', ['p1', 'p2', 'p3']);
    expect(resolved).toEqual({ ok: true, groupId: 'grp_vancouver', name: 'Vancouver', added: 2, memberCount: 3 });
  });

  it('should resolve create_circle with an error when groupPeopleAs returns null (blank name / no people)', async () => {
    Platform.OS = 'web';
    mockGroupPeopleAs.mockResolvedValue(null);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await groupBridge()({ name: '', personIds: [] });
    });

    expect(resolved).toEqual({ ok: false, error: expect.stringMatching(/name and at least one person/) });
  });

  it('should log a touchpoint per id for __dunbarAddTouchpoints on web', async () => {
    Platform.OS = 'web';
    mockAddTouchpoint.mockResolvedValue(undefined);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await touchpointsBridge()({ ids: ['p1', 'p2', 'p3'], channel: 'text' });
    });

    expect(mockAddTouchpoint).toHaveBeenCalledTimes(3);
    expect(mockAddTouchpoint).toHaveBeenNthCalledWith(1, 'p1', 'text');
    expect(resolved).toEqual({ ok: true, logged: 3 });
  });

  it('should default the touchpoint channel to text when omitted', async () => {
    Platform.OS = 'web';
    mockAddTouchpoint.mockResolvedValue(undefined);
    render();

    await act(async () => {
      await touchpointsBridge()({ ids: ['p1'] });
    });

    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should unregister the bridges on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    expect(createBridge()).toBeUndefined();
    expect(updateBridge()).toBeUndefined();
    expect(photoBridge()).toBeUndefined();
    expect(groupBridge()).toBeUndefined();
    expect(touchpointsBridge()).toBeUndefined();
  });
});
