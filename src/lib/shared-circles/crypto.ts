/**
 * Cross-platform crypto for the SHARED (pooled) circles feature — the greenfield
 * E2E-encryption foundation described in the "Shared pooled circles" plan. It
 * runs unchanged on React Native, web, and plain JS (the desktop host) because
 * it depends only on `tweetnacl` (+ `tweetnacl-util` for base64) and a single
 * injected CSPRNG (see {@link ensurePrng}).
 *
 * Primitives provided here:
 *  - a persisted device IDENTITY keypair (ed25519) → `participantId` + keys,
 *  - a per-circle symmetric CONTENT key (xsalsa20-poly1305 / `nacl.secretbox`),
 *  - ENVELOPE encryption of an arbitrary JSON payload under the content key,
 *  - DETACHED signing + verification (ed25519),
 *  - INVITE-KEY wrapping: derive a key from an invite token and secretbox-wrap
 *    the circle key so the relay can hand it to an invitee holding that token.
 *
 * This is a SEPARATE data path from device sync — it never touches
 * `db-merge.ts` / `sync-devices.ts`, and the identity key is deliberately NOT
 * the analytics `anon_id`.
 */

import * as Crypto from 'expo-crypto';
import nacl from 'tweetnacl';
import { decodeBase64, decodeUTF8, encodeBase64, encodeUTF8 } from 'tweetnacl-util';

import { getSetting, setSetting } from '@/data/repository';

/**
 * Settings key holding the device's shared-circle identity keypair (base64 JSON
 * `{ publicKey, secretKey }`). Intentionally distinct from the analytics
 * `anon_id` so a participant identity can never be correlated with analytics.
 */
export const SHARED_CIRCLE_IDENTITY_KEY = 'shared_circle_identity';

/** Bytes prepended as the random nonce on every secretbox ciphertext. */
const NONCE_LENGTH = nacl.secretbox.nonceLength; // 24
/** Symmetric content-key length (xsalsa20-poly1305). */
export const CIRCLE_KEY_LENGTH = nacl.secretbox.keyLength; // 32

// --- CSPRNG wiring ---------------------------------------------------------

let prngInstalled = false;

/**
 * Fill `out[0..n)` with cryptographically-strong random bytes from the best
 * available source. Platform WebCrypto (`globalThis.crypto.getRandomValues`) is
 * tried FIRST — it's the real CSPRNG in browsers and Node (web + desktop + the
 * Jest test env) — then `expo-crypto`, which is what backs randomness on React
 * Native, where there is no global `crypto`. THROWS rather than falling back to
 * `Math.random`: a weak key here would silently break the whole feature's
 * security.
 */
function fillRandom(out: Uint8Array, n: number): void {
  // A fresh, ArrayBuffer-backed buffer avoids the `ArrayBufferLike` typing of a
  // `subarray` view and works uniformly across every CSPRNG below.
  const buf = new Uint8Array(n);
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    webCrypto.getRandomValues(buf);
    out.set(buf, 0);
    return;
  }
  try {
    if (typeof Crypto.getRandomValues === 'function') {
      Crypto.getRandomValues(buf);
      out.set(buf, 0);
      return;
    }
  } catch {
    // fall through to the next source
  }
  try {
    if (typeof Crypto.getRandomBytes === 'function') {
      out.set(Crypto.getRandomBytes(n), 0);
      return;
    }
  } catch {
    // fall through to the last resort below
  }
  throw new Error('shared-circles crypto: no CSPRNG available on this platform');
}

/**
 * Install our CSPRNG into tweetnacl exactly once. React Native has no global
 * `crypto.getRandomValues`, and tweetnacl throws "no PRNG" without one, so we
 * back it with `expo-crypto`. Called at module load and defensively before any
 * randomness-consuming primitive.
 */
export function ensurePrng(): void {
  if (prngInstalled) return;
  nacl.setPRNG((x, n) => fillRandom(x, n));
  prngInstalled = true;
}

ensurePrng();

// --- Encoding helpers ------------------------------------------------------

/** Standard base64 of raw bytes (used for keys/ciphertext on the wire). */
export function toBase64(bytes: Uint8Array): string {
  return encodeBase64(bytes);
}

/** Inverse of {@link toBase64}. */
export function fromBase64(b64: string): Uint8Array {
  return decodeBase64(b64);
}

/** URL-safe base64 (no padding) — used for `participantId` in links/ids. */
export function toBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// --- Device identity -------------------------------------------------------

/** A device's shared-circle identity: a stable id plus its ed25519 keypair. */
export type ParticipantIdentity = {
  /** URL-safe base64 of the ed25519 public key — stable id used by the relay. */
  participantId: string;
  /** ed25519 public key (32 bytes). */
  publicKey: Uint8Array;
  /** ed25519 secret key (64 bytes) — never leaves the device. */
  secretKey: Uint8Array;
};

/** Derive the stable `participantId` from an ed25519 public key. */
export function participantIdFromPublicKey(publicKey: Uint8Array): string {
  return toBase64Url(publicKey);
}

type StoredIdentity = { publicKey: string; secretKey: string };

/**
 * Load the persisted identity, or generate + persist a fresh ed25519 keypair on
 * first use. The keypair is stored base64-encoded in settings under
 * {@link SHARED_CIRCLE_IDENTITY_KEY}. Idempotent: later calls return the same
 * identity. Returns `null` when there is no database (web export / no host DB),
 * so callers can treat the feature as unavailable.
 */
export async function getOrCreateParticipantIdentity(): Promise<ParticipantIdentity | null> {
  ensurePrng();
  const raw = await getSetting(SHARED_CIRCLE_IDENTITY_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredIdentity;
      const publicKey = fromBase64(parsed.publicKey);
      const secretKey = fromBase64(parsed.secretKey);
      if (publicKey.length === nacl.sign.publicKeyLength && secretKey.length === nacl.sign.secretKeyLength) {
        return { participantId: participantIdFromPublicKey(publicKey), publicKey, secretKey };
      }
    } catch {
      // Corrupted blob — fall through and mint a fresh identity below.
    }
  }
  const keypair = nacl.sign.keyPair();
  const stored: StoredIdentity = {
    publicKey: toBase64(keypair.publicKey),
    secretKey: toBase64(keypair.secretKey),
  };
  await setSetting(SHARED_CIRCLE_IDENTITY_KEY, JSON.stringify(stored));
  return {
    participantId: participantIdFromPublicKey(keypair.publicKey),
    publicKey: keypair.publicKey,
    secretKey: keypair.secretKey,
  };
}

// --- Circle content key ----------------------------------------------------

/** Generate a fresh 32-byte symmetric content key for a circle. */
export function generateCircleKey(): Uint8Array {
  ensurePrng();
  return nacl.randomBytes(CIRCLE_KEY_LENGTH);
}

// --- Envelope encryption ---------------------------------------------------

/**
 * Encrypt raw bytes under a symmetric key, returning base64 of `nonce || box`.
 * A fresh random nonce is generated per call and prepended so decryption is
 * self-contained.
 */
export function secretboxSeal(plaintext: Uint8Array, key: Uint8Array): string {
  ensurePrng();
  const nonce = nacl.randomBytes(NONCE_LENGTH);
  const box = nacl.secretbox(plaintext, nonce, key);
  const out = new Uint8Array(nonce.length + box.length);
  out.set(nonce, 0);
  out.set(box, nonce.length);
  return toBase64(out);
}

/**
 * Inverse of {@link secretboxSeal}. Returns `null` on any failure (wrong key,
 * tampered ciphertext, malformed input) rather than throwing, so callers on the
 * best-effort sync path can simply skip an undecryptable op.
 */
export function secretboxOpen(sealed: string, key: Uint8Array): Uint8Array | null {
  let combined: Uint8Array;
  try {
    combined = fromBase64(sealed);
  } catch {
    return null;
  }
  if (combined.length < NONCE_LENGTH) return null;
  const nonce = combined.subarray(0, NONCE_LENGTH);
  const box = combined.subarray(NONCE_LENGTH);
  return nacl.secretbox.open(box, nonce, key);
}

/**
 * ENVELOPE-encrypt a JSON-serializable payload under a circle key. The payload
 * is UTF-8 JSON, sealed with {@link secretboxSeal}. Returns base64 ciphertext.
 */
export function encryptPayload(payload: unknown, circleKey: Uint8Array): string {
  const json = JSON.stringify(payload);
  return secretboxSeal(decodeUTF8(json), circleKey);
}

/**
 * Inverse of {@link encryptPayload}. Returns the parsed payload, or `null` when
 * the ciphertext can't be decrypted/parsed (best-effort — never throws).
 */
export function decryptPayload<T = unknown>(ciphertext: string, circleKey: Uint8Array): T | null {
  const opened = secretboxOpen(ciphertext, circleKey);
  if (!opened) return null;
  try {
    return JSON.parse(encodeUTF8(opened)) as T;
  } catch {
    return null;
  }
}

// --- Detached signatures ---------------------------------------------------

/** Detached ed25519 signature over `message`, returned base64. */
export function signDetached(message: Uint8Array, secretKey: Uint8Array): string {
  return toBase64(nacl.sign.detached(message, secretKey));
}

/**
 * Verify a detached base64 signature against `message` + a base64/`Uint8Array`
 * public key. Returns `false` (never throws) on a malformed signature/key so an
 * untrusted op is simply rejected.
 */
export function verifyDetached(
  message: Uint8Array,
  signatureB64: string,
  publicKey: Uint8Array | string,
): boolean {
  try {
    const sig = fromBase64(signatureB64);
    const pub = typeof publicKey === 'string' ? fromBase64(publicKey) : publicKey;
    return nacl.sign.detached.verify(message, sig, pub);
  } catch {
    return false;
  }
}

/** Convenience: sign a UTF-8 string message. */
export function signMessage(message: string, secretKey: Uint8Array): string {
  return signDetached(decodeUTF8(message), secretKey);
}

/** Convenience: verify a signature over a UTF-8 string message. */
export function verifyMessage(
  message: string,
  signatureB64: string,
  publicKey: Uint8Array | string,
): boolean {
  return verifyDetached(decodeUTF8(message), signatureB64, publicKey);
}

// --- Invite-key wrapping ---------------------------------------------------

/**
 * Derive a 32-byte symmetric wrapping key from an invite token. The token's
 * UTF-8 bytes are SHA-512 hashed (`nacl.hash`) and the first 32 bytes taken as
 * the key — so anyone holding the token (and only them) can unwrap the circle
 * key the owner delivered through the relay. This is a KDF over a high-entropy,
 * single-use token, not a password, so a plain hash is appropriate.
 */
export function deriveInviteKey(token: string): Uint8Array {
  return nacl.hash(decodeUTF8(token)).subarray(0, CIRCLE_KEY_LENGTH);
}

/**
 * Wrap (encrypt) a circle key with the key derived from an invite `token`,
 * yielding base64 the owner can post to the relay as `wrappedKey`.
 */
export function wrapCircleKey(circleKey: Uint8Array, token: string): string {
  return secretboxSeal(circleKey, deriveInviteKey(token));
}

/**
 * Unwrap a `wrappedKey` fetched from the relay using the invite `token`.
 * Returns the raw circle key, or `null` when the token is wrong / the payload
 * is corrupt (never throws).
 */
export function unwrapCircleKey(wrappedKey: string, token: string): Uint8Array | null {
  return secretboxOpen(wrappedKey, deriveInviteKey(token));
}
