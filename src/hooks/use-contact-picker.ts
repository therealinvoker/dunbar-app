import * as Contacts from 'expo-contacts/legacy';
import { useCallback, useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

import { pickedContactToEntry, type SharedContactEntry } from '@/lib/incoming-contact';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * Present the native iOS contact picker and hand back the chosen contact mapped
 * to a `SharedContactEntry` (the shape the importers consume). Uses
 * `Contacts.presentContactPickerAsync`, which on iOS shows the system picker
 * WITHOUT requiring full read-contacts permission — the user directly hands us
 * exactly the one contact they tapped — so there's no permission prompt to deny
 * on the happy path.
 *
 * Returns `null` when the user cancels (the picker resolves to `null`), when the
 * chosen contact carries no usable name/phone/email, when the picker isn't
 * available on this platform (web), or on any unexpected error — so callers can
 * simply no-op on `null`. `picking` tracks the in-flight state for disabling the
 * trigger; a ref guards against a double-tap re-entering while the sheet is up.
 * `pickContact` is referentially stable so it's safe in effect/callback deps.
 */
export function useContactPicker(): {
  pickContact: () => Promise<SharedContactEntry | null>;
  picking: boolean;
} {
  const [picking, setPicking] = useState(false);
  const inFlight = useRef(false);

  const pickContact = useCallback(async (): Promise<SharedContactEntry | null> => {
    if (!isNative || inFlight.current) return null;
    inFlight.current = true;
    setPicking(true);
    // Resign the keyboard / first responder BEFORE presenting the native picker.
    // On iOS, presenting CNContactPickerViewController while a TextInput still
    // owns first responder wedges the UI — the presentation never settles, so
    // `presentContactPickerAsync` never resolves and this await hangs (the app
    // "freezes"). Dismissing first lets the picker present and resolve cleanly.
    Keyboard.dismiss();
    try {
      const contact = await Contacts.presentContactPickerAsync();
      if (!contact) return null;
      return pickedContactToEntry(contact);
    } catch {
      return null;
    } finally {
      inFlight.current = false;
      setPicking(false);
    }
  }, []);

  return { pickContact, picking };
}
