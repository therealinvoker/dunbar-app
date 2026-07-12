/**
 * Bounded-concurrency async map. Runs `fn` over `items` with at most `limit`
 * promises in flight at once, preserving input order in the returned array.
 *
 * Used to parallelize per-item I/O that would otherwise serialize on the JS
 * thread — e.g. persisting thousands of contact photos during a large import,
 * where awaiting each `File.copy` one at a time turns disk I/O into a wall.
 * Concurrency stays bounded so a 19k import never opens thousands of file
 * handles at once (which would reintroduce the memory pressure the paged fetch
 * fixed) and so each in-flight `await` still yields the JS thread, keeping the
 * UI (progress, Done/back) responsive.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;

  // Never spin up more workers than there is work, and always at least one.
  const workerCount = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  // A single shared cursor: JS is single-threaded, so `next++` hands each
  // worker a distinct index with no locking.
  let next = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}
