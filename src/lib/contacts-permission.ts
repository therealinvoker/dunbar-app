/** Subset of expo-contacts permission response used for UI branching. */
export type ContactsPermissionInput = {
  status: string;
  canAskAgain?: boolean;
  /** iOS 18+: `'limited'` still allows reading the selected contacts */
  accessPrivileges?: 'all' | 'limited' | 'none';
};

export type ContactsPermissionClass =
  | { granted: true }
  | { granted: false; needsSettings: boolean };

/**
 * Map an expo-contacts permission response to UI-facing grant / Settings flags.
 * Limited access (iOS 18+) is reported as `status: 'granted'` with
 * `accessPrivileges: 'limited'` and must still count as success.
 */
export function classifyContactsPermission(
  response: ContactsPermissionInput,
): ContactsPermissionClass {
  // Full or limited library access both arrive as granted.
  if (response.status === 'granted') {
    return { granted: true };
  }
  if (response.status === 'denied' && response.canAskAgain === false) {
    return { granted: false, needsSettings: true };
  }
  return { granted: false, needsSettings: false };
}
