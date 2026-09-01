/// <reference types="jest" />
import {
  isWhatsappAutoSendAvailable,
  normalizeWhatsappResult,
  sendWhatsappAuto,
  type WhatsappAutoSendResult,
} from './whatsapp-send';

// The bridge lives on `window` (installed by the desktop preload). Each test installs/removes a fake so
// no real IPC / osascript / WhatsApp is ever touched — mirroring how desktop-text's bridge is faked.
type Bridge = (params: { phone: string; body: string }) => Promise<unknown>;
const win = globalThis as unknown as { __dunbarWhatsappSend?: Bridge };

afterEach(() => {
  delete win.__dunbarWhatsappSend;
});

describe('whatsapp-send bridge detection', () => {
  it('should report the bridge as unavailable when window has no send hook', () => {
    expect(isWhatsappAutoSendAvailable()).toBe(false);
  });

  it('should report the bridge as available once the desktop hook is installed', () => {
    win.__dunbarWhatsappSend = async () => ({ ok: true, status: 'sent' });

    expect(isWhatsappAutoSendAvailable()).toBe(true);
  });
});

describe('normalizeWhatsappResult', () => {
  it('should pass a real send through as sent', () => {
    expect(normalizeWhatsappResult({ ok: true, status: 'sent' })).toEqual({ ok: true, status: 'sent' });
  });

  it('should preserve the prefilled-only shape with its accessibility flag', () => {
    const out = normalizeWhatsappResult({
      ok: true,
      status: 'prefilled-only',
      reason: 'no-accessibility',
      needsAccessibilityPermission: true,
    });

    expect(out).toEqual({
      ok: true,
      status: 'prefilled-only',
      reason: 'no-accessibility',
      needsAccessibilityPermission: true,
    });
  });

  it('should map a failed result, defaulting a missing code to failed', () => {
    expect(normalizeWhatsappResult({ ok: false, status: 'failed', code: 'open-failed' })).toEqual({
      ok: false,
      status: 'failed',
      code: 'open-failed',
      error: undefined,
    });
    expect(normalizeWhatsappResult({ ok: false, status: 'failed' })).toEqual({
      ok: false,
      status: 'failed',
      code: 'failed',
      error: undefined,
    });
  });

  it('should treat a malformed / partial payload as failed (never a false "sent")', () => {
    const out: WhatsappAutoSendResult = normalizeWhatsappResult(undefined);

    expect(out.ok).toBe(false);
    expect(out.status).toBe('failed');
  });
});

describe('sendWhatsappAuto', () => {
  it('should resolve unsupported (no throw) when the bridge is absent', async () => {
    const res = await sendWhatsappAuto('+15551234567', 'hi');

    expect(res).toEqual({ ok: false, status: 'unsupported' });
  });

  it('should forward the phone/body to the bridge and return its sent result', async () => {
    const calls: { phone: string; body: string }[] = [];
    win.__dunbarWhatsappSend = async (params) => {
      calls.push(params);
      return { ok: true, status: 'sent' };
    };

    const res = await sendWhatsappAuto('+15551234567', 'See you at 5');

    expect(calls).toEqual([{ phone: '+15551234567', body: 'See you at 5' }]);
    expect(res).toEqual({ ok: true, status: 'sent' });
  });

  it('should surface a prefilled-only fallback from the bridge', async () => {
    win.__dunbarWhatsappSend = async () => ({
      ok: true,
      status: 'prefilled-only',
      reason: 'no-accessibility',
      needsAccessibilityPermission: true,
    });

    const res = await sendWhatsappAuto('+15551234567', 'hi');

    expect(res).toEqual({
      ok: true,
      status: 'prefilled-only',
      reason: 'no-accessibility',
      needsAccessibilityPermission: true,
    });
  });

  it('should resolve failed (never throw) when the bridge itself throws', async () => {
    win.__dunbarWhatsappSend = async () => {
      throw new Error('ipc boom');
    };

    const res = await sendWhatsappAuto('+15551234567', 'hi');

    expect(res.ok).toBe(false);
    expect(res.status).toBe('failed');
  });
});
