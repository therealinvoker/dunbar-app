/// <reference types="jest" />
import { dedupeRecipients, type BroadcastRecipient } from './broadcast';

describe('dedupeRecipients', () => {
  it('should collapse the same contact contributed by two members (formatting-insensitive)', () => {
    // A shared circle pools everyone's contributions, so you AND a peer can each
    // contribute the same friend — they should be messaged once.
    const recipients: BroadcastRecipient[] = [
      { name: 'Vera Rubin', phone: '+1 (555) 111-2222' },
      { name: 'Vera Rubin', phone: '5551112222' },
    ];

    const deduped = dedupeRecipients(recipients);

    expect(deduped).toHaveLength(1);
    expect(deduped[0].phone).toBe('+1 (555) 111-2222');
  });

  it('should match on name + email as well as name + phone', () => {
    const recipients: BroadcastRecipient[] = [
      { name: 'Ada Lovelace', email: 'ADA@Example.com' },
      { name: 'ada lovelace', email: 'ada@example.com' },
    ];

    expect(dedupeRecipients(recipients)).toHaveLength(1);
  });

  it('should keep distinct people even when a name collides but the handle differs', () => {
    const recipients: BroadcastRecipient[] = [
      { name: 'John Smith', phone: '5550001111' },
      { name: 'John Smith', phone: '5559998888' },
    ];

    expect(dedupeRecipients(recipients)).toHaveLength(2);
  });

  it('should keep every no-handle recipient (they can never collide, so the skip tally stays honest)', () => {
    const recipients: BroadcastRecipient[] = [
      { name: 'No Contact' },
      { name: 'No Contact' },
    ];

    expect(dedupeRecipients(recipients)).toHaveLength(2);
  });

  it('should preserve the first occurrence and its input type', () => {
    type Tagged = BroadcastRecipient & { id: string };
    const recipients: Tagged[] = [
      { id: 'a', name: 'Vera Rubin', phone: '5551112222' },
      { id: 'b', name: 'Vera Rubin', phone: '5551112222' },
    ];

    const deduped = dedupeRecipients(recipients);

    expect(deduped).toHaveLength(1);
    expect(deduped[0].id).toBe('a');
  });
});
