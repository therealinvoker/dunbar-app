/// <reference types="jest" />
import { mapWithConcurrency } from './async-pool';

describe('mapWithConcurrency', () => {
  it('should preserve input order in the results', async () => {
    const input = [1, 2, 3, 4, 5];

    const doubled = await mapWithConcurrency(input, 2, async (n) => n * 2);

    expect(doubled).toEqual([2, 4, 6, 8, 10]);
  });

  it('should pass the item index to the mapper', async () => {
    const input = ['a', 'b', 'c'];

    const withIndex = await mapWithConcurrency(input, 2, async (item, index) => `${index}:${item}`);

    expect(withIndex).toEqual(['0:a', '1:b', '2:c']);
  });

  it('should return an empty array without invoking the mapper for no items', async () => {
    const fn = jest.fn(async (n: number) => n);

    const results = await mapWithConcurrency([], 4, fn);

    expect(results).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });

  it('should never exceed the concurrency limit of in-flight calls', async () => {
    const input = Array.from({ length: 20 }, (_, i) => i);
    let inFlight = 0;
    let peak = 0;

    const results = await mapWithConcurrency(input, 4, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((res) => setTimeout(res, 1));
      inFlight -= 1;
      return n;
    });

    expect(results).toEqual(input);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('should process every item exactly once even when limit exceeds length', async () => {
    const input = [10, 20, 30];
    const seen: number[] = [];

    const results = await mapWithConcurrency(input, 100, async (n) => {
      seen.push(n);
      return n + 1;
    });

    expect(results).toEqual([11, 21, 31]);
    expect(seen.sort((a, b) => a - b)).toEqual([10, 20, 30]);
  });

  it('should treat a non-positive limit as a single worker', async () => {
    const input = [1, 2, 3];
    let inFlight = 0;
    let peak = 0;

    const results = await mapWithConcurrency(input, 0, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((res) => setTimeout(res, 1));
      inFlight -= 1;
      return n;
    });

    expect(results).toEqual([1, 2, 3]);
    expect(peak).toBe(1);
  });
});
