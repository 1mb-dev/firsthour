import { allFailed, withLastGood, type PostsBody } from './posts.ts';

export const FRESH_TTL_S = 300;
/** After hn could not be reached. Only then: a rebuild can parse a whole new thread, which is costly. */
const RETRY_TTL_S = 60;
export const LAST_GOOD_TTL_S = 24 * 60 * 60;

/** The source never answered. Boards are left out: they come from KV, and rows past their age are dropped on purpose. */
const UNREACHED = /^(?:timeout|network|429|5\d\d)$/;

/** The slice of the Cache API used here. */
export type PostsCache = Pick<Cache, 'match' | 'put'>;

function entry(body: PostsBody, ttlSeconds: number): Response {
  return Response.json(body, { headers: { 'cache-control': `max-age=${ttlSeconds}` } });
}

/**
 * Fresh for five minutes, then rebuilt. A live source that could not be reached keeps its last good
 * rows. A rebuild with no data at all is never cached: it serves the last good body marked stale, or
 * itself when there is none.
 */
export async function cachedPosts(
  cache: PostsCache,
  origin: string,
  build: () => Promise<PostsBody>,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<PostsBody> {
  // Keyed on the request's origin: self-hosted copies run on their own domains.
  const freshKey = `${origin}/__cache/posts/fresh`;
  const lastGoodKey = `${origin}/__cache/posts/last-good`;
  const hit = await cache.match(freshKey);
  if (hit) return (await hit.json()) as PostsBody;

  const body = await build();
  const readLastGood = async () => (await (await cache.match(lastGoodKey))?.json()) as PostsBody | undefined;
  if (allFailed(body)) {
    const lastGood = await readLastGood();
    if (!lastGood) return body;
    const { sources, items } = withLastGood({ ...body, items: [] }, lastGood, body.sources.map((s) => s.id));
    return { ...lastGood, stale: true, sources, items };
  }

  const unreached = body.sources.filter((s) => s.id !== 'boards' && UNREACHED.test(s.error ?? '')).map((s) => s.id);
  const lastGood = unreached.length ? await readLastGood() : undefined;
  const served = lastGood ? withLastGood(body, lastGood, unreached) : body;
  const writes = [cache.put(freshKey, entry(served, unreached.includes('hn') ? RETRY_TTL_S : FRESH_TTL_S))];
  // Last-good stands in during an outage, so only a complete build may replace it.
  if (body.sources.every((s) => s.ok)) writes.push(cache.put(lastGoodKey, entry(body, LAST_GOOD_TTL_S)));
  waitUntil(Promise.all(writes));
  return served;
}
