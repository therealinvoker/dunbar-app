/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  addInfoSuggestions,
  clearInfoSuggestions,
  getAllInfoSuggestions,
  type InfoSuggestion,
  mergeSuggestions,
  removeInfoSuggestion,
  removeInfoSuggestionsForToken,
  useAllInfoSuggestions,
  useInfoSuggestionsForPerson,
} from './use-info-suggestions';

// A tiny host mirroring one person's suggestions into a module-scope probe (in an
// effect, never during render) so tests can assert what subscribers see without a
// real UI — mirroring `use-success-toast.test`.
let latest: InfoSuggestion[] = [];
const Host = ({ personId }: { personId: string }) => {
  const value = useInfoSuggestionsForPerson(personId);
  useEffect(() => {
    latest = value;
  }, [value]);
  return null;
};

// A second host mirroring the app-wide (all-people) pending list.
let latestAll: InfoSuggestion[] = [];
const AllHost = () => {
  const value = useAllInfoSuggestions();
  useEffect(() => {
    latestAll = value;
  }, [value]);
  return null;
};
let allRenderer: ReactTestRenderer | null = null;
const mountAll = () => {
  act(() => {
    allRenderer = create(createElement(AllHost));
  });
};

let renderer: ReactTestRenderer | null = null;
const mount = (personId: string) => {
  act(() => {
    renderer = create(createElement(Host, { personId }));
  });
};

function suggestion(over: Partial<InfoSuggestion> = {}): InfoSuggestion {
  return {
    token: 'tok1',
    personId: 'p1',
    field: 'email',
    value: 'jane@doe.com',
    replyExcerpt: 'my email is jane@doe.com',
    receivedAt: 1,
    ...over,
  };
}

describe('use-info-suggestions', () => {
  beforeEach(() => {
    latest = [];
    clearInfoSuggestions();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
      allRenderer?.unmount();
    });
    renderer = null;
    allRenderer = null;
    latestAll = [];
    clearInfoSuggestions();
  });

  it('should start with an empty list for a person with no suggestions', () => {
    mount('nobody');

    expect(latest).toEqual([]);
  });

  it('should expose added suggestions for the keyed person only', () => {
    mount('p1');

    act(() => {
      addInfoSuggestions([suggestion(), suggestion({ personId: 'p2', field: 'phone' })]);
    });

    expect(latest).toHaveLength(1);
    expect(latest[0].personId).toBe('p1');
    expect(latest[0].field).toBe('email');
  });

  it('should de-dupe by token+field, newest winning', () => {
    mount('p1');

    act(() => {
      addInfoSuggestions([suggestion({ value: 'old@doe.com', receivedAt: 1 })]);
    });
    act(() => {
      addInfoSuggestions([suggestion({ value: 'new@doe.com', receivedAt: 2 })]);
    });

    expect(latest).toHaveLength(1);
    expect(latest[0].value).toBe('new@doe.com');
  });

  it('should remove one resolved suggestion and empty the list when the last goes', () => {
    mount('p1');

    act(() => {
      addInfoSuggestions([
        suggestion({ field: 'email' }),
        suggestion({ field: 'phone', value: '+14155550100' }),
      ]);
    });
    act(() => {
      removeInfoSuggestion('p1', 'tok1', 'email');
    });

    expect(latest).toHaveLength(1);
    expect(latest[0].field).toBe('phone');

    act(() => {
      removeInfoSuggestion('p1', 'tok1', 'phone');
    });

    expect(latest).toEqual([]);
  });

  it('should remove all suggestions for a token', () => {
    mount('p1');

    act(() => {
      addInfoSuggestions([
        suggestion({ token: 'tok1', field: 'email' }),
        suggestion({ token: 'tok1', field: 'phone', value: '+14155550100' }),
        suggestion({ token: 'tok2', field: 'birthday', value: { month: 3, day: 3, year: null } }),
      ]);
    });
    act(() => {
      removeInfoSuggestionsForToken('p1', 'tok1');
    });

    expect(latest).toHaveLength(1);
    expect(latest[0].token).toBe('tok2');
  });

  it('should accept a TOKEN-LESS (vCard) suggestion and remove it by field alone', () => {
    mount('p1');

    act(() => {
      addInfoSuggestions([
        suggestion({ token: undefined, field: 'mailing_address', value: '1 New St' }),
      ]);
    });

    expect(latest).toHaveLength(1);
    expect(latest[0].token).toBeUndefined();
    expect(latest[0].field).toBe('mailing_address');

    act(() => {
      removeInfoSuggestion('p1', undefined, 'mailing_address');
    });

    expect(latest).toEqual([]);
  });

  it('should aggregate every person\u2019s suggestions across people, newest-first', () => {
    mountAll();

    act(() => {
      addInfoSuggestions([
        suggestion({ personId: 'p1', field: 'email', receivedAt: 1 }),
        suggestion({ personId: 'p2', field: 'phone', receivedAt: 3 }),
      ]);
    });

    expect(latestAll).toHaveLength(2);
    expect(latestAll[0].personId).toBe('p2');
    expect(latestAll[1].personId).toBe('p1');
  });

  it('should shrink the app-wide list as suggestions resolve, back to a stable empty', () => {
    mountAll();

    act(() => {
      addInfoSuggestions([suggestion({ personId: 'p1', field: 'email' })]);
    });
    const whileEmpty = getAllInfoSuggestions();

    expect(whileEmpty).toHaveLength(1);

    act(() => {
      removeInfoSuggestion('p1', 'tok1', 'email');
    });

    expect(latestAll).toEqual([]);
    // Stable identity when empty (a fresh [] each read would loop the store).
    expect(getAllInfoSuggestions()).toBe(getAllInfoSuggestions());
  });

  it('mergeSuggestions orders newest-first and replaces same-key entries', () => {
    const existing = [suggestion({ field: 'email', receivedAt: 1 })];
    const incoming = [
      suggestion({ field: 'email', value: 'newer@doe.com', receivedAt: 3 }),
      suggestion({ field: 'phone', value: '+14155550100', receivedAt: 2 }),
    ];

    const merged = mergeSuggestions(existing, incoming);

    expect(merged).toHaveLength(2);
    expect(merged[0].field).toBe('email');
    expect(merged[0].value).toBe('newer@doe.com');
    expect(merged[1].field).toBe('phone');
  });
});
