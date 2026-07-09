/// <reference types="jest" />
import { classifyContactsPermission } from './contacts-permission';

describe('classifyContactsPermission', () => {
  it('should treat granted as success', () => {
    const result = classifyContactsPermission({
      status: 'granted',
      canAskAgain: true,
    });

    expect(result).toEqual({ granted: true });
  });

  it('should treat limited access (iOS 18+) as success when status is granted', () => {
    const result = classifyContactsPermission({
      status: 'granted',
      canAskAgain: true,
      accessPrivileges: 'limited',
    });

    expect(result).toEqual({ granted: true });
  });

  it('should require Settings when denied and canAskAgain is false', () => {
    const result = classifyContactsPermission({
      status: 'denied',
      canAskAgain: false,
    });

    expect(result).toEqual({ granted: false, needsSettings: true });
  });

  it('should not require Settings when denied but canAskAgain is true', () => {
    const result = classifyContactsPermission({
      status: 'denied',
      canAskAgain: true,
    });

    expect(result).toEqual({ granted: false, needsSettings: false });
  });

  it('should not require Settings when undetermined', () => {
    const result = classifyContactsPermission({
      status: 'undetermined',
      canAskAgain: true,
    });

    expect(result).toEqual({ granted: false, needsSettings: false });
  });
});
