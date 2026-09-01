/// <reference types="jest" />
import type { DesktopMessageResult } from '@/lib/desktop-text';
import type { WhatsappAutoSendResult } from '@/lib/whatsapp-send';

import {
  type QuickReplyDeps,
  resolveQuickReplySendPath,
  runQuickReplySend,
} from './quick-reply';

// A deps factory with jest.fn()s + sensible happy-path defaults; each test overrides what it exercises.
function makeDeps(over: Partial<QuickReplyDeps> = {}): jest.Mocked<QuickReplyDeps> {
  return {
    sendWhatsappAuto: jest.fn(async (): Promise<WhatsappAutoSendResult> => ({ ok: true, status: 'sent' })),
    openWhatsAppPrefill: jest.fn(async () => true),
    sendMessage: jest.fn(async (): Promise<DesktopMessageResult> => ({ ok: true })),
    openComposer: jest.fn(async () => true),
    ...over,
  } as jest.Mocked<QuickReplyDeps>;
}

describe('resolveQuickReplySendPath', () => {
  it('should route a WhatsApp-preferred, bridge-present friend to the auto-send path', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: 'whatsapp',
      messagesViable: true,
      whatsappViable: true,
      whatsappAutoSendAvailable: true,
    });

    expect(path).toBe('whatsapp-auto');
  });

  it('should route WhatsApp to the plain prefill path when the auto-send bridge is absent', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: 'whatsapp',
      messagesViable: true,
      whatsappViable: true,
      whatsappAutoSendAvailable: false,
    });

    expect(path).toBe('whatsapp-prefill');
  });

  it('should route a Messages-preferred friend to the messages path', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: 'messages',
      messagesViable: true,
      whatsappViable: true,
      whatsappAutoSendAvailable: true,
    });

    expect(path).toBe('messages');
  });

  it('should default an unresolved (ask/unset) channel to Messages when viable', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: null,
      messagesViable: true,
      whatsappViable: true,
      whatsappAutoSendAvailable: true,
    });

    expect(path).toBe('messages');
  });

  it('should fall to WhatsApp when Messages is not viable, even if WhatsApp is preferred/unresolved', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: null,
      messagesViable: false,
      whatsappViable: true,
      whatsappAutoSendAvailable: false,
    });

    expect(path).toBe('whatsapp-prefill');
  });

  it('should fall to Messages when WhatsApp has no digits, even if WhatsApp is preferred', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: 'whatsapp',
      messagesViable: true,
      whatsappViable: false,
      whatsappAutoSendAvailable: true,
    });

    expect(path).toBe('messages');
  });

  it('should return none when nothing is addressable', () => {
    const path = resolveQuickReplySendPath({
      resolvedChannel: null,
      messagesViable: false,
      whatsappViable: false,
      whatsappAutoSendAvailable: true,
    });

    expect(path).toBe('none');
  });
});

describe('runQuickReplySend — WhatsApp auto-send', () => {
  const base = { handle: '+15551234567', phone: '+15551234567', body: 'Hi there' };

  it('should report sent and NOT open the prefill when the bridge sends', async () => {
    const deps = makeDeps({
      sendWhatsappAuto: jest.fn(async (): Promise<WhatsappAutoSendResult> => ({ ok: true, status: 'sent' })),
    });

    const outcome = await runQuickReplySend({ path: 'whatsapp-auto', ...base }, deps);

    expect(outcome).toEqual({ status: 'sent' });
    expect(deps.sendWhatsappAuto).toHaveBeenCalledWith('+15551234567', 'Hi there');
    expect(deps.openWhatsAppPrefill).not.toHaveBeenCalled();
  });

  it('should treat a bridge prefilled-only result as launched WITHOUT re-opening WhatsApp', async () => {
    const deps = makeDeps({
      sendWhatsappAuto: jest.fn(async (): Promise<WhatsappAutoSendResult> => ({
        ok: true,
        status: 'prefilled-only',
        reason: 'no-accessibility',
        needsAccessibilityPermission: true,
      })),
    });

    const outcome = await runQuickReplySend({ path: 'whatsapp-auto', ...base }, deps);

    expect(outcome).toEqual({ status: 'whatsapp-prefilled', needsAccessibilityPermission: true });
    expect(deps.openWhatsAppPrefill).not.toHaveBeenCalled();
  });

  it('should degrade to the plain prefill deep link when the bridge fails', async () => {
    const deps = makeDeps({
      sendWhatsappAuto: jest.fn(
        async (): Promise<WhatsappAutoSendResult> => ({ ok: false, status: 'failed', code: 'open-failed' }),
      ),
      openWhatsAppPrefill: jest.fn(async () => true),
    });

    const outcome = await runQuickReplySend({ path: 'whatsapp-auto', ...base }, deps);

    expect(outcome).toEqual({ status: 'whatsapp-prefilled' });
    expect(deps.openWhatsAppPrefill).toHaveBeenCalledWith('+15551234567', 'Hi there');
  });

  it('should degrade to the plain prefill deep link when the bridge is unsupported', async () => {
    const deps = makeDeps({
      sendWhatsappAuto: jest.fn(
        async (): Promise<WhatsappAutoSendResult> => ({ ok: false, status: 'unsupported' }),
      ),
      openWhatsAppPrefill: jest.fn(async () => true),
    });

    const outcome = await runQuickReplySend({ path: 'whatsapp-auto', ...base }, deps);

    expect(outcome).toEqual({ status: 'whatsapp-prefilled' });
    expect(deps.openWhatsAppPrefill).toHaveBeenCalled();
  });

  it('should surface an error when the auto-send fails AND the prefill fallback cannot open', async () => {
    const deps = makeDeps({
      sendWhatsappAuto: jest.fn(
        async (): Promise<WhatsappAutoSendResult> => ({ ok: false, status: 'failed', code: 'timeout' }),
      ),
      openWhatsAppPrefill: jest.fn(async () => false),
    });

    const outcome = await runQuickReplySend({ path: 'whatsapp-auto', ...base }, deps);

    expect(outcome.status).toBe('error');
  });
});

describe('runQuickReplySend — WhatsApp prefill (no bridge)', () => {
  it('should open the prefill deep link and report launched', async () => {
    const deps = makeDeps({ openWhatsAppPrefill: jest.fn(async () => true) });

    const outcome = await runQuickReplySend(
      { path: 'whatsapp-prefill', handle: '+15551234567', phone: '+15551234567', body: 'hi' },
      deps,
    );

    expect(outcome).toEqual({ status: 'whatsapp-prefilled' });
    expect(deps.sendWhatsappAuto).not.toHaveBeenCalled();
  });
});

describe('runQuickReplySend — Messages', () => {
  const base = { handle: '+15551234567', phone: '+15551234567', body: 'See you at 5' };

  it('should report sent on a true background send, never opening the composer', async () => {
    const deps = makeDeps({ sendMessage: jest.fn(async () => ({ ok: true })) });

    const outcome = await runQuickReplySend({ path: 'messages', ...base }, deps);

    expect(outcome).toEqual({ status: 'sent' });
    expect(deps.openComposer).not.toHaveBeenCalled();
  });

  it('should fall back to copy-and-open on a permission denial, flagging the automation grant', async () => {
    const deps = makeDeps({
      sendMessage: jest.fn(async () => ({ ok: false, code: 'denied', needsAutomationPermission: true })),
      openComposer: jest.fn(async () => true),
    });

    const outcome = await runQuickReplySend({ path: 'messages', ...base }, deps);

    expect(outcome).toEqual({ status: 'messages-prefilled', needsAutomationPermission: true });
    expect(deps.openComposer).toHaveBeenCalledWith('+15551234567', 'See you at 5');
  });

  it('should fall back to copy-and-open without a hint when the bridge is unsupported', async () => {
    const deps = makeDeps({
      sendMessage: jest.fn(async () => ({ ok: false, code: 'unsupported' })),
      openComposer: jest.fn(async () => true),
    });

    const outcome = await runQuickReplySend({ path: 'messages', ...base }, deps);

    expect(outcome).toEqual({ status: 'messages-prefilled', needsAutomationPermission: false });
  });

  it('should surface an error when neither the send nor the composer open succeeds', async () => {
    const deps = makeDeps({
      sendMessage: jest.fn(async () => ({ ok: false, code: 'failed' })),
      openComposer: jest.fn(async () => false),
    });

    const outcome = await runQuickReplySend({ path: 'messages', ...base }, deps);

    expect(outcome.status).toBe('error');
  });
});

describe('runQuickReplySend — none', () => {
  it('should return an error outcome and touch no send primitive', async () => {
    const deps = makeDeps();

    const outcome = await runQuickReplySend(
      { path: 'none', handle: '', phone: '', body: 'hi' },
      deps,
    );

    expect(outcome.status).toBe('error');
    expect(deps.sendWhatsappAuto).not.toHaveBeenCalled();
    expect(deps.sendMessage).not.toHaveBeenCalled();
  });
});
