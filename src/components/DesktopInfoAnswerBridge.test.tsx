/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopInfoAnswerBridge } from './DesktopInfoAnswerBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockApply = jest.fn();
const mockApplyToPerson = jest.fn();
const mockList = jest.fn();
const mockGetPerson = jest.fn();
jest.mock('@/data/repository', () => ({
  applyInfoRequestAnswerByToken: (...a: unknown[]) => mockApply(...a),
  applyInfoAnswerToPerson: (...a: unknown[]) => mockApplyToPerson(...a),
  listInfoRequests: (...a: unknown[]) => mockList(...a),
  getPerson: (...a: unknown[]) => mockGetPerson(...a),
}));

type ApplyBridge = (input: unknown) => Promise<unknown>;
type ListBridge = () => Promise<unknown>;

const applyBridge = (): ApplyBridge =>
  (window as unknown as { __dunbarApplyInfoAnswer: ApplyBridge }).__dunbarApplyInfoAnswer;
const applyToPersonBridge = (): ApplyBridge =>
  (window as unknown as { __dunbarApplyInfoAnswerToPerson: ApplyBridge }).__dunbarApplyInfoAnswerToPerson;
const listBridge = (): ListBridge =>
  (window as unknown as { __dunbarListPendingInfoRequests: ListBridge }).__dunbarListPendingInfoRequests;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopInfoAnswerBridge />);
  });
  return tree;
}

describe('DesktopInfoAnswerBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockApply.mockReset();
    mockApplyToPerson.mockReset();
    mockList.mockReset();
    mockGetPerson.mockReset();
    delete (window as unknown as { __dunbarApplyInfoAnswer?: unknown }).__dunbarApplyInfoAnswer;
    delete (window as unknown as { __dunbarApplyInfoAnswerToPerson?: unknown }).__dunbarApplyInfoAnswerToPerson;
    delete (window as unknown as { __dunbarListPendingInfoRequests?: unknown }).__dunbarListPendingInfoRequests;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridges on native', () => {
    Platform.OS = 'ios';

    render();

    expect(applyBridge()).toBeUndefined();
    expect(applyToPersonBridge()).toBeUndefined();
    expect(listBridge()).toBeUndefined();
  });

  it('should apply an answer by token and resolve { ok, applied } on web', async () => {
    Platform.OS = 'web';
    mockApply.mockResolvedValue(true);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await applyBridge()({ token: 'tok1', answers: { email: 'x@y.com' } });
    });

    expect(mockApply).toHaveBeenCalledWith('tok1', { email: 'x@y.com' });
    expect(resolved).toEqual({ ok: true, applied: true });
  });

  it('should resolve a structured error (never reject) when apply throws', async () => {
    Platform.OS = 'web';
    mockApply.mockRejectedValue(new Error('boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await applyBridge()({ token: 'tok1', answers: {} });
    });

    expect(resolved).toEqual({ ok: false, error: 'boom' });
  });

  it('should apply an answer by personId and resolve { ok, applied } on web', async () => {
    Platform.OS = 'web';
    mockApplyToPerson.mockResolvedValue(true);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await applyToPersonBridge()({ personId: 'p1', answers: { email: 'x@y.com' } });
    });

    expect(mockApplyToPerson).toHaveBeenCalledWith('p1', { email: 'x@y.com' });
    expect(resolved).toEqual({ ok: true, applied: true });
  });

  it('should resolve a structured error (never reject) when apply-to-person throws', async () => {
    Platform.OS = 'web';
    mockApplyToPerson.mockRejectedValue(new Error('boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await applyToPersonBridge()({ personId: 'p1', answers: {} });
    });

    expect(resolved).toEqual({ ok: false, error: 'boom' });
  });

  it('should list only confirmed-sent pending requests, enriched with the person handles', async () => {
    Platform.OS = 'web';
    mockList.mockResolvedValue([
      { id: 'ir1', personId: 'p1', token: 't1', fields: ['email'], sentAt: 1, expiresAt: 2, sent: true },
      { id: 'ir2', personId: 'p2', token: 't2', fields: ['phone'], sentAt: 3, expiresAt: 4, sent: false },
    ]);
    mockGetPerson.mockImplementation(async (id: string) =>
      id === 'p1' ? { phone: '+1 415 555 0100', email: 'jane@doe.com' } : undefined,
    );
    render();

    let resolved: { ok: boolean; requests: Array<{ token: string; handles: string[] }> } | undefined;
    await act(async () => {
      resolved = (await listBridge()()) as typeof resolved;
    });

    expect(resolved?.ok).toBe(true);
    expect(resolved?.requests).toHaveLength(1); // sent:false dropped
    expect(resolved?.requests[0].token).toBe('t1');
    expect(resolved?.requests[0].handles).toEqual(['+1 415 555 0100', 'jane@doe.com']);
  });

  it('should unregister the bridges on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    expect(applyBridge()).toBeUndefined();
    expect(applyToPersonBridge()).toBeUndefined();
    expect(listBridge()).toBeUndefined();
  });
});
