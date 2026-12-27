import { describe, expect, it } from 'vitest';
import { apiUrl, jobUrl, parseBoard } from '../src/boards/ats.ts';
import { BOARDS_MAX, BOARDS_PER_POSTING, discover, extractBoards, isValidSlug, type Board } from '../src/boards/discover.ts';
import { buildSnapshot, parseSnapshot, ROWS_MAX, ROWS_PER_BOARD, SNAPSHOT_KEY } from '../src/boards/snapshot.ts';
import { select } from '../src/select.ts';
import { boards as boardsAdapter } from '../src/sources/boards.ts';
import { topLevelComments } from '../src/sources/hn.ts';
import { SourceError, type Deps } from '../src/types.ts';
import { candidate, fixture, META, minutesAgo, NOW } from './helpers.ts';

const UUID = '0fbdba93-57e9-4833-bdc4-aee539ecda14';
const board = (platform: Board['platform']): Board => META.boards.find((b) => b.platform === platform)!;

/** A posting `minute` minutes into the month, linking Lever boards. */
const posting = (minute: number, company: string, slugs: string[]) => ({
  id: String(minute),
  created_at: new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString(),
  html: `${company} | Engineer | REMOTE<p>${slugs.map((s) => `https:&#x2F;&#x2F;jobs.lever.co&#x2F;${s}`).join(' ')}`,
});

const leverBoards = (n: number, prefix = 's'): Board[] => Array.from({ length: n }, (_, i) => ({ platform: 'lever', slug: `${prefix}${i}`, company: 'C' }));

/** Remote Lever jobs, the newest posted `from` minutes ago. */
const leverJobs = (n: number, from: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${String(i).padStart(8, '0')}${UUID.slice(8)}`,
    text: 'Engineer',
    createdAt: Date.parse(minutesAgo(from + i)),
    workplaceType: 'remote',
  }));

describe('discovery', () => {
  it.each([
    ['ashby', 'Apply: <a href="https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;Acme&#x2F;123">x</a>', 'acme'],
    ['greenhouse', 'https://boards.greenhouse.io/acme/jobs/1', 'acme'],
    ['greenhouse', 'https://job-boards.greenhouse.io/acme', 'acme'],
    ['greenhouse', 'https://boards.greenhouse.io/embed/job_board?for=acme&b=x', 'acme'],
    ['greenhouse', 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1', 'acme'],
    ['lever', 'https://jobs.lever.co/acme-inc/abc', 'acme-inc'],
  ])('finds %s links: %s', (platform, html, slug) => {
    expect(extractBoards(html)).toEqual([{ platform, slug }]);
  });

  it('rejects slugs that do not fit the strict shape', () => {
    expect(isValidSlug('acme%20inc')).toBe(false);
    expect(isValidSlug('-acme')).toBe(false);
    expect(isValidSlug('embed')).toBe(false);
    expect(isValidSlug('a'.repeat(65))).toBe(false);
    expect(extractBoards('https://jobs.ashbyhq.com/Acme%20Inc/1')).toEqual([]);
  });

  it('ignores the shortened link label HN shows next to the real href', () => {
    const html =
      '<a href="https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;averyveryverylongcompanynamehere&#x2F;x" rel="nofollow">https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;averyveryverylongcomp...</a>';
    expect(extractBoards(html)).toEqual([{ platform: 'ashby', slug: 'averyveryverylongcompanynamehere' }]);
  });

  it.each([
    ['Acme', 'acme', 'Acme'],
    ['Acme, Inc.', 'acmeinc', 'Acme, Inc'],
    ['Acme Health', 'acmehealthcorporation', 'Acme Health'],
    ['Acme', 'acme-health', 'Acme'],
    ['Ácme', 'acme', 'Ácme'],
    ['ACME, Inc.', 'acme', 'ACME'],
    ['Acme (YC S20)', 'acme', 'Acme'],
    ['Acme.com', 'acme', 'Acme'],
    ['The Acme Co', 'the-acme', 'The Acme'],
    ['Acme Remote', 'acme', 'Acme'],
    ['🚀 Acme', 'acme', 'Acme'],
  ])('for the name %s and the address %s shows %s', (name, slug, company) => {
    expect(discover([posting(1, name, [slug])])).toEqual([{ platform: 'lever', slug, company }]);
  });

  it.each([
    ['Globex', 'acme'],
    ['Globex Acme', 'acme'],
    ['Globex', 'gl'],
    ['Acmeville', 'acme'],
    ['***', 'acme'],
    ['日本', 'acme'],
    ['日本 Acme', 'acme'],
    ['Acme ⓢⓣⓤ Health', 'acme-health'],
    ['Acme 🅂🅃 Health', 'acme-health'],
    ['Acme \u202eHealth', 'acme-health'],
  ])('shows the address when the name %s does not fit %s', (name, slug) => {
    expect(discover([posting(1, name, [slug])])).toEqual([{ platform: 'lever', slug, company: slug }]);
  });

  it('names the company from the newest posting whose name fits, and dedupes boards', () => {
    const comments = [posting(1, 'Acme', ['acme']), posting(2, 'ACME', ['acme']), posting(3, 'Globex', ['acme'])];
    expect(discover(comments).map((b) => b.company)).toEqual(['ACME']);
    expect(discover([posting(1, 'Globex', ['acme']), posting(2, 'Acme', ['acme'])]).map((b) => b.company)).toEqual(['Acme']);
  });

  it('ignores links in comments that are not postings', () => {
    expect(discover([{ id: '1', created_at: '2026-10-02T00:00:00Z', html: 'I applied via https://jobs.lever.co/acme' }])).toEqual([]);
  });

  it('takes a few boards from one posting', () => {
    const found = discover([posting(1, 'Acme', Array.from({ length: 500 }, (_, i) => `s${i}`))]);
    expect(found).toHaveLength(BOARDS_PER_POSTING);
  });

  it('counts a link and its label once', () => {
    const link = (s: string) => `<a href="https://jobs.lever.co/${s}">https://jobs.lever.co/${s}</a>`;
    const html = `Acme | Engineer | REMOTE<p>${['a', 'b', 'c'].map(link).join(' ')}`;
    expect(discover([{ id: '1', created_at: '2026-10-02T00:00:00Z', html }]).map((b) => b.slug)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the earliest boards when a run finds more than it takes', () => {
    const early = Array.from({ length: 30 }, (_, i) => posting(i, `Early${i}`, [`early${i}`]));
    const late = Array.from({ length: 200 }, (_, i) => posting(100 + i, `Late${i}`, [`late${i}a`, `late${i}b`, `late${i}c`]));
    for (const comments of [[...early, ...late], [...early, ...late].reverse()]) {
      const slugs = discover(comments).map((b) => b.slug);
      expect(slugs).toHaveLength(BOARDS_MAX);
      expect(slugs).toEqual(expect.arrayContaining(early.map((_, i) => `early${i}`)));
    }
  });

  it('discovers boards from the fixture thread', () => {
    const found = discover(topLevelComments(fixture('hn-comments.json'), META.thread.id));
    expect(new Set(found.map((b) => b.platform))).toEqual(new Set(['ashby', 'greenhouse', 'lever']));
  });
});

describe('ATS urls', () => {
  it('builds API urls per platform', () => {
    expect(apiUrl({ platform: 'ashby', slug: 'acme', company: 'Acme' })).toBe('https://api.ashbyhq.com/posting-api/job-board/acme');
    expect(apiUrl({ platform: 'greenhouse', slug: 'acme', company: 'Acme' })).toBe('https://boards-api.greenhouse.io/v1/boards/acme/jobs');
    expect(apiUrl({ platform: 'lever', slug: 'acme', company: 'Acme' })).toBe('https://api.lever.co/v0/postings/acme?mode=json');
  });

  it('builds job urls from validated ids only', () => {
    expect(jobUrl('ashby', 'acme', UUID)).toBe(`https://jobs.ashbyhq.com/acme/${UUID}`);
    expect(jobUrl('greenhouse', 'acme', '4000000001')).toBe('https://job-boards.greenhouse.io/acme/jobs/4000000001');
    expect(jobUrl('lever', 'acme', UUID)).toBe(`https://jobs.lever.co/acme/${UUID}`);
    expect(jobUrl('ashby', 'acme', '../evil')).toBeNull();
    expect(jobUrl('greenhouse', 'acme', '12a')).toBeNull();
    expect(jobUrl('lever', 'acme', 'javascript:alert(1)')).toBeNull();
  });
});

describe('ATS parsers', () => {
  it.each(['ashby', 'greenhouse', 'lever'] as const)('parses the %s fixture', (platform) => {
    const posts = parseBoard(board(platform), fixture(`${platform}.json`));
    expect(posts.length).toBeGreaterThan(0);
    for (const p of posts) {
      expect(p.id.startsWith(`boards:${platform}:${board(platform).slug}:`)).toBe(true);
      expect(p.where).toBe(`${board(platform).company} careers`);
      expect(p.title.startsWith(`${board(platform).company} | `)).toBe(true);
      expect(Number.isFinite(Date.parse(p.posted_at))).toBe(true);
    }
  });

  it('ashby: workplaceType decides over isRemote, which Ashby sets on hybrid roles', () => {
    const json = {
      jobs: [
        { id: UUID, title: 'A', location: 'NYC', publishedAt: '2026-10-01T00:00:00Z', isRemote: true, workplaceType: 'Hybrid' },
        { id: UUID.replace('0', '1'), title: 'B', publishedAt: '2026-10-01T00:00:00Z', isRemote: true, workplaceType: 'Remote' },
        { id: UUID.replace('0', '2'), title: 'C', publishedAt: '2026-10-01T00:00:00Z', isRemote: true },
        { id: UUID.replace('0', '3'), title: 'D', publishedAt: '2026-10-01T00:00:00Z' },
      ],
    };
    expect(parseBoard(board('ashby'), json).map((p) => p.remote)).toEqual([false, true, true, undefined]);
  });

  it('ashby: drops unlisted jobs and jobs with no publish time', () => {
    const json = {
      jobs: [
        { id: UUID, title: 'A', publishedAt: '2026-10-01T00:00:00Z', isListed: false },
        { id: UUID, title: 'B', updatedAt: '2026-10-01T00:00:00Z' },
      ],
    };
    expect(parseBoard(board('ashby'), json)).toEqual([]);
  });

  it('greenhouse: never falls back to updated_at', () => {
    const json = { jobs: [{ id: 1, title: 'A', location: { name: 'Remote' }, updated_at: '2026-10-07T00:00:00Z' }] };
    expect(parseBoard(board('greenhouse'), json)).toEqual([]);
  });

  it('greenhouse: remote is decided by the location text', () => {
    const json = {
      jobs: [
        { id: 1, title: 'Senior Backend Engineer', location: { name: 'Remote-US' }, first_published: minutesAgo(60) },
        { id: 2, title: 'Senior Backend Engineer', location: { name: 'Boston, MA' }, first_published: minutesAgo(60) },
      ],
    };
    const posts = parseBoard(board('greenhouse'), json);
    expect(posts.map((p) => p.remote)).toEqual([true, false]);
    const named = parseBoard({ platform: 'greenhouse', slug: 'remote-people', company: 'remote-people' }, json);
    expect(named.map((p) => p.remote)).toEqual([true, false]);
    const sensing = { jobs: [{ id: 3, title: 'Remote Sensing Engineer', location: { name: 'Boston, MA' }, first_published: minutesAgo(60) }] };
    expect(parseBoard(board('greenhouse'), sensing)[0]?.title).toBe(`${board('greenhouse').company} | Remote Sensing Engineer | Boston, MA`);
    expect(posts[0]?.title).toBe(`${board('greenhouse').company} | Senior Backend Engineer | Remote-US`);
    expect(posts.map((p) => p.id)).toEqual([`boards:greenhouse:${board('greenhouse').slug}:1`, `boards:greenhouse:${board('greenhouse').slug}:2`]);
  });

  it('lever: workplaceType or a remote location mark it remote; createdAt is epoch ms', () => {
    const json = [
      { id: UUID, text: 'A', createdAt: Date.parse('2026-10-01T00:00:00Z'), workplaceType: 'remote', categories: {} },
      { id: UUID, text: 'B', createdAt: Date.parse('2026-10-01T00:00:00Z'), workplaceType: 'unspecified', categories: { location: 'Remote - EU' } },
      { id: UUID, text: 'C', createdAt: Date.parse('2026-10-01T00:00:00Z'), workplaceType: 'onsite', categories: { location: 'Boulder, CO' } },
      { id: UUID, text: 'D', createdAt: 'yesterday' },
    ];
    const posts = parseBoard(board('lever'), json);
    expect(posts.map((p) => p.remote)).toEqual([true, true, false]);
    expect(posts[0]?.posted_at).toBe('2026-10-01T00:00:00.000Z');
  });

  it('labels a remote job whose location only names a place, and leaves the rest as given', () => {
    const at = '2026-10-01T00:00:00Z';
    const ashby = parseBoard(board('ashby'), {
      jobs: [
        { id: UUID, title: 'A', location: 'New York', publishedAt: at, workplaceType: 'Remote' },
        { id: UUID.replace('0', '1'), title: 'B', publishedAt: at, isRemote: true },
        { id: UUID.replace('0', '2'), title: 'C', location: 'Remote, US', publishedAt: at, workplaceType: 'Remote' },
        { id: UUID.replace('0', '3'), title: 'D', location: 'NYC', publishedAt: at, isRemote: true, workplaceType: 'Hybrid' },
      ],
    });
    const company = board('ashby').company;
    expect(ashby.map((p) => p.title)).toEqual([`${company} | A | Remote (New York)`, `${company} | B | Remote`, `${company} | C | Remote, US`, `${company} | D | NYC`]);
    const lever = parseBoard(board('lever'), [{ id: UUID, text: 'A', createdAt: Date.parse(at), workplaceType: 'remote', categories: { location: 'Berlin' } }]);
    expect(lever[0]?.title).toBe(`${board('lever').company} | A | Remote (Berlin)`);
  });

  it('drops jobs whose id cannot build a safe url', () => {
    const json = { jobs: [{ id: 'not-a-uuid', title: 'A', publishedAt: '2026-10-01T00:00:00Z', workplaceType: 'Remote' }] };
    expect(parseBoard(board('ashby'), json)).toEqual([]);
  });

  it.each(['ashby', 'greenhouse', 'lever'] as const)('%s: a wrong response shape is a schema error', (platform) => {
    expect(() => parseBoard(board(platform), platform === 'lever' ? { jobs: [] } : [])).toThrow(SourceError);
  });
});

describe('snapshot', () => {
  const fixtures: Record<string, unknown> = {
    ashby: fixture('ashby.json'),
    greenhouse: fixture('greenhouse.json'),
    lever: fixture('lever.json'),
  };

  it('selects remote roles across boards', async () => {
    const run = await buildSnapshot(META.boards, async (b) => fixtures[b.platform], NOW);
    expect(run.writable).toBe(true);
    expect(run.snapshot.boards_ok).toBe(3);
    expect(run.snapshot.items.length).toBeGreaterThan(0);
    expect(run.snapshot.items.every((i) => i.source === 'boards' && !('body' in i))).toBe(true);
    expect(run.snapshot.generated).toBe(NOW.toISOString());
  });

  it('is writable at exactly half the boards answering', async () => {
    const two = META.boards.slice(0, 2);
    const run = await buildSnapshot(two, async (b) => {
      if (b.platform === 'ashby') throw new SourceError('503');
      return fixtures[b.platform];
    }, NOW);
    expect(run.writable).toBe(true);
    expect(run.failures).toEqual([{ board: two[0], error: '503' }]);
  });

  it('keeps last good: not writable when under half the boards answer', async () => {
    const run = await buildSnapshot(META.boards, async (b) => {
      if (b.platform !== 'lever') throw new SourceError('timeout');
      return fixtures[b.platform];
    }, NOW);
    expect(run.snapshot.boards_ok).toBe(1);
    expect(run.writable).toBe(false);
  });

  it('judges writable on the boards that exist', async () => {
    const run = await buildSnapshot([...leverBoards(30), ...leverBoards(60, 'gone')], async (b) => {
      if (b.slug.startsWith('gone')) throw new SourceError('404');
      return [];
    }, NOW);
    expect(run.writable).toBe(true);
    expect(run.snapshot).toMatchObject({ boards_total: 90, boards_ok: 30 });
  });

  it('is not writable when most boards that exist fail', async () => {
    const run = await buildSnapshot(leverBoards(30), async (b) => {
      if (b.slug !== 's0') throw new SourceError('503');
      return [];
    }, NOW);
    expect(run.writable).toBe(false);
  });

  it('is not writable when no board answers', async () => {
    expect((await buildSnapshot(leverBoards(3), async () => { throw new SourceError('404'); }, NOW)).writable).toBe(false);
  });

  it('leaves room for other boards beside a busy one', async () => {
    const [busy, quiet] = leverBoards(2);
    const { snapshot } = await buildSnapshot([busy!, quiet!], async (b) => (b === busy ? leverJobs(400, 1) : leverJobs(1, 5000)), NOW);
    const from = (b: Board) => snapshot.items.filter((i) => i.id.startsWith(`boards:lever:${b.slug}:`));
    expect(from(busy!)).toHaveLength(ROWS_PER_BOARD);
    expect(from(busy!)[0]?.posted_at).toBe(minutesAgo(1));
    expect(from(quiet!)).toHaveLength(1);
  });

  it('lists every board before any board fills up', async () => {
    const run = await buildSnapshot([...leverBoards(30), ...leverBoards(6, 'busy')], async (b) => (b.slug.startsWith('busy') ? leverJobs(100, 1) : leverJobs(2, 2880)), NOW);
    expect(run.snapshot.items).toHaveLength(ROWS_MAX);
    expect(run.snapshot.items.filter((i) => !i.id.includes(':busy'))).toHaveLength(60);
  });

  it('leaves room for the other sources, newest rows first', async () => {
    const { snapshot } = await buildSnapshot(leverBoards(20), async () => leverJobs(30, 1), NOW);
    expect(snapshot.items).toHaveLength(ROWS_MAX);
    const times = snapshot.items.map((i) => i.posted_at);
    expect(times).toEqual([...times].sort().reverse());
    const hn = Array.from({ length: 50 }, (_, i) => candidate({ id: `hn:${i}`, posted_at: minutesAgo(6000) }));
    const merged = select([...hn, ...snapshot.items.map((i) => ({ ...i, body: '', remote: true }))], NOW);
    expect(merged.filter((i) => i.source === 'hn')).toHaveLength(50);
  });

  it('is not writable with no boards at all', async () => {
    expect((await buildSnapshot([], async () => null, NOW)).writable).toBe(false);
  });

  it('logs a parser bug and labels it internal instead of passing it off as an outage', async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      const run = await buildSnapshot([board('lever')], async () => [null, { get id() { throw new TypeError('bug'); } }], NOW);
      expect(run.failures[0]?.error).toBe('internal');
      expect(errors).toHaveLength(1);
    } finally {
      console.error = original;
    }
  });

  it('counts a board with a malformed response as failed', async () => {
    const run = await buildSnapshot([board('lever')], async () => ({ not: 'a list' }), NOW);
    expect(run.failures[0]?.error).toBe('schema');
  });

  it('respects the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const many = Array.from({ length: 20 }, (_, i) => ({ platform: 'lever' as const, slug: `s${i}`, company: 'C' }));
    await buildSnapshot(many, async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return [];
    }, NOW, 6);
    expect(peak).toBe(6);
  });

  it('builds each link from its id when reading back, whatever the file says', () => {
    const row = (id: string, url: unknown = 'https://jobs.lever.co/other/job') => ({ id, where: 'A careers', title: 'A | x', posted_at: NOW.toISOString(), url });
    const snap = parseSnapshot({
      generated: NOW.toISOString(),
      boards_total: 2,
      boards_ok: 2,
      items: [row(`boards:lever:a:${UUID}`), row(`boards:ashby:a.b:${UUID}`, 'javascript:alert(1)'), row('boards:greenhouse:a_b:42', undefined)],
    });
    expect(snap.items.map((i) => i.url)).toEqual([`https://jobs.lever.co/a/${UUID}`, `https://jobs.ashbyhq.com/a.b/${UUID}`, 'https://job-boards.greenhouse.io/a_b/jobs/42']);
    expect(() => parseSnapshot({ items: [] })).toThrow(SourceError);
  });

  it('carries the place a title ends in, from the board to the page', async () => {
    const job = (id: number, title: string, name?: string) => ({ id, title, first_published: NOW.toISOString(), location: { name } });
    const jobs = [job(1, 'Engineer', ' Remote UK '), job(2, 'Remote Engineer'), job(3, `Remote ${'x'.repeat(200)}`, 'Remote UK')];
    const { snapshot } = await buildSnapshot([{ platform: 'greenhouse', slug: 'acme', company: 'Acme' }], async () => ({ jobs }), NOW);
    const read = parseSnapshot(JSON.parse(JSON.stringify(snapshot))).items;
    expect(read.map((i) => i.place)).toEqual(['Remote UK', undefined, undefined]);
    const served = select(read.map((i) => ({ ...i, body: '', remote: true })), NOW);
    expect(served.map((i) => i.place)).toEqual(['Remote UK', undefined, undefined]);
  });

  it.each(['Remote https://example.org/x', 'Remote (www.example.org)', '\u200b\u200b', '–'])('takes no link text from a place like %j', (name) => {
    const job = { id: 1, title: 'Remote Engineer', first_published: NOW.toISOString(), location: { name } };
    const [item] = select(parseBoard({ platform: 'greenhouse', slug: 'acme', company: 'Acme' }, { jobs: [job] }), NOW);
    expect(item?.title).toContain('Remote Engineer');
    expect(item).not.toHaveProperty('place');
  });

  it('drops a place the title does not end in', () => {
    const row = { id: `boards:lever:a:${UUID}`, where: 'A careers', title: 'A | x | Remote', posted_at: NOW.toISOString(), place: 'Mars' };
    const [item] = parseSnapshot({ generated: NOW.toISOString(), items: [row] }).items;
    expect(select([{ ...item!, body: '', remote: true }], NOW)[0]).not.toHaveProperty('place');
  });

  it.each([
    'hn:3',
    'boards:lever:a',
    'boards:lever:a:1',
    'boards:greenhouse:a:1:2',
    `boards:workday:a:${UUID}`,
    `boards:toString:a:${UUID}`,
    `boards:lever:..:${UUID}`,
    `boards:lever:a/b:${UUID}`,
    `boards:lever:embed:${UUID}`,
  ])('drops a row whose id makes no link: %s', (id) => {
    const items = [{ id, where: 'A careers', title: 'A | x', posted_at: NOW.toISOString(), url: `https://jobs.lever.co/a/${UUID}` }];
    expect(parseSnapshot({ generated: NOW.toISOString(), items }).items).toEqual([]);
  });
});

describe('boards source (KV)', () => {
  const item = {
    id: `boards:lever:a:${UUID}`,
    source: 'boards',
    where: 'A careers',
    title: 'A | Backend | Remote',
    posted_at: minutesAgo(120),
    url: `https://jobs.lever.co/a/${UUID}`,
  };

  function depsWith(snapshot: unknown): Deps {
    return {
      fetch: (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch,
      now: NOW,
      userAgent: 'test',
      signal: new AbortController().signal,
      kv: { get: (async (key: string) => (key === SNAPSHOT_KEY ? snapshot : null)) as never },
    };
  }

  const snapshotAged = (hours: number) => ({ generated: minutesAgo(hours * 60), boards_total: 1, boards_ok: 1, items: [item] });

  it('is ok with a fresh snapshot and reports its generated time', async () => {
    const loaded = await boardsAdapter.load(depsWith(snapshotAged(3)));
    expect(loaded.error).toBeUndefined();
    expect(loaded.posts).toHaveLength(1);
    expect(loaded.fetched_at).toBe(minutesAgo(180));
  });

  it('is stale but keeps items past 9h', async () => {
    const loaded = await boardsAdapter.load(depsWith(snapshotAged(10)));
    expect(loaded.error).toBe('stale');
    expect(loaded.posts).toHaveLength(1);
  });

  it('drops items past 24h', async () => {
    const loaded = await boardsAdapter.load(depsWith(snapshotAged(25)));
    expect(loaded.error).toBe('stale');
    expect(loaded.posts).toEqual([]);
  });

  it('fails when there is no snapshot yet', async () => {
    await expect(boardsAdapter.load(depsWith(null))).rejects.toMatchObject({ code: 'no snapshot' });
  });

  it('fails with schema on a corrupt snapshot', async () => {
    await expect(boardsAdapter.load(depsWith({ generated: 'nope', items: [] }))).rejects.toMatchObject({ code: 'schema' });
  });
});
