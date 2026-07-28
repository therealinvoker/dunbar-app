import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { avatarTint } from '@/data/mock';
import { useAvatarTints, useColors, useIsDark } from '@/hooks/use-theme';
import { resolveStoredPhotoUri } from '@/lib/avatar-path';

type Props = {
  id: string;
  initials: string;
  size?: number;
  /** local uri of the contact's photo; falls back to initials if missing/broken */
  photoUri?: string;
  /** Override the deterministic tint (e.g. to match the person's circle color). */
  tint?: string;
  /** Override the initials ink color; pairs with `tint`. */
  ink?: string;
};

/**
 * Turn a STORED photo reference into something an <Image> can load, or
 * `undefined` when nothing is loadable here (the caller shows initials).
 *
 * `resolveStoredPhotoUri` does the platform work: it rebases our relative
 * `contact-avatars/<file>` reference onto the current document directory, and
 * drops every on-disk reference on web/desktop, where the files don't exist.
 *
 * What's left may still be a bare absolute path — expo-contacts returns iOS
 * photo URIs with no scheme (`/var/mobile/.../Contacts/…Data.png`). Passed
 * straight to <Image>, RN's file + data request handlers both claim it at equal
 * priority, which redboxes in dev and loads non-deterministically in prod;
 * prefixing a `file://` scheme makes only the file handler match. Leaves
 * already-schemed URIs (http, data, ph, content, asset, file) untouched.
 */
export function normalizePhotoUri(uri?: string) {
  const resolved = resolveStoredPhotoUri(uri);
  if (!resolved) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(resolved)) return resolved;
  return `file://${resolved}`;
}

export function Avatar({ id, initials, size = 46, photoUri, tint: tintOverride, ink: inkOverride }: Props) {
  const fallback = avatarTint(id, useAvatarTints());
  const tint = tintOverride ?? fallback.tint;
  const ink = inkOverride ?? fallback.ink;
  const isDark = useIsDark();
  const c = useColors();
  // Dark mode inverts the initials avatar: the person's identity hue (`tint`)
  // moves from the fill to the INITIALS, sitting on a dark elevated surface —
  // so it reads as a dark disc with a colored monogram instead of a pastel fill
  // with white/dark initials (which looks like light-mode styling in dark mode).
  // Light mode is unchanged. Token-driven so both named themes follow their own
  // surface + tint. The photo path below is intentionally untouched.
  const fillColor = isDark ? c.surfaceAlt : tint;
  const initialsColor = isDark ? tint : ink;
  // Sticky failure is keyed to the uri that failed, so a restored/persisted
  // photoUri automatically retries instead of staying on initials forever.
  const [failedUri, setFailedUri] = useState<string | undefined>(undefined);
  const dimensions = { width: size, height: size, borderRadius: size / 2 };
  const uri = normalizePhotoUri(photoUri);
  const failed = !!uri && failedUri === uri;
  // A remote `http(s)://` uri is never loaded here: offline it stalls/retries
  // before the initials fallback, which is the airplane-mode slowdown. Render
  // initials immediately; the background backfill localizes it to a `file://`
  // copy, and this then renders that on-disk image on the next pass.
  const remote = !!uri && /^https?:\/\//i.test(uri);

  if (uri && !remote && !failed) {
    return (
      <Image
        source={{ uri }}
        style={[styles.base, dimensions, { backgroundColor: tint }]}
        onError={() => setFailedUri(uri)}
        accessibilityIgnoresInvertColors
      />
    );
  }

  return (
    <View style={[styles.base, dimensions, { backgroundColor: fillColor }]}>
      <Text style={[styles.initials, { color: initialsColor, fontSize: size * 0.34 }]}>{initials}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    fontWeight: '600',
  },
});
