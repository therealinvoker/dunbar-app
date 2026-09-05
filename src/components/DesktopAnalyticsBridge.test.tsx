/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopAnalyticsBridge } from './DesktopAnalyticsBridge';

const mockCapture = jest.fn();
jest.mock('@/lib/analytics', () => ({
  captureEvent: (...a: unknown[]) => mockCapture(...a),
}));

type CaptureBridge = (event: string, properties?: Record<string, unknown>) => void;

const captureBridge = (): CaptureBridge =>
  (window as unknown as { __dunbarCaptureEvent: CaptureBridge }).__dunbarCaptureEvent;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopAnalyticsBridge />);
  });
  return tree;
}

describe('DesktopAnalyticsBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockCapture.mockReset();
    delete (window as unknown as { __dunbarCaptureEvent?: unknown }).__dunbarCaptureEvent;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the hook on native', () => {
    Platform.OS = 'ios';

    render();

    expect(captureBridge()).toBeUndefined();
  });

  it('should forward a shell milestone to captureEvent on web', () => {
    Platform.OS = 'web';
    render();

    act(() => {
      captureBridge()('desktop_paired', { direction: 'converge', changed: true });
    });

    expect(mockCapture).toHaveBeenCalledTimes(1);
    expect(mockCapture).toHaveBeenCalledWith('desktop_paired', {
      direction: 'converge',
      changed: true,
    });
  });

  it('should forward an event with no properties as an empty object', () => {
    Platform.OS = 'web';
    render();

    act(() => {
      captureBridge()('desktop_pair_qr_shown');
    });

    expect(mockCapture).toHaveBeenCalledWith('desktop_pair_qr_shown', {});
  });

  it('should drop a blank/non-string event name without capturing', () => {
    Platform.OS = 'web';
    render();

    act(() => {
      captureBridge()('');
      // A non-string event forwarded by a misbehaving shell must never throw or capture.
      (captureBridge() as unknown as (e: unknown) => void)(42);
    });

    expect(mockCapture).not.toHaveBeenCalled();
  });

  it('should coerce a non-object properties argument to an empty object', () => {
    Platform.OS = 'web';
    render();

    act(() => {
      (captureBridge() as unknown as (e: string, p: unknown) => void)('desktop_paired', 'oops');
    });

    expect(mockCapture).toHaveBeenCalledWith('desktop_paired', {});
  });

  it('should unregister the hook on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    expect(captureBridge()).toBeUndefined();
  });
});
