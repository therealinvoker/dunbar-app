/// <reference types="jest" />
import type { Touchpoint } from '@/data/types';

// The deep-link helper pulls in text-client → repository → the SQLite-backed db, which has no native
// binding under Jest. Stub the db to the no-db path (same as the screen suites) so the pure helpers
// load without a native driver.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

import {
  groupTouchpointsByDay,
  touchpointCountLabel,
  touchpointDeepLink,
  touchpointGroupHeader,
} from './touchpoint-group';

const tp = (overrides: Partial<Touchpoint> = {}): Touchpoint => ({
  id: 't',
  kind: 'Texted',
  detail: '',
  daysAgo: 0,
  whenLabel: 'today',
  source: 'self-update',
  ...overrides,
});

describe('touchpointGroupHeader', () => {
  it('should Title-case the same-day and previous-day labels', () => {
    expect(touchpointGroupHeader('today')).toBe('Today');
    expect(touchpointGroupHeader('yesterday')).toBe('Yesterday');
  });

  it('should expand compact relative labels into full words with correct pluralization', () => {
    expect(touchpointGroupHeader('2d ago')).toBe('2 days ago');
    expect(touchpointGroupHeader('1d ago')).toBe('1 day ago');
    expect(touchpointGroupHeader('3w ago')).toBe('3 weeks ago');
    expect(touchpointGroupHeader('5mo ago')).toBe('5 months ago');
    expect(touchpointGroupHeader('13y ago')).toBe('13 years ago');
  });

  it('should capitalize an unrecognized label rather than dropping it', () => {
    expect(touchpointGroupHeader('a while back')).toBe('A while back');
    expect(touchpointGroupHeader('')).toBe('');
  });
});

describe('touchpointCountLabel', () => {
  it('should pick the kind-appropriate noun and pluralize by count', () => {
    expect(touchpointCountLabel('Texted', 11)).toBe('11 messages');
    expect(touchpointCountLabel('Phone call', 1)).toBe('1 call');
    expect(touchpointCountLabel('Email', 2)).toBe('2 emails');
    expect(touchpointCountLabel('Met up', 3)).toBe('3 meetups');
  });
});

describe('groupTouchpointsByDay', () => {
  it('should collapse multiple same-day, same-kind touchpoints into one counted group', () => {
    const touchpoints = Array.from({ length: 11 }, (_, i) =>
      tp({ id: `t${i}`, whenLabel: 'today', kind: 'Texted' }),
    );

    const days = groupTouchpointsByDay(touchpoints);

    expect(days).toHaveLength(1);
    expect(days[0].label).toBe('Today');
    expect(days[0].groups).toHaveLength(1);
    expect(days[0].groups[0]).toMatchObject({ kind: 'Texted', count: 11 });
  });

  it('should bucket touchpoints into separate day groups, newest-first', () => {
    const days = groupTouchpointsByDay([
      tp({ id: 'a', whenLabel: 'today' }),
      tp({ id: 'b', whenLabel: 'yesterday' }),
      tp({ id: 'c', whenLabel: '2d ago' }),
    ]);

    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday', '2 days ago']);
  });

  it('should keep distinct kinds on the same day as separate groups in first-seen order', () => {
    const days = groupTouchpointsByDay([
      tp({ id: 'a', whenLabel: 'today', kind: 'Texted' }),
      tp({ id: 'b', whenLabel: 'today', kind: 'Email', channel: 'email' }),
      tp({ id: 'c', whenLabel: 'today', kind: 'Texted' }),
    ]);

    expect(days).toHaveLength(1);
    expect(days[0].groups.map((g) => ({ kind: g.kind, count: g.count }))).toEqual([
      { kind: 'Texted', count: 2 },
      { kind: 'Email', count: 1 },
    ]);
  });

  it("should keep the newest touchpoint of a run as the group's sample", () => {
    const days = groupTouchpointsByDay([
      tp({ id: 'newest', whenLabel: 'today', detail: 'latest' }),
      tp({ id: 'older', whenLabel: 'today', detail: 'earlier' }),
    ]);

    expect(days[0].groups[0].sample.id).toBe('newest');
  });
});

describe('touchpointDeepLink', () => {
  const person = { phone: '5551234567', email: 'jane@example.com', linkedinUrl: undefined };

  it('should open the mobile Messages conversation (sms:) for a texted touchpoint', () => {
    const link = touchpointDeepLink(tp({ kind: 'Texted' }), person, { isDesktop: false });

    expect(link).toEqual({ url: 'sms:5551234567', label: 'Open conversation in Messages' });
  });

  it('should open the desktop Messages conversation (imessage:) for a texted touchpoint', () => {
    const link = touchpointDeepLink(tp({ kind: 'Texted' }), person, { isDesktop: true });

    expect(link).toEqual({ url: 'imessage:5551234567', label: 'Open conversation in Messages' });
  });

  it('should route a call to the Messages conversation, per product direction', () => {
    const link = touchpointDeepLink(tp({ kind: 'Phone call', channel: 'call' }), person, {
      isDesktop: false,
    });

    expect(link?.url).toBe('sms:5551234567');
  });

  it('should open WhatsApp for a whatsapp-channel touchpoint with phone digits', () => {
    const link = touchpointDeepLink(tp({ kind: 'Texted', channel: 'whatsapp' }), person, {
      isDesktop: false,
    });

    expect(link?.url).toBe('whatsapp://send?phone=15551234567');
    expect(link?.label).toBe('Open conversation in WhatsApp');
  });

  it('should compose Mail for an email touchpoint', () => {
    const link = touchpointDeepLink(tp({ kind: 'Email', channel: 'email' }), person, {
      isDesktop: false,
    });

    expect(link).toEqual({ url: 'mailto:jane@example.com', label: 'Open in Mail' });
  });

  it('should fall back to the email handle when the friend has no phone', () => {
    const link = touchpointDeepLink(tp({ kind: 'Texted' }), { phone: undefined, email: 'jane@example.com' }, {
      isDesktop: false,
    });

    expect(link?.url).toBe('sms:jane@example.com');
  });

  it('should open the LinkedIn profile for a LinkedIn touchpoint', () => {
    const link = touchpointDeepLink(
      tp({ kind: 'Messaged', channel: 'linkedin', source: 'linkedin-import' }),
      { phone: undefined, email: undefined, linkedinUrl: 'linkedin.com/in/jane' },
      { isDesktop: false },
    );

    expect(link?.url).toBe('https://www.linkedin.com/in/jane');
    expect(link?.label).toBe('Open LinkedIn profile');
  });

  it('should not offer a link for a neutral or non-conversational kind', () => {
    expect(touchpointDeepLink(tp({ kind: 'Met up', source: 'calendar' }), person, { isDesktop: false })).toBeNull();
    expect(touchpointDeepLink(tp({ kind: 'Skipped', source: 'skip' }), person, { isDesktop: false })).toBeNull();
    expect(touchpointDeepLink(tp({ kind: 'Imported', source: 'import' }), person, { isDesktop: false })).toBeNull();
  });

  it('should not offer a Messages link when the friend has no reachable handle', () => {
    const link = touchpointDeepLink(tp({ kind: 'Texted' }), { phone: undefined, email: undefined }, {
      isDesktop: false,
    });

    expect(link).toBeNull();
  });
});
