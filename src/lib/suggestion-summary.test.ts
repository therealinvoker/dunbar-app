/// <reference types="jest" />
import type { InfoSuggestion } from '@/hooks/use-info-suggestions';

import {
  groupSuggestionsByPerson,
  suggestionRowLabel,
  suggestionToastMessage,
} from './suggestion-summary';

function suggestion(over: Partial<InfoSuggestion> = {}): InfoSuggestion {
  return {
    token: 'tok1',
    personId: 'p1',
    field: 'mailing_address',
    value: '1 New St',
    replyExcerpt: '',
    receivedAt: 1,
    ...over,
  };
}

describe('suggestion-summary', () => {
  describe('groupSuggestionsByPerson', () => {
    it('should group by person, order fields canonically, and lead with the newest friend', () => {
      const list = [
        suggestion({ personId: 'p1', field: 'phone', receivedAt: 1 }),
        suggestion({ personId: 'p1', field: 'mailing_address', receivedAt: 2 }),
        suggestion({ personId: 'p2', field: 'email', receivedAt: 5 }),
      ];

      const groups = groupSuggestionsByPerson(list);

      expect(groups.map((g) => g.personId)).toEqual(['p2', 'p1']);
      expect(groups[1].items.map((s) => s.field)).toEqual(['mailing_address', 'phone']);
      expect(groups[0].latestReceivedAt).toBe(5);
    });

    it('should return an empty array for no suggestions', () => {
      const groups = groupSuggestionsByPerson([]);

      expect(groups).toEqual([]);
    });
  });

  describe('suggestionRowLabel', () => {
    it('should read "New <field>" for a single field', () => {
      const label = suggestionRowLabel([suggestion({ field: 'mailing_address' })]);

      expect(label).toBe('New mailing address');
    });

    it('should join field labels for several fields, in canonical order', () => {
      const label = suggestionRowLabel([
        suggestion({ field: 'email' }),
        suggestion({ field: 'mailing_address' }),
      ]);

      expect(label).toBe('Mailing address, Email');
    });
  });

  describe('suggestionToastMessage', () => {
    const nameFor = (id: string) => (id === 'p1' ? 'Jane Doe' : id === 'p2' ? 'Sam Lee' : undefined);

    it('should be field-aware for one friend with one field', () => {
      const message = suggestionToastMessage([suggestion({ personId: 'p1', field: 'mailing_address' })], nameFor);

      expect(message).toBe('Address update from Jane');
    });

    it('should read generically for one friend with several fields', () => {
      const message = suggestionToastMessage(
        [
          suggestion({ personId: 'p1', field: 'mailing_address' }),
          suggestion({ personId: 'p1', field: 'email' }),
        ],
        nameFor,
      );

      expect(message).toBe('Updated info from Jane');
    });

    it('should aggregate a count across several friends (de-stacked)', () => {
      const message = suggestionToastMessage(
        [
          suggestion({ personId: 'p1', field: 'mailing_address' }),
          suggestion({ personId: 'p2', field: 'email' }),
        ],
        nameFor,
      );

      expect(message).toBe('2 suggested updates');
    });

    it('should return an empty string when nothing is pending', () => {
      const message = suggestionToastMessage([], nameFor);

      expect(message).toBe('');
    });
  });
});
