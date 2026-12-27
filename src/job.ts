import { apiUrl } from './boards/ats.ts';
import { discover, type Board } from './boards/discover.ts';
import { buildSnapshot, type SnapshotRun } from './boards/snapshot.ts';
import { fetchJson } from './http.ts';
import { buildBaseline, commentsUrl, isTruncated, pickThreads, THREADS_URL, topLevelComments, type Baseline, type Thread } from './sources/hn.ts';
import { SourceError } from './types.ts';

const FETCH_TIMEOUT_MS = 15_000;
const ATTEMPTS = 3;
/** Threads whose postings feed board discovery. */
const DISCOVERY_THREADS = 3;
/** All board fetches together. A live run takes under a minute; snapshots.yml stops the step at 8. */
const BOARDS_BUDGET_MS = 4 * 60_000;

function retryable(code: string): boolean {
  return code === 'network' || code === 'timeout' || /^5\d\d$/.test(code);
}

/** Two retries on network errors, timeouts and 5xx; none on 4xx, nor once `deadline` has passed. */
export async function fetchJsonRetry(fetchFn: typeof fetch, url: string, userAgent: string, retryDelayMs: number, deadline?: AbortSignal): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    try {
      return await fetchJson(fetchFn, url, userAgent, deadline ? AbortSignal.any([timeout, deadline]) : timeout);
    } catch (error) {
      if (attempt >= ATTEMPTS || deadline?.aborted || !(error instanceof SourceError) || !retryable(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
}

export interface JobOptions {
  fetch: typeof fetch;
  now: Date;
  userAgent: string;
  retryDelayMs?: number;
}

export interface ThreadsRun {
  thread: Thread;
  postings: number;
  /** Older threads that failed to load; discovery ran without them. */
  skipped: { thread_id: string; error: string }[];
  /** Null when Algolia cut the current thread short: a partial baseline would hide postings. */
  baseline: Baseline | null;
  /** Boards linked from the recent threads, for `runBoards`. */
  boards: Board[];
}

/** The scheduled job's first half: one read of the recent threads gives the hn baseline and the boards to fetch. */
export async function runThreads({ fetch: fetchFn, now, userAgent, retryDelayMs = 1000 }: JobOptions): Promise<ThreadsRun> {
  const get = (url: string) => fetchJsonRetry(fetchFn, url, userAgent, retryDelayMs);
  const threads = pickThreads(await get(THREADS_URL)).slice(0, DISCOVERY_THREADS);
  const thread = threads[0];
  if (!thread) throw new SourceError('no thread');
  const pages = await Promise.allSettled(threads.map(async (t) => {
    const json = await get(commentsUrl(t.id));
    return { comments: topLevelComments(json, t.id), truncated: isTruncated(json) };
  }));
  const [first, ...older] = pages;
  if (first?.status !== 'fulfilled') throw first?.reason;
  // Older threads only widen discovery: one that fails is skipped, not fatal.
  const skipped = older.flatMap((page, i) =>
    page.status === 'rejected' ? [{ thread_id: threads[i + 1]!.id, error: page.reason instanceof SourceError ? page.reason.code : 'internal' }] : [],
  );
  const loaded = older.flatMap((page) => (page.status === 'fulfilled' ? page.value.comments : []));
  const current = first.value.comments;
  return {
    thread,
    postings: current.length,
    skipped,
    baseline: first.value.truncated ? null : buildBaseline(thread, current, now),
    boards: discover([...current, ...loaded]),
  };
}

/** The second half: the boards snapshot. Boards not read within `budgetMs` count as failed. */
export function runBoards(boards: readonly Board[], options: JobOptions & { budgetMs?: number }): Promise<SnapshotRun> {
  const { fetch: fetchFn, now, userAgent, retryDelayMs = 1000, budgetMs = BOARDS_BUDGET_MS } = options;
  const deadline = AbortSignal.timeout(budgetMs);
  return buildSnapshot(boards, (board) => fetchJsonRetry(fetchFn, apiUrl(board), userAgent, retryDelayMs, deadline), now);
}
