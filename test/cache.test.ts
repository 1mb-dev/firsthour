import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Board } from '../src/boards/discover.ts';
import { buildSnapshot, SNAPSHOT_KEY } from '../src/boards/snapshot.ts';
import { cachedPosts, type PostsCache } from '../src/cache.ts';
import { buildPosts, SOURCE_TIMEOUT_MS, type PostsBody, type SourceStatus } from '../src/posts.ts';
import { BASELINE_KEY, buildBaseline, pickThreads, topLevelComments } from '../src/sources/hn.ts';
import { ADAPTERS } from '../src/sources/index.ts';
import type { Deps, Item } from '../src/types.ts';
import { fixture, META, NOW } from './helpers.ts';

const ORIGIN = 'https://firsthour.1mb.dev';

function status(id: SourceStatus['id'], error: string | null, count: number): SourceStatus {
  return { id, ok: error === null, fetched_at: NOW.toISOString(), error, count };
}

/** One boards item; `counts` defaults to none, so a source that failed carried nothing. */
function body(errors: [string | null, string | null, string | null], title = 'Acme | Backend | REMOTE', counts: [number, number, number] = [0, 0, 1]): PostsBody {
  return {
    generated: NOW.toISOString(),
    stale: false,
    sources: [status('hn', errors[0], counts[0]), status('yc', errors[1], counts[1]), status('boards', errors[2], errors[2] === null ? counts[2] : 0)],
    next_thread: '2026-11-02T16:00:00.000Z',
    items: [{ id: 'boards:1', source: 'boards', where: 'Acme careers', title, posted_at: NOW.toISOString(), url: 'https://jobs.lever.co/acme/1' }],
  };
}

/** A Map-backed Cache; expiry is the platform's job and is not simulated. */
function memoryCache(): { cache: PostsCache; store: Map<string, Response> } {
  const store = new Map<string, Response>();
  const cache = {
    match: async (key: RequestInfo | URL) => store.get(String(key))?.clone(),
    put: async (key: RequestInfo | URL, response: Response) => void store.set(String(key), response),
  } as PostsCache;
  return { cache, store };
}

async function serve(cache: PostsCache, built: PostsBody, origin = ORIGIN): Promise<{ body: PostsBody; builds: number }> {
  let builds = 0;
  const pending: Promise<unknown>[] = [];
  const served = await cachedPosts(cache, origin, async () => (builds++, built), (p) => void pending.push(p));
  await Promise.all(pending);
  return { body: served, builds };
}

describe('cachedPosts', () => {
  it('builds on a miss and writes fresh for 5 minutes and last-good for 24 hours', async () => {
    const { cache, store } = memoryCache();
    const first = await serve(cache, body([null, null, null]));
    expect(first.builds).toBe(1);
    expect(store.get(`${ORIGIN}/__cache/posts/fresh`)?.headers.get('cache-control')).toBe('max-age=300');
    expect(store.get(`${ORIGIN}/__cache/posts/last-good`)?.headers.get('cache-control')).toBe('max-age=86400');
  });

  it('serves a fresh hit without building', async () => {
    const { cache } = memoryCache();
    await serve(cache, body([null, null, null], 'first'));
    const second = await serve(cache, body([null, null, null], 'second'));
    expect(second.builds).toBe(0);
    expect(second.body.items[0]?.title).toBe('first');
  });

  it('caches a partial failure as fresh, with its error status, but never as last-good', async () => {
    const { cache, store } = memoryCache();
    const served = await serve(cache, body([null, '429', null]));
    expect(served.body.sources[1]).toMatchObject({ ok: false, error: '429' });
    expect(store.has(`${ORIGIN}/__cache/posts/fresh`)).toBe(true);
    expect(store.has(`${ORIGIN}/__cache/posts/last-good`)).toBe(false);
  });

  it('serves and caches a build whose only data is stale, rather than an older last-good', async () => {
    const { cache, store } = memoryCache();
    await serve(cache, body([null, null, null], 'complete'));
    store.delete(`${ORIGIN}/__cache/posts/fresh`);
    const degraded = body(['stale', '429', 'stale'], 'stale but current', [2, 0, 0]);
    const served = await serve(cache, degraded);
    expect(served.body).toEqual(degraded);
    expect(store.has(`${ORIGIN}/__cache/posts/fresh`)).toBe(true);
    const lastGood = (await store.get(`${ORIGIN}/__cache/posts/last-good`)!.clone().json()) as PostsBody;
    expect(lastGood.items[0]?.title).toBe('complete');
  });

  it('serves last-good marked stale, with current statuses, when every source failed', async () => {
    const { cache, store } = memoryCache();
    await serve(cache, body([null, null, null], 'good'));
    store.delete(`${ORIGIN}/__cache/posts/fresh`);
    const failed = body(['503', 'timeout', 'stale'], 'from the failed build');
    const served = await serve(cache, failed);
    expect(served.body.stale).toBe(true);
    expect(served.body.items[0]?.title).toBe('good');
    expect(served.body.sources.map((x) => [x.id, x.ok, x.error, x.count])).toEqual([['hn', false, '503', 0], ['yc', false, 'timeout', 0], ['boards', false, 'stale', 1]]);
    expect(store.has(`${ORIGIN}/__cache/posts/fresh`)).toBe(false);
  });

  it('serves the failed build itself, never a 503, when there is no last-good', async () => {
    const { cache, store } = memoryCache();
    const failed = body(['503', 'timeout', 'stale'], 'stale boards item');
    const served = await serve(cache, failed);
    expect(served.body).toEqual(failed);
    expect(store.size).toBe(0);
  });

  describe('when a live source fails and others answer', () => {
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
    const item = (source: SourceStatus['id'], n: number, minutes: number): Item => ({
      id: `${source}:${n}`, source, where: 'w', title: `T${n}`, posted_at: at(minutes), url: `https://example.org/${n}`,
    });
    /** Rows per source, with the failed ones' error codes. */
    function built(items: Item[], errors: Partial<Record<SourceStatus['id'], string>>, minutes: number): PostsBody {
      const ids = ['hn', 'yc', 'boards'] as const;
      return {
        generated: at(minutes),
        stale: false,
        sources: ids.map((id) => ({ id, ok: !errors[id], fetched_at: at(minutes), error: errors[id] ?? null, count: items.filter((i) => i.source === id).length })),
        next_thread: '2026-11-02T16:00:00.000Z',
        items,
      };
    }
    async function after(good: PostsBody, next: PostsBody) {
      const { cache, store } = memoryCache();
      await serve(cache, good);
      const lastGood = await store.get(`${ORIGIN}/__cache/posts/last-good`)!.clone().json();
      store.delete(`${ORIGIN}/__cache/posts/fresh`);
      const { body: served } = await serve(cache, next);
      expect(await store.get(`${ORIGIN}/__cache/posts/last-good`)!.clone().json()).toEqual(lastGood);
      return { served, maxAge: store.get(`${ORIGIN}/__cache/posts/fresh`)?.headers.get('cache-control') };
    }
    const good = built([item('hn', 1, 70), item('yc', 1, 80), item('boards', 1, 90)], {}, 60);

    it.each(['timeout', 'network', '429', '503'])('keeps its last good rows on %s, with the error and when they are from', async (error) => {
      const { served } = await after(good, built([item('boards', 2, 5)], { hn: error, yc: error }, 0));
      expect(served.stale).toBe(false);
      expect(served.items.map((i) => i.id)).toEqual(['boards:2', 'hn:1', 'yc:1']);
      expect(served.sources[0]).toEqual({ id: 'hn', ok: false, error, count: 1, fetched_at: at(60) });
      expect(served.sources[2]).toMatchObject({ id: 'boards', ok: true, count: 1, fetched_at: at(0) });
    });

    it('adds them beside rows the source still has, without repeats', async () => {
      const { served } = await after(good, built([item('hn', 1, 70), item('hn', 2, 65), item('boards', 2, 5)], { hn: 'timeout' }, 0));
      expect(served.items.filter((i) => i.source === 'hn').map((i) => i.id)).toEqual(['hn:2', 'hn:1']);
      expect(served.sources[0]).toMatchObject({ count: 2, fetched_at: at(0) });
    });

    it('lets the live copy of a row win', async () => {
      const live = { ...item('hn', 1, 70), title: 'Edited' };
      const { served } = await after(good, built([live], { hn: 'timeout' }, 0));
      expect(served.items.filter((i) => i.source === 'hn')).toEqual([live]);
    });

    it('dates the rows by last good when the source has only older ones', async () => {
      const next = built([item('hn', 3, 600)], { hn: 'timeout' }, 0);
      next.sources[0]!.fetched_at = at(300);
      const { served } = await after(good, next);
      expect(served.sources[0]).toMatchObject({ count: 2, fetched_at: at(60) });
    });

    it("leaves last month's thread out once the new one has rows", async () => {
      const old = built([{ ...item('hn', 1, 70), where: 'HN Who is hiring (Dec)' }, item('yc', 1, 80)], {}, 60);
      const next = built([{ ...item('hn', 2, 5), where: 'HN Who is hiring (Jan)' }], { hn: 'timeout', yc: 'timeout' }, 0);
      const { served } = await after(old, next);
      expect(served.items.map((i) => i.id)).toEqual(['hn:2', 'yc:1']);
      expect(served.sources[0]).toMatchObject({ count: 1, fetched_at: at(0) });
    });

    it('expects the next thread after the one it lists', async () => {
      const had = { ...built([{ ...item('hn', 1, 70), where: 'HN Who is hiring (Jan)' }], {}, 60), next_thread: '2027-02-01T16:00:00.000Z' };
      const next = { ...built([item('boards', 2, 5)], { hn: '503' }, 0), next_thread: '2027-01-04T16:00:00.000Z' };
      next.sources[0]!.fetched_at = at(300);
      const { served } = await after(had, next);
      expect(served.items.map((i) => i.id)).toEqual(['boards:2', 'hn:1']);
      expect(served.next_thread).toBe('2027-02-01T16:00:00.000Z');
    });

    it('never brings back boards rows, nor rows past the window', async () => {
      const old = built([item('hn', 1, 7 * 24 * 60 - 30), item('boards', 1, 90)], {}, 60);
      const { served } = await after(old, built([item('yc', 2, 5)], { hn: 'timeout', boards: 'stale' }, -60));
      expect(served.items.map((i) => i.id)).toEqual(['yc:2']);
    });

    it('leaves a source that answered with a problem as it is', async () => {
      const next = built([item('boards', 2, 5)], { hn: 'no baseline', yc: 'schema' }, 0);
      expect((await after(good, next)).served).toEqual(next);
    });

    it("keeps the new thread when only last month's baseline is left", async () => {
      const jan = { ...item('hn', 1, 6 * 24 * 60), where: 'HN Who is hiring (Jan)' };
      const feb = (n: number) => ({ ...item('hn', n, 70), where: 'HN Who is hiring (Feb)' });
      const next = built([jan], { hn: '503' }, 0);
      next.sources[0]!.fetched_at = at(300);
      const { served } = await after(built([feb(2), feb(3)], {}, 60), next);
      expect(served.items.map((i) => i.id)).toEqual(['hn:2', 'hn:3']);
      expect(served.sources[0]).toMatchObject({ error: '503', count: 2, fetched_at: at(60) });
    });

    it('answers before the page gives up', () => {
      const page = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
      const limit = /AbortSignal\.timeout\?*\.?\((\d+)_000\)/.exec(page)?.[1];
      expect(limit).toBeDefined();
      expect(SOURCE_TIMEOUT_MS).toBeLessThanOrEqual((Number(limit) - 5) * 1000);
    });

    it('retries hn after a minute, the rest after five', async () => {
      expect((await after(good, built([item('boards', 2, 5)], { hn: 'timeout' }, 0))).maxAge).toBe('max-age=60');
      expect((await after(good, built([item('boards', 2, 5)], { yc: 'timeout' }, 0))).maxAge).toBe('max-age=300');
    });

    it('drops rows past the window from the copy that stands in for everything', async () => {
      const old = built([item('hn', 1, 7 * 24 * 60 - 30), item('hn', 2, 90)], {}, 60);
      const { served } = await after(old, built([], { hn: 'timeout', yc: 'timeout', boards: 'stale' }, -60));
      expect(served).toMatchObject({ stale: true, generated: at(60) });
      expect(served.items.map((i) => i.id)).toEqual(['hn:2']);
      expect(served.sources.map((x) => x.count)).toEqual([1, 0, 0]);
    });
  });

  it('keys entries on the request origin', async () => {
    const { cache, store } = memoryCache();
    await serve(cache, body([null, null, null]), 'https://jobs.example.org');
    expect(store.size).toBe(2);
    expect([...store.keys()].every((k) => k.startsWith('https://jobs.example.org/'))).toBe(true);
  });
});

describe('the real sources behind the cache', () => {
  const upstream = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('author_whoishiring')) return Response.json(fixture('hn-threads.json'));
    if (url.includes('story_')) return Response.json(fixture('hn-comments.json'));
    if (url.includes('tags=job')) return Response.json(fixture('yc-jobs.json'));
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  const outage = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;

  async function snapshots(): Promise<Deps['kv']> {
    const json: Record<string, unknown> = { ashby: fixture('ashby.json'), greenhouse: fixture('greenhouse.json'), lever: fixture('lever.json') };
    const boards = await buildSnapshot(META.boards as Board[], async (b) => json[b.platform], NOW);
    const [thread] = pickThreads(fixture('hn-threads.json'));
    const values: Record<string, unknown> = {
      [SNAPSHOT_KEY]: boards.snapshot,
      [BASELINE_KEY]: buildBaseline(thread!, topLevelComments(fixture('hn-comments.json'), META.thread.id), NOW),
    };
    return { get: (async (key: string) => values[key] ?? null) as never };
  }

  async function serveLive(cache: PostsCache, fetchFn: typeof fetch, kv: Deps['kv']): Promise<PostsBody> {
    const pending: Promise<unknown>[] = [];
    const served = await cachedPosts(cache, ORIGIN, () => buildPosts(ADAPTERS, { fetch: fetchFn, now: NOW, userAgent: 'test', kv }), (p) => void pending.push(p));
    await Promise.all(pending);
    return served;
  }

  it('serves last-good marked stale when every source fails', async () => {
    const { cache, store } = memoryCache();
    const good = await serveLive(cache, upstream, await snapshots());
    expect(good.sources.map((s) => s.ok)).toEqual([true, true, true]);
    expect(good.items.length).toBeGreaterThan(0);
    store.delete(`${ORIGIN}/__cache/posts/fresh`);
    const down = await serveLive(cache, outage, undefined);
    expect(down.stale).toBe(true);
    expect(down.items).toEqual(good.items);
    expect(down.sources.map((s) => [s.id, s.error])).toEqual([
      ['hn', '503'],
      ['yc', '503'],
      ['boards', 'no kv'],
    ]);
  });

  it('serves the failed build when every source fails and there is no last-good', async () => {
    const down = await serveLive(memoryCache().cache, outage, undefined);
    expect(down.stale).toBe(false);
    expect(down.sources.every((s) => !s.ok)).toBe(true);
  });
});
