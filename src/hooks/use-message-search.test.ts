/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { MessageHit, MessagesSearchResult } from '@/lib/messages-bridge';

import { useMessageSearch } from './use-message-search';

const makeHit = (rowId: number, overrides: Partial<MessageHit> = {}): MessageHit => ({
  personId: 'a',
  personName: 'Ada Lovelace',
  handle: '+15550001111',
  chatId: 7,
  isGroup: false,
  chatName: null,
  snippet: 'about coffee tomorrow',
  matchCount: 1,
  date: '2024-01-01T00:00:00Z',
  macSeconds: 1000 - rowId,
  messageRowId: rowId,
  ...overrides,
});

const page = (
  hits: MessageHit[],
  extra: Partial<MessagesSearchResult> = {},
): MessagesSearchResult => ({
  available: true,
  hits,
  nextCursor: null,
  hasMore: false,
  ...extra,
});

type Api = ReturnType<typeof useMessageSearch>;
type Search = NonNullable<Parameters<typeof useMessageSearch>[1]>['search'];

let latest!: Api;

const Host = ({ query, enabled, search }: { query: string; enabled: boolean; search: Search }) => {
  const api = useMessageSearch(query, { enabled, search });
  useEffect(() => {
    latest = api;
  });
  return null;
};

let renderer: ReactTestRenderer | null = null;

const mount = (props: { query: string; enabled: boolean; search: Search }) => {
  act(() => {
    renderer = create(createElement(Host, props));
  });
};

// Advance past the debounce and flush the search promise's microtasks so the
// hook commits its result before we read `latest`.
const flush = async () => {
  await act(async () => {
    jest.advanceTimersByTime(250);
  });
  await act(async () => {
    await Promise.resolve();
  });
};

describe('useMessageSearch', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('should NOT search and stay inert when disabled (native / no bridge)', async () => {
    const search = jest.fn(async () => page([makeHit(1)]));

    mount({ query: 'coffee', enabled: false, search });
    await flush();
    const { hits, available } = latest;

    expect(search).not.toHaveBeenCalled();
    expect(hits).toEqual([]);
    expect(available).toBe(false);
  });

  it('should debounce then return the first page of hits for the query', async () => {
    const search = jest.fn(async () =>
      page([makeHit(1), makeHit(2)], { nextCursor: 900, hasMore: true }),
    );

    mount({ query: 'coffee', enabled: true, search });

    expect(search).not.toHaveBeenCalled();

    await flush();
    const { hits, available, hasMore } = latest;

    expect(search).toHaveBeenCalledWith('coffee');
    expect(hits).toHaveLength(2);
    expect(available).toBe(true);
    expect(hasMore).toBe(true);
  });

  it('should clear the result for a blank query without searching', async () => {
    const search = jest.fn(async () => page([makeHit(1)]));

    mount({ query: '   ', enabled: true, search });
    await flush();
    const { hits } = latest;

    expect(search).not.toHaveBeenCalled();
    expect(hits).toEqual([]);
  });

  it('should append the next (older) page on loadMore, de-duping by messageRowId', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce(page([makeHit(1), makeHit(2)], { nextCursor: 900, hasMore: true }))
      // Second page overlaps rowId 2 at the boundary → it must be de-duped.
      .mockResolvedValueOnce(page([makeHit(2), makeHit(3)], { nextCursor: null, hasMore: false }));

    mount({ query: 'coffee', enabled: true, search });
    await flush();

    await act(async () => {
      latest.loadMore();
      await Promise.resolve();
    });
    const { hits, hasMore } = latest;

    expect(search).toHaveBeenNthCalledWith(2, 'coffee', { beforeMacSeconds: 900 });
    expect(hits.map((h) => h.messageRowId)).toEqual([1, 2, 3]);
    expect(hasMore).toBe(false);
  });

  it('should not page further when there is nothing more to load', async () => {
    const search = jest.fn(async () => page([makeHit(1)], { nextCursor: null, hasMore: false }));

    mount({ query: 'coffee', enabled: true, search });
    await flush();

    await act(async () => {
      latest.loadMore();
      await Promise.resolve();
    });

    expect(search).toHaveBeenCalledTimes(1);
  });
});
