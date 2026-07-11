/**
 * Haptics shim. `expo-haptics` is not a dependency (adding it would break the
 * OTA-only constraint — it ships a native module), so this is a no-op stub with
 * the same call surface. Swap the body for `expo-haptics` if it is ever added to
 * the native build.
 */

/** Light selection tick fired as the A-Z scrubber crosses into a new letter. */
export function selectionAsync(): void {
  // No-op: no native haptics module is available in the OTA-safe build.
}
