/// <reference types="jest" />

// The identity helpers persist through `@/data/repository` (getSetting /
// setSetting). Back it with an in-memory settings map so the crypto module can
// be tested in isolation without loading the native SQLite db. The factory is
// hoisted above the import below by babel.
const mockSettingsStore = new Map<string, string>();
jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(async (key: string) => mockSettingsStore.get(key)),
  setSetting: jest.fn(async (key: string, value: string) => {
    mockSettingsStore.set(key, value);
  }),
}));

/* eslint-disable import/first */
import { decodeUTF8, encodeUTF8 } from 'tweetnacl-util';

import {
  SHARED_CIRCLE_IDENTITY_KEY,
  decryptPayload,
  deriveInviteKey,
  encryptPayload,
  fromBase64,
  generateCircleKey,
  getOrCreateParticipantIdentity,
  participantIdFromPublicKey,
  signDetached,
  toBase64,
  unwrapCircleKey,
  verifyDetached,
  wrapCircleKey,
} from './crypto';

beforeEach(() => {
  mockSettingsStore.clear();
  jest.clearAllMocks();
});

describe('generateCircleKey', () => {
  it('should return a 32-byte key that differs across calls', () => {
    const a = generateCircleKey();
    const b = generateCircleKey();

    expect(a).toHaveLength(32);
    expect(toBase64(a)).not.toBe(toBase64(b));
  });
});

describe('envelope encryption roundtrip', () => {
  it('should decrypt a payload sealed under the same circle key', () => {
    const key = generateCircleKey();
    const payload = { name: 'Ada', phone: '+16045551234', note: 'met at the fair' };

    const ciphertext = encryptPayload(payload, key);
    const decrypted = decryptPayload<typeof payload>(ciphertext, key);

    expect(decrypted).toEqual(payload);
  });

  it('should use a fresh nonce so the same payload encrypts differently each time', () => {
    const key = generateCircleKey();

    const a = encryptPayload({ x: 1 }, key);
    const b = encryptPayload({ x: 1 }, key);

    expect(a).not.toBe(b);
  });

  it('should return null when decrypting with the wrong key', () => {
    const key = generateCircleKey();
    const wrong = generateCircleKey();
    const ciphertext = encryptPayload({ secret: 42 }, key);

    const decrypted = decryptPayload(ciphertext, wrong);

    expect(decrypted).toBeNull();
  });

  it('should return null when the ciphertext was tampered with', () => {
    const key = generateCircleKey();
    const ciphertext = encryptPayload({ secret: 42 }, key);
    const bytes = fromBase64(ciphertext);
    bytes[bytes.length - 1] ^= 0xff;
    const tampered = toBase64(bytes);

    const decrypted = decryptPayload(tampered, key);

    expect(decrypted).toBeNull();
  });
});

describe('detached signing', () => {
  it('should verify a signature made by the matching secret key', () => {
    const identity = generateSignKeyPair();
    const message = decodeUTF8('circle-op-canonical-bytes');

    const sig = signDetached(message, identity.secretKey);
    const ok = verifyDetached(message, sig, identity.publicKey);

    expect(ok).toBe(true);
  });

  it('should reject a signature when the message was tampered with', () => {
    const identity = generateSignKeyPair();
    const message = decodeUTF8('original');

    const sig = signDetached(message, identity.secretKey);
    const ok = verifyDetached(decodeUTF8('tampered'), sig, identity.publicKey);

    expect(ok).toBe(false);
  });

  it('should reject a signature verified against a different public key', () => {
    const signer = generateSignKeyPair();
    const other = generateSignKeyPair();
    const message = decodeUTF8('hello');

    const sig = signDetached(message, signer.secretKey);
    const ok = verifyDetached(message, sig, other.publicKey);

    expect(ok).toBe(false);
  });

  it('should return false (not throw) on a malformed signature', () => {
    const identity = generateSignKeyPair();

    const ok = verifyDetached(decodeUTF8('x'), 'not-valid-base64-!!!', identity.publicKey);

    expect(ok).toBe(false);
  });
});

describe('invite-key wrapping', () => {
  it('should unwrap the circle key with the matching invite token', () => {
    const circleKey = generateCircleKey();
    const token = 'invite-token-abc123';

    const wrapped = wrapCircleKey(circleKey, token);
    const unwrapped = unwrapCircleKey(wrapped, token);

    expect(unwrapped).not.toBeNull();
    expect(toBase64(unwrapped as Uint8Array)).toBe(toBase64(circleKey));
  });

  it('should fail to unwrap with the wrong token', () => {
    const circleKey = generateCircleKey();
    const wrapped = wrapCircleKey(circleKey, 'right-token');

    const unwrapped = unwrapCircleKey(wrapped, 'wrong-token');

    expect(unwrapped).toBeNull();
  });

  it('should derive a stable 32-byte key from a token', () => {
    const a = deriveInviteKey('token-1');
    const b = deriveInviteKey('token-1');
    const c = deriveInviteKey('token-2');

    expect(a).toHaveLength(32);
    expect(toBase64(a)).toBe(toBase64(b));
    expect(toBase64(a)).not.toBe(toBase64(c));
  });
});

describe('getOrCreateParticipantIdentity', () => {
  it('should mint and persist a keypair on first use', async () => {
    const identity = await getOrCreateParticipantIdentity();

    expect(identity).not.toBeNull();
    expect(identity?.publicKey).toHaveLength(32);
    expect(identity?.secretKey).toHaveLength(64);
    expect(mockSettingsStore.has(SHARED_CIRCLE_IDENTITY_KEY)).toBe(true);
  });

  it('should derive the participantId from the public key', async () => {
    const identity = await getOrCreateParticipantIdentity();
    const expected = participantIdFromPublicKey(identity?.publicKey as Uint8Array);

    expect(identity?.participantId).toBe(expected);
  });

  it('should return the same identity on subsequent calls', async () => {
    const first = await getOrCreateParticipantIdentity();
    const second = await getOrCreateParticipantIdentity();

    expect(second?.participantId).toBe(first?.participantId);
    expect(toBase64(second?.secretKey as Uint8Array)).toBe(toBase64(first?.secretKey as Uint8Array));
  });

  it('should mint a fresh identity when the stored blob is corrupt', async () => {
    mockSettingsStore.set(SHARED_CIRCLE_IDENTITY_KEY, 'not-json');

    const identity = await getOrCreateParticipantIdentity();

    expect(identity).not.toBeNull();
    expect(identity?.secretKey).toHaveLength(64);
  });

  it('should produce a working signing identity end to end', async () => {
    const identity = await getOrCreateParticipantIdentity();
    const message = 'authenticated-request-body';

    const sig = signDetached(decodeUTF8(message), identity?.secretKey as Uint8Array);
    const ok = verifyDetached(decodeUTF8(message), sig, identity?.publicKey as Uint8Array);

    expect(ok).toBe(true);
  });
});

describe('utf8 payload fidelity', () => {
  it('should preserve unicode through an encrypt/decrypt cycle', () => {
    const key = generateCircleKey();
    const payload = { name: 'Renée 🌸', note: 'café ☕' };

    const decrypted = decryptPayload<typeof payload>(encryptPayload(payload, key), key);

    expect(decrypted).toEqual(payload);
    expect(encodeUTF8(decodeUTF8(payload.name))).toBe(payload.name);
  });
});

// Local helper: a fresh ed25519 keypair without touching persistence.
function generateSignKeyPair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nacl = require('tweetnacl') as typeof import('tweetnacl');
  return nacl.sign.keyPair();
}
