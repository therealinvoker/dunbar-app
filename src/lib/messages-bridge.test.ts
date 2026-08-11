/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  getMessagesBridge,
  getRecentDirections,
  isMessagesSearchAvailable,
  isRecentDirectionsAvailable,
  searchMessages,
  splitSnippet,
  splitSnippetTerms,
  tokenizeQuery,
  type MessagesSearchResult,
  type RecentDirectionsResult,
} from './messages-bridge';

type BridgeGlobal = {
  __dunbarMessages?: { search: jest.Mock; recentDirections?: jest.Mock };
};

const g = globalThis as BridgeGlobal;

describe('splitSnippet', () => {
  it('should split a snippet into non-match and match segments around each occurrence', () => {
    const segments = splitSnippet('grab coffee, more coffee?', 'coffee');

    expect(segments).toEqual([
      { text: 'grab ', match: false },
      { text: 'coffee', match: true },
      { text: ', more ', match: false },
      { text: 'coffee', match: true },
      { text: '?', match: false },
    ]);
  });

  it('should be case-insensitive but preserve the original casing in the segment', () => {
    const segments = splitSnippet('Coffee time', 'coffee');
    const matched = segments.find((s) => s.match);

    expect(matched?.text).toBe('Coffee');
  });

  it('should return a single non-match segment when there is no match or no snippet', () => {
    const noMatch = splitSnippet('nothing here', 'coffee');
    const noSnippet = splitSnippet(null, 'coffee');

    expect(noMatch).toEqual([{ text: 'nothing here', match: false }]);
    expect(noSnippet).toEqual([{ text: '', match: false }]);
  });
});

describe('tokenizeQuery', () => {
  it('should split on whitespace, lowercase, drop empties, and dedupe (first-seen order)', () => {
    const terms = tokenizeQuery('  Canada   SURF ');

    expect(terms).toEqual(['canada', 'surf']);
  });

  it('should keep a double-quoted phrase as a single literal term', () => {
    const terms = tokenizeQuery('"new york" surf');

    expect(terms).toEqual(['new york', 'surf']);
  });

  it('should dedupe repeated terms while preserving order', () => {
    const terms = tokenizeQuery('surf surf canada');

    expect(terms).toEqual(['surf', 'canada']);
  });

  it('should drop punctuation-only tokens so "joel + canada" tokenizes like "joel canada"', () => {
    const withPlus = tokenizeQuery('joel + canada');
    const withDash = tokenizeQuery('canada - surf');
    const allPunct = tokenizeQuery('!!! ??? +');
    const alnumWithPunct = tokenizeQuery('+1 c++');

    expect(withPlus).toEqual(['joel', 'canada']);
    expect(withDash).toEqual(['canada', 'surf']);
    expect(allPunct).toEqual([]);
    expect(alnumWithPunct).toEqual(['+1', 'c++']);
  });

  it('should return an empty array for a blank or non-string query', () => {
    const blank = tokenizeQuery('   ');
    const nully = tokenizeQuery(null);

    expect(blank).toEqual([]);
    expect(nully).toEqual([]);
  });
});

describe('splitSnippetTerms', () => {
  it('should emphasize every occurrence of each matched term', () => {
    const segments = splitSnippetTerms('surf trip to Canada, more surf', ['canada', 'surf']);

    expect(segments).toEqual([
      { text: 'surf', match: true },
      { text: ' trip to ', match: false },
      { text: 'Canada', match: true },
      { text: ', more ', match: false },
      { text: 'surf', match: true },
    ]);
  });

  it('should let the earliest-starting term win at each position (no double-emphasis)', () => {
    const segments = splitSnippetTerms('surfing', ['surf', 'surfing']);
    const matched = segments.filter((s) => s.match).map((s) => s.text);

    expect(matched).toEqual(['surf']);
  });

  it('should return a single non-match segment when there are no terms or no snippet', () => {
    const noTerms = splitSnippetTerms('nothing to mark', []);
    const noSnippet = splitSnippetTerms(null, ['surf']);

    expect(noTerms).toEqual([{ text: 'nothing to mark', match: false }]);
    expect(noSnippet).toEqual([{ text: '', match: false }]);
  });
});

describe('getMessagesBridge / isMessagesSearchAvailable', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    delete g.__dunbarMessages;
  });

  it('should return null on native even if a bridge somehow exists', () => {
    Platform.OS = 'ios';
    g.__dunbarMessages = { search: jest.fn() };

    expect(getMessagesBridge()).toBeNull();
    expect(isMessagesSearchAvailable()).toBe(false);
  });

  it('should return null on web when no bridge is installed', () => {
    Platform.OS = 'web';

    expect(getMessagesBridge()).toBeNull();
    expect(isMessagesSearchAvailable()).toBe(false);
  });

  it('should pick up the installed bridge on web', () => {
    Platform.OS = 'web';
    g.__dunbarMessages = { search: jest.fn() };

    expect(getMessagesBridge()).not.toBeNull();
    expect(isMessagesSearchAvailable()).toBe(true);
  });
});

describe('searchMessages', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    delete g.__dunbarMessages;
  });

  it('should short-circuit a blank query to an available, empty result (no bridge call)', async () => {
    Platform.OS = 'web';
    const search = jest.fn();
    g.__dunbarMessages = { search };

    const result = await searchMessages('   ');

    expect(result).toEqual({ available: true, hits: [], nextCursor: null, hasMore: false });
    expect(search).not.toHaveBeenCalled();
  });

  it('should return an unavailable envelope when there is no bridge', async () => {
    Platform.OS = 'web';

    const result = await searchMessages('coffee');

    expect(result.available).toBe(false);
    expect(result.hits).toEqual([]);
  });

  it('should forward the trimmed query to the bridge and normalize a missing hits array', async () => {
    Platform.OS = 'web';
    const search = jest.fn(async () => ({ available: true }) as MessagesSearchResult);
    g.__dunbarMessages = { search };

    const result = await searchMessages('  coffee  ');

    expect(search).toHaveBeenCalledWith('coffee', undefined);
    expect(result.hits).toEqual([]);
  });

  it('should forward the beforeMacSeconds cursor and pass nextCursor/hasMore back through', async () => {
    Platform.OS = 'web';
    const search = jest.fn(async () => ({
      available: true,
      hits: [],
      nextCursor: 500,
      hasMore: true,
    }) as MessagesSearchResult);
    g.__dunbarMessages = { search };

    const result = await searchMessages('coffee', { beforeMacSeconds: 700 });

    // The recency cursor threads through to the bridge, and the pagination fields ride back out.
    expect(search).toHaveBeenCalledWith('coffee', { beforeMacSeconds: 700 });
    expect(result.nextCursor).toBe(500);
    expect(result.hasMore).toBe(true);
  });

  it('should surface a bridge rejection as an unavailable envelope with the error', async () => {
    Platform.OS = 'web';
    g.__dunbarMessages = {
      search: jest.fn(async () => {
        throw new Error('ipc blew up');
      }),
    };

    const result = await searchMessages('coffee');

    expect(result.available).toBe(false);
    expect(result.error).toBe('ipc blew up');
  });
});

describe('isRecentDirectionsAvailable / getRecentDirections', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    delete g.__dunbarMessages;
  });

  it('should report unavailable when the bridge lacks recentDirections (older build)', () => {
    Platform.OS = 'web';
    g.__dunbarMessages = { search: jest.fn() };

    expect(isRecentDirectionsAvailable()).toBe(false);
  });

  it('should report available when the bridge exposes recentDirections', () => {
    Platform.OS = 'web';
    g.__dunbarMessages = { search: jest.fn(), recentDirections: jest.fn() };

    expect(isRecentDirectionsAvailable()).toBe(true);
  });

  it('should short-circuit an empty id list to an available, empty result (no bridge call)', async () => {
    Platform.OS = 'web';
    const recentDirections = jest.fn();
    g.__dunbarMessages = { search: jest.fn(), recentDirections };

    const result = await getRecentDirections([]);

    expect(result).toEqual({ available: true, directions: [] });
    expect(recentDirections).not.toHaveBeenCalled();
  });

  it('should return an unavailable envelope when the bridge is too old to expose it', async () => {
    Platform.OS = 'web';
    g.__dunbarMessages = { search: jest.fn() };

    const result = await getRecentDirections(['p1']);

    expect(result.available).toBe(false);
    expect(result.directions).toEqual([]);
  });

  it('should forward filtered ids and normalize a missing directions array', async () => {
    Platform.OS = 'web';
    const recentDirections = jest.fn(async () => ({ available: true }) as RecentDirectionsResult);
    g.__dunbarMessages = { search: jest.fn(), recentDirections };

    const result = await getRecentDirections(['p1', '', 'p2']);

    expect(recentDirections).toHaveBeenCalledWith({ personIds: ['p1', 'p2'] });
    expect(result.directions).toEqual([]);
  });

  it('should pass the directions payload straight back through', async () => {
    Platform.OS = 'web';
    const directions = [{ personId: 'p1', lastMessageAt: 1000, isFromMe: false }];
    g.__dunbarMessages = {
      search: jest.fn(),
      recentDirections: jest.fn(async () => ({ available: true, directions }) as RecentDirectionsResult),
    };

    const result = await getRecentDirections(['p1']);

    expect(result.available).toBe(true);
    expect(result.directions).toEqual(directions);
  });

  it('should surface a bridge rejection as an unavailable envelope with the error', async () => {
    Platform.OS = 'web';
    g.__dunbarMessages = {
      search: jest.fn(),
      recentDirections: jest.fn(async () => {
        throw new Error('ipc blew up');
      }),
    };

    const result = await getRecentDirections(['p1']);

    expect(result.available).toBe(false);
    expect(result.error).toBe('ipc blew up');
  });
});
