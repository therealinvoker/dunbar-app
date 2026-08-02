/// <reference types="jest" />
import {
  CONTACTS_WRITEBACK_PROMPT_SEEN_KEY,
  isContactsWritebackPromptSeen,
  shouldPromptContactsWriteback,
} from './contacts-writeback-prompt';

describe('isContactsWritebackPromptSeen', () => {
  it('should treat only the set flag ("1") as seen', () => {
    const seen = isContactsWritebackPromptSeen('1');
    const unset = isContactsWritebackPromptSeen(undefined);
    const cleared = isContactsWritebackPromptSeen('0');

    expect(seen).toBe(true);
    expect(unset).toBe(false);
    expect(cleared).toBe(false);
  });
});

describe('shouldPromptContactsWriteback', () => {
  it('should show once on first manual edit on desktop (not yet seen, not yet enabled)', () => {
    const should = shouldPromptContactsWriteback({
      isDesktop: true,
      promptSeen: false,
      writebackEnabled: false,
    });

    expect(should).toBe(true);
  });

  it('should be suppressed permanently after the user chose "Don\u2019t ask again"', () => {
    const should = shouldPromptContactsWriteback({
      isDesktop: true,
      promptSeen: true,
      writebackEnabled: false,
    });

    expect(should).toBe(false);
  });

  it('should be suppressed while write-back is currently enabled', () => {
    const should = shouldPromptContactsWriteback({
      isDesktop: true,
      promptSeen: false,
      writebackEnabled: true,
    });

    expect(should).toBe(false);
  });

  it('should re-show on EVERY edit while write-back is off and the flag is unset (repeat until Don\u2019t ask again)', () => {
    // Enable never persists the seen flag, and "Not now" only dismisses the instance — so as long as
    // the flag is unset and write-back is off, the same (not seen, not enabled) inputs recur on each
    // manual edit and the prompt shows again. Only "Don't ask again" (promptSeen=true) ends this.
    const firstEdit = shouldPromptContactsWriteback({
      isDesktop: true,
      promptSeen: false,
      writebackEnabled: false,
    });
    const laterEdit = shouldPromptContactsWriteback({
      isDesktop: true,
      promptSeen: false,
      writebackEnabled: false,
    });

    expect(firstEdit).toBe(true);
    expect(laterEdit).toBe(true);
  });

  it('should never show off-desktop (mobile / standalone web)', () => {
    const should = shouldPromptContactsWriteback({
      isDesktop: false,
      promptSeen: false,
      writebackEnabled: false,
    });

    expect(should).toBe(false);
  });
});

describe('CONTACTS_WRITEBACK_PROMPT_SEEN_KEY', () => {
  it('should be a stable synced-settings key', () => {
    expect(CONTACTS_WRITEBACK_PROMPT_SEEN_KEY).toBe('contacts_writeback_prompt_seen');
  });
});
