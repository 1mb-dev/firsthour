import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { accept, age, allDown, countRows, emptyText, group, isActive, isNew, isRead, loadSeen, loadTheme, matches, nextSeen, parseFilter, parts, rememberSeen, resume, rowState, saveSeen, saveTheme, sourceLabel, statusItems, VISIT_GAP_MS, withoutPlace } from '../public/lib.js';

const NOW = Date.parse('2026-10-07T16:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const item = (id: string, postedAgo: number, title = 'Acme | Backend Engineer | Remote', where = 'HN Who is hiring (Oct)') => ({
  id,
  source: 'hn' as const,
  where,
  title,
  posted_at: ago(postedAgo),
  url: `https://news.ycombinator.com/item?id=${id}`,
});

describe('age', () => {
  it.each([
    [10_000, 'now'],
    [12 * MIN, '12m'],
    [3 * 60 * MIN, '3h'],
    [2 * 24 * 60 * MIN, '2d'],
    [-5 * MIN, 'now'],
  ])('%i ms ago -> %s', (ms, label) => {
    expect(age(ago(ms), NOW)).toBe(label);
  });
});

describe('group', () => {
  const ids = (items: Parameters<typeof group>[0]) => group(items, NOW).map((g) => [g.label, g.rows.map((r) => r.map((i) => i.id))]);
  const job = (n: number, place: string, postedAgo = 2 * DAY, { slug = 'acme', role = 'Backend Engineer' } = {}) => ({
    ...item(`boards:greenhouse:${slug}:${n}`, postedAgo, `Acme | ${role} | ${place}`, 'Acme careers'), source: 'boards' as const, place,
  });

  it('splits by the hour and day boundaries and hides empty groups', () => {
    expect(ids([item('a', 59 * MIN), item('b', 60 * MIN), item('c', 3 * DAY)])).toEqual([
      ['First hour', [['a']]],
      ['Last 24 hours', [['b']]],
      ['This week', [['c']]],
    ]);
    expect(ids([item('c', 3 * DAY)])).toEqual([['This week', [['c']]]]);
  });

  it('puts one role in several places on one row, where the newest was', () => {
    const items = [job(1, 'Remote UK'), item('hn', 2 * DAY + 1), job(2, 'Remote Spain', 2 * DAY + 2), job(3, 'Remote Sweden', 2 * DAY + 3)];
    expect(ids(items)).toEqual([['This week', [['boards:greenhouse:acme:1', 'boards:greenhouse:acme:2', 'boards:greenhouse:acme:3'], ['hn']]]]);
  });

  it('keeps apart other roles, other boards, other ages, and rows without a place', () => {
    const plain = { ...job(5, 'Remote UK'), place: undefined };
    const items = [job(1, 'Remote UK', MIN), job(2, 'Remote UK'), job(3, 'Remote UK', 2 * DAY, { role: 'Designer' }), job(4, 'Remote UK', 2 * DAY, { slug: 'other' }), plain, item('a', 2 * DAY), item('b', 2 * DAY)];
    expect(group(items, NOW).flatMap((g) => g.rows.map((r) => r.length))).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it('gives two openings in the same place a row each', () => {
    const items = [job(1, 'Remote UK'), job(2, 'Remote UK'), job(3, 'Remote Spain')];
    expect(group(items, NOW).flatMap((g) => g.rows.map((r) => r.map((i) => i.id.slice(-1))))).toEqual([['1', '3'], ['2']]);
  });

  it('marks a row new when any of its jobs is, and read when all are', () => {
    const two = [job(1, 'Remote UK'), job(2, 'Remote Spain')];
    const [a, b] = two.map((i) => i.id) as [string, string];
    const state = (ids: string[], read: string[]) => { const { fresh, read: r } = rowState(two, { ids: new Set(ids), read: new Set(read), at: ago(DAY) }); return [fresh, r]; };
    expect([state([a, b], [a]), state([a, b], [a, b]), state([a], [a])]).toEqual([[false, false], [false, true], [true, false]]);
    expect(rowState(two, null)).toMatchObject({ fresh: false, read: false, title: { title: 'Acme | Backend Engineer' } });
    expect(rowState(two.slice(0, 1), null).title).toBe(two[0]);
  });

  it('counts rows, not jobs', () => {
    const all = [job(1, 'Remote UK'), job(2, 'Remote Spain'), item('a', 2 * DAY), item('b', 2 * DAY)];
    const seen = { ids: new Set(['a']), read: new Set<string>(), at: ago(DAY) };
    expect(countRows(all, NOW, seen)).toEqual({ rows: 3, fresh: 2 });
    expect(countRows(all, NOW, null)).toEqual({ rows: 3, fresh: 0 });
  });

  it('names a shared role without its place', () => {
    expect(parts(withoutPlace(job(1, 'Remote UK')))).toEqual({ company: 'Acme', role: 'Backend Engineer' });
    expect(withoutPlace(item('a', 0)).title).toBe('Acme | Backend Engineer | Remote');
  });
});

describe('filter', () => {
  it('parses includes and excludes, ignoring blanks and case', () => {
    expect(parseFilter(' Go, backend ,, -Onsite, - ')).toEqual({ include: ['go', 'backend'], require: [], exclude: ['onsite'] });
    expect(parseFilter('Go, + Senior, +')).toEqual({ include: ['go'], require: ['senior'], exclude: [] });
  });

  it.each([
    ['go +senior -onsite', { include: ['go'], require: ['senior'], exclude: ['onsite'] }],
    ['+united states -new york', { include: [], require: ['united states'], exclude: ['new york'] }],
    ['engineer - backend, full-stack, c++', { include: ['engineer - backend', 'full-stack', 'c++'], require: [], exclude: [] }],
    ['utc -5, utc +2', { include: ['utc -5', 'utc +2'], require: [], exclude: [] }],
    ['utc -5/+2', { include: ['utc -5/+2'], require: [], exclude: [] }],
    ['utc -5:30 -onsite', { include: ['utc -5:30'], require: [], exclude: ['onsite'] }],
    ['go -3d +2nd  shift', { include: ['go'], require: ['2nd shift'], exclude: ['3d'] }],
    ['engineer - ', { include: ['engineer'], require: [], exclude: [] }],
    ['engineer -', { include: ['engineer'], require: [], exclude: [] }],
    ['engineer +', { include: ['engineer'], require: [], exclude: [] }],
  ])('starts a new term at a + or - that follows a space: %s', (q, expected) => {
    expect(parseFilter(q)).toEqual(expected);
  });

  it('takes a huge paste of spaces in stride', () => {
    const start = performance.now();
    parseFilter(`go${' '.repeat(50_000)}x`);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('needs every + term, and any of the plain ones', () => {
    const senior = item('1', 0, 'Acme | Senior Go Engineer | Remote (US)');
    const f = (q: string) => matches(senior, parseFilter(q));
    expect([f('+senior'), f('+senior, +us'), f('+senior, go, rust'), f('+united states')]).toEqual([true, true, true, true]);
    expect([f('+senior, +rust'), f('go, +rust'), f('+senior, rust'), f('+senior, -us')]).toEqual([false, false, false, false]);
    expect([isActive(parseFilter('+senior')), isActive(parseFilter('+'))]).toEqual([true, false]);
  });

  it('matches whole words in company or role, any include, no exclude', () => {
    const f = parseFilter('go, rust, -onsite');
    expect(matches(item('1', 0, 'Acme | Go Engineer | Remote'), f)).toBe(true);
    expect(matches(item('2', 0, 'Acme | Google Ads | Remote'), f)).toBe(false);
    expect(matches(item('3', 0, 'Acme | Engineer | Chicago'), f)).toBe(false);
    expect(matches(item('4', 0, 'Acme | Rust | Remote or onsite'), f)).toBe(false);
  });

  it('never matches text a row does not show: URLs, where, or the source word', () => {
    const board = { ...item('1', 0, 'Acme | Engineer | Remote', 'Acme careers'), source: 'boards' as const };
    expect(matches(board, parseFilter('board'))).toBe(false);
    expect(matches(board, parseFilter('careers'))).toBe(false);
    expect(matches(item('2', 0), parseFilter('-hiring'))).toBe(true);
    expect(matches(item('3', 0, 'Acme | Engineer | Remote | https://jobs.lever.co/acme'), parseFilter('-lever'))).toBe(true);
    const story = { ...item('4', 0, 'Acme (YC W22) is hiring a backend engineer', 'HN jobs'), source: 'yc' as const };
    expect(matches(story, parseFilter('-hn'))).toBe(true);
  });

  it('accepts a plural', () => {
    expect(matches(item('1', 0, 'Globex | Sr/Staff Software Engineers | REMOTE'), parseFilter('engineer'))).toBe(true);
    expect(matches(item('2', 0, 'Acme | Engineering Manager | REMOTE'), parseFilter('engineer'))).toBe(false);
  });

  it('handles terms with symbols', () => {
    expect(matches(item('1', 0, 'Acme | C++ Engineer | Remote'), parseFilter('c++'))).toBe(true);
    expect(matches(item('2', 0, 'Acme | Node.js | Remote'), parseFilter('node.js'))).toBe(true);
  });

  it('treats common place names and their short forms as the same', () => {
    const us = item('1', 0, 'Acme | Engineer | Remote (United States)');
    const usShort = item('2', 0, 'Acme | Engineer | Remote (US)');
    const uk = item('3', 0, 'Acme | Engineer | London, United Kingdom');
    const ukShort = item('4', 0, 'Acme | Engineer | London, UK');
    expect(matches(us, parseFilter('us'))).toBe(true);
    expect(matches(usShort, parseFilter('usa'))).toBe(true);
    expect(matches(usShort, parseFilter('united states'))).toBe(true);
    expect(matches(us, parseFilter('-us'))).toBe(false);
    expect(matches(usShort, parseFilter('-us'))).toBe(false);
    expect(matches(uk, parseFilter('-uk'))).toBe(false);
    expect(matches(ukShort, parseFilter('-uk'))).toBe(false);
    expect(matches(ukShort, parseFilter('united kingdom'))).toBe(true);
    expect(matches(uk, parseFilter('uk'))).toBe(true);
    expect(matches(item('5', 0, 'Acme | Engineer | Remote (U.S.)'), parseFilter('united states'))).toBe(true);
    expect(matches(item('6', 0, 'Acme | Engineer | Remote (U.S)'), parseFilter('us'))).toBe(true);
    expect(matches(item('7', 0, 'Acme | Engineer | Remote (U.S.A)'), parseFilter('united states'))).toBe(true);
    expect(matches(item('8', 0, 'Acme | Engineer | London (U.K.)'), parseFilter('-uk'))).toBe(false);
    expect(matches(item('9', 0, 'Acme | Engineer | Remote (UAE)'), parseFilter('united arab emirates'))).toBe(true);
    expect(matches(item('10', 0, 'Acme | User Researcher | Remote'), parseFilter('us'))).toBe(false);
  });

  it('does not take other words or places for a short form', () => {
    const uses = item('1', 0, 'Acme | Engineer, uses Rust | Remote (Spain)');
    for (const term of ['us', 'usa', 'united states']) {
      expect(matches(uses, parseFilter(term))).toBe(false);
      expect(matches(uses, parseFilter(`-${term}`))).toBe(true);
    }
    expect(matches(item('2', 0, 'Acme | Engineer | Remote (Latin America)'), parseFilter('-us'))).toBe(true);
    expect(matches(item('3', 0, 'Acme | Engineer | Vancouver, British Columbia'), parseFilter('-uk'))).toBe(true);
    expect(matches(item('4', 0, 'Acme | Engineer | Remote (Ukraine)'), parseFilter('uk'))).toBe(false);
    const pronoun = item('5', 0, 'Acme | Join us | Remote (Spain), $150k USD');
    for (const term of ['usa', 'united states']) {
      expect(matches(pronoun, parseFilter(term))).toBe(false);
      expect(matches(pronoun, parseFilter(`-${term}`))).toBe(true);
    }
  });

  it('knows the EU and Great Britain by both names', () => {
    expect(matches(item('1', 0, 'Acme | Engineer | Remote (EU)'), parseFilter('european union'))).toBe(true);
    expect(matches(item('2', 0, 'Acme | Engineer | Remote (European Union)'), parseFilter('-eu'))).toBe(false);
    expect(matches(item('3', 0, 'Acme | Engineer | Great Britain'), parseFilter('uk'))).toBe(true);
  });

  it('an empty filter matches everything', () => {
    expect(matches(item('1', 0), parseFilter(''))).toBe(true);
  });
});

describe('new since last visit', () => {
  function memory(initial?: string) {
    const data = new Map<string, string>(initial ? [['firsthour:seen', initial]] : []);
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  }

  it('marks nothing new and nothing read on a first visit', () => {
    const seen = loadSeen(memory());
    expect(seen).toBeNull();
    expect(isNew(item('a', 0), seen)).toBe(false);
    expect(isRead(item('a', 0), seen)).toBe(false);
  });

  it('keeps arrival and reading apart: listed but never on screen is neither new nor read', () => {
    const seen = loadSeen(memory(JSON.stringify({ ids: ['listed', 'read'], read: ['read'], at: ago(60 * MIN) })));
    expect([isNew(item('listed', 0), seen), isRead(item('listed', 0), seen)]).toEqual([false, false]);
    expect([isNew(item('read', 0), seen), isRead(item('read', 0), seen)]).toEqual([false, true]);
    expect([isNew(item('arrived', 0), seen), isRead(item('arrived', 0), seen)]).toEqual([true, false]);
  });

  it('reads a record from before `read` existed as all read', () => {
    const seen = loadSeen(memory(JSON.stringify({ ids: ['a'], at: ago(60 * MIN) })));
    expect(isRead(item('a', 0), seen)).toBe(true);
    expect(isRead(item('b', 0), seen)).toBe(false);
  });

  it('marks unseen ids new on a return visit', () => {
    const seen = loadSeen(memory(JSON.stringify({ ids: ['a'], at: ago(60 * MIN) })));
    expect(isNew(item('a', 0), seen)).toBe(false);
    expect(isNew(item('b', 0), seen)).toBe(true);
  });

  it('treats corrupt or throwing storage as a first visit', () => {
    expect(loadSeen(memory('{nope'))).toBeNull();
    expect(loadSeen(memory(JSON.stringify({ ids: 'a' })))).toBeNull();
    expect(loadSeen(memory(JSON.stringify({ ids: ['a'], at: 'junk' })))).toBeNull();
    expect(loadSeen({ getItem: () => { throw new Error('denied'); } })).toBeNull();
    expect(loadSeen(undefined)).toBeNull();
  });

  it('keeps filtered-out items unseen, and rows never on screen unread', () => {
    const seen = { ids: new Set(['old']), read: new Set(['old']), at: ago(MIN) };
    const next = nextSeen(seen, ['new', 'below', 'hidden', 'old'], ['new', 'below'], ['new']);
    expect(next).toEqual({ ids: ['new', 'below', 'old'], read: ['new', 'old'] });
  });

  it('remembers rows that an outage took off the list, from this visit and earlier ones', () => {
    const seen = { ids: new Set(['a', 'gone']), read: new Set(['gone']), at: ago(MIN) };
    const next = nextSeen(seen, ['a'], ['a', 'gone-since'], ['gone-since']);
    expect(next.ids).toEqual(['a', 'gone-since', 'gone']);
    expect(next.read).toEqual(['gone-since', 'gone']);
  });

  it('remembers 1000 ids, and drops the ones no longer listed first', () => {
    const earlier = Array.from({ length: 1200 }, (_, i) => `e${i}`);
    const next = nextSeen({ ids: new Set(earlier), read: new Set(earlier), at: ago(MIN) }, ['new', 'e1199'], ['new'], ['new']);
    for (const list of [next.ids, next.read]) {
      expect(list).toHaveLength(1000);
      expect(list.slice(0, 3)).toEqual(['new', 'e1199', 'e0']);
    }
  });

  describe('reloading', () => {
    const start = { ids: new Set(['a']), read: new Set<string>(), at: ago(26 * 60 * MIN) };
    const reload = (seen: ReturnType<typeof loadSeen>, ids: string[], at: number, again: number) => {
      const store = memory();
      saveSeen(store, nextSeen(seen, ids, ids, ids), new Date(at), seen);
      return loadSeen(store, again);
    };

    it('keeps the ticks of the visit, twice over, and dims what was read', () => {
      const once = reload(start, ['b', 'a'], NOW, NOW + 5 * MIN);
      const twice = reload(once, ['c', 'b', 'a'], NOW + 10 * MIN, NOW + 15 * MIN);
      expect([isNew(item('a', 0), twice), isNew(item('b', 0), twice), isNew(item('c', 0), twice)]).toEqual([false, true, true]);
      expect(twice?.at).toBe(start.at);
      expect(isRead(item('b', 0), twice)).toBe(true);
    });

    it('starts a new visit after half an hour away', () => {
      const seen = reload(start, ['b', 'a'], NOW, NOW + VISIT_GAP_MS);
      expect([isNew(item('b', 0), seen), seen?.at]).toEqual([false, new Date(NOW).toISOString()]);
    });

    it('measures a first visit from what it listed', () => {
      const seen = reload(null, ['a'], NOW, NOW + 5 * MIN);
      expect([isNew(item('a', 0), seen), isNew(item('b', 0), seen)]).toEqual([false, true]);
    });

    it.each([{ ids: 'x', at: ago(MIN) }, { ids: ['x'] }, { ids: ['x'], at: 'junk' }])('ignores a damaged starting point: %o', (base) => {
      const seen = loadSeen(memory(JSON.stringify({ ids: ['a'], read: [], at: ago(MIN), base })), NOW);
      expect([isNew(item('a', 0), seen), seen?.at]).toEqual([false, ago(MIN)]);
    });
  });

  describe('coming back to an open tab', () => {
    const before = { ids: new Set(['a']), read: new Set<string>(), at: ago(26 * 60 * 60 * 1000) };
    const left = rememberSeen(nextSeen(before, ['a', 'b'], ['a', 'b'], ['a', 'b']), new Date(NOW));

    it('keeps the marks after a short absence, as when a job was opened', () => {
      const seen = resume(before, left, NOW + VISIT_GAP_MS - 1);
      expect([isNew(item('a', 0), seen), isNew(item('b', 0), seen), isNew(item('c', 0), seen)]).toEqual([false, true, true]);
      expect(isRead(item('b', 0), seen)).toBe(false);
    });

    it('starts a new visit after a long one', () => {
      const seen = resume(before, left, NOW + VISIT_GAP_MS);
      expect([isNew(item('b', 0), seen), isNew(item('c', 0), seen)]).toEqual([false, true]);
      expect(isRead(item('b', 0), seen)).toBe(true);
    });

    it('gives a first visit a baseline, with nothing dimmed', () => {
      const seen = resume(null, left, NOW + 1);
      expect([isNew(item('b', 0), seen), isNew(item('c', 0), seen)]).toEqual([false, true]);
      expect(isRead(item('b', 0), seen)).toBe(false);
    });

    it('ends a visit after half an hour', () => {
      expect(VISIT_GAP_MS).toBe(30 * 60_000);
    });
  });

  it('round-trips through storage and survives a throwing setItem', () => {
    const store = memory();
    saveSeen(store, { ids: ['a', 'b'], read: ['a'] }, new Date(NOW), null);
    const loaded = loadSeen(store);
    expect([loaded?.ids.has('b'), loaded?.read.has('a'), loaded?.read.has('b')]).toEqual([true, true, false]);
    expect(() => saveSeen({ setItem: () => { throw new Error('full'); } }, { ids: ['a'], read: [] }, new Date(NOW), null)).not.toThrow();
  });
});

describe('status', () => {
  const when = (iso: string) => iso.slice(0, 16);
  const at = '2026-10-07T14:02:00Z';
  const source = (id: string, error: string | null = null, count = 0) => ({ id, ok: error === null, error, count, fetched_at: at });
  const posts = (sources: ReturnType<typeof source>[], items = [item('a', 0)]) => ({ generated: '2026-10-07T15:30:00Z', stale: false, next_thread: '', sources, items });

  it.each([
    [source('hn', null, 3), { text: 'HN ok', warn: false }],
    [source('yc', '429'), { text: 'HN jobs unavailable', warn: true }],
    [source('hn', 'timeout', 3), { text: 'HN incomplete, from 2026-10-07T14:02', warn: true }],
    [source('hn', 'stale', 3), { text: 'HN stale since 2026-10-07T14:02', warn: true }],
    [source('boards', 'stale'), { text: 'Boards stale since 2026-10-07T14:02', warn: true }],
  ])('%o -> %o', (s, expected) => {
    expect(statusItems(posts([s]), false, when)).toEqual([expected]);
  });

  it('says only that a refresh failed, never that a source is ok', () => {
    expect(statusItems(posts([source('hn'), source('yc')]), true, when)).toEqual([
      { text: 'Could not refresh. Showing the list from 2026-10-07T15:30', warn: true },
    ]);
  });

  it('gives no date to rows fetched just now, or the line would change on every refresh', () => {
    const p = posts([source('hn', 'truncated', 3)]);
    expect(statusItems({ ...p, generated: at }, false, when)).toEqual([{ text: 'HN incomplete', warn: true }]);
  });

  it('points to no list when a refresh failed and none is shown', () => {
    expect(statusItems(posts([source('hn', '503')], []), true, when)).toEqual([{ text: 'Could not refresh.', warn: true }]);
  });

  describe('accept', () => {
    const had = posts([source('hn', null, 1)]);
    const next = { ...posts([source('hn', null, 1)], [item('b', 0)]), generated: '2026-10-07T15:35:00Z' };
    const down = { ...posts([source('hn', '503')], []), generated: '2026-10-07T15:35:00Z' };

    it('takes the new list', () => {
      expect(accept(had, next, true, false)).toBe(next);
      expect(accept(null, next, false, true)).toBe(next);
    });

    it('refuses JSON that is no list', () => {
      const error = { status: 503, error_code: 1102 } as unknown as typeof next;
      for (const background of [true, false]) expect(() => accept(null, error, background, false)).toThrow('not a list');
    });

    it('leaves a hidden tab alone when it refreshed by itself', () => {
      expect(accept(had, next, true, true)).toBeNull();
    });

    it('keeps the list, and its time, when a background refresh finds every source down', () => {
      expect(accept(had, down, true, false)).toEqual({ ...had, stale: true, sources: down.sources });
    });

    it('shows the outage when there is no list to keep, or the reader asked', () => {
      expect(accept(null, down, true, false)).toBe(down);
      expect(accept({ ...had, items: [] }, down, true, false)).toBe(down);
      expect(accept(had, down, false, false)).toBe(down);
    });
  });

  it('blames an empty list on the week only when every source answered in full', () => {
    expect(emptyText(posts([source('hn'), source('boards')], []))).toBe('No roles from the last 7 days.');
    expect(emptyText(posts([source('hn'), source('boards', 'stale')], []))).toBe('No roles listed. Some sources are missing data.');
  });

  it('allDown only when every source failed and nothing is left to show', () => {
    const down = { id: 'hn', ok: false, fetched_at: '', error: '503', count: 0 };
    const base = { generated: '', stale: false, next_thread: '', sources: [down], items: [] };
    expect(allDown(base)).toBe(true);
    expect(allDown({ ...base, items: [item('a', 0)] })).toBe(false);
    expect(allDown({ ...base, sources: [{ ...down, ok: true }] })).toBe(false);
  });
});

describe('parts', () => {
  const hn = (title: string, source: 'hn' | 'yc' | 'boards' = 'hn') => ({ ...item('x', MIN, title), source });
  it.each([
    ['Acme | Backend Engineer | Remote', { company: 'Acme', role: 'Backend Engineer · Remote' }],
    ['Acme|Backend Engineer|REMOTE (US)', { company: 'Acme', role: 'Backend Engineer · REMOTE (US)' }],
    ['Acme | https://acme.example/jobs | REMOTE (US) | Full Time', { company: 'Acme', role: 'REMOTE (US) · Full Time' }],
    ['Acme (https://acme.example) | Go Engineer', { company: 'Acme', role: 'Go Engineer' }],
    ['Acme | www.acme.example | Remote', { company: 'Acme', role: 'Remote' }],
    ['Acme | Staff Engineer | Remote | https:…', { company: 'Acme', role: 'Staff Engineer · Remote' }],
    ['Acme | Staff Engineer | Remote (https://acme.example/careers/staff-eng…', { company: 'Acme', role: 'Staff Engineer · Remote' }],
    ['Acme | Engineer | REMOTE (http…', { company: 'Acme', role: 'Engineer · REMOTE' }],
    ['Acme | Engineer | REMOTE ww…', { company: 'Acme', role: 'Engineer · REMOTE' }],
    ['Acme | Engineer | Hybrid…', { company: 'Acme', role: 'Engineer · Hybrid…' }],
    ['www.acme.io | Senior Go Engineer | Remote', { company: '', role: 'Senior Go Engineer · Remote' }],
    ['Acme | Node.js Engineer | Remote', { company: 'Acme', role: 'Node.js Engineer · Remote' }],
    ['Acme | REMOTE in select countries (listed here https://wiki.example/p/a_9) | $181K', { company: 'Acme', role: 'REMOTE in select countries (listed here) · $181K' }],
    ['Software Engineer — Remote — US Only', { company: '', role: 'Software Engineer — Remote — US Only' }],
  ])('%s', (title, expected) => {
    expect(parts(hn(title))).toEqual(expected);
  });

  it('gives HN job stories no company part', () => {
    expect(parts(hn('Acme (YC W22) | is hiring a backend engineer', 'yc'))).toEqual({ company: '', role: 'Acme (YC W22) · is hiring a backend engineer' });
  });

  it('keeps the raw title when nothing but URLs is left', () => {
    expect(parts(hn('https://acme.example'))).toEqual({ company: '', role: 'https://acme.example' });
  });
});

describe('sourceLabel', () => {
  it.each([
    ['hn', 'HN'],
    ['yc', 'HN jobs'],
    ['boards', 'board'],
  ] as const)('%s -> %s', (source, label) => {
    expect(sourceLabel({ ...item('x', MIN), source })).toBe(label);
  });
});

describe('theme', () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
  };
  const broken = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
    removeItem: () => {
      throw new Error('denied');
    },
  };

  it('round-trips a choice; auto clears it', () => {
    const storage = memory();
    expect(loadTheme(storage)).toBe('auto');
    saveTheme(storage, 'dark');
    expect(loadTheme(storage)).toBe('dark');
    saveTheme(storage, 'auto');
    expect(storage.getItem('firsthour:theme')).toBeNull();
    expect(loadTheme(storage)).toBe('auto');
  });

  it('falls back to auto on blocked storage or an unknown value', () => {
    expect(loadTheme(broken)).toBe('auto');
    expect(() => saveTheme(broken, 'light')).not.toThrow();
    expect(loadTheme(undefined)).toBe('auto');
    const storage = memory();
    storage.setItem('firsthour:theme', 'sepia');
    expect(loadTheme(storage)).toBe('auto');
  });

  // theme.js is a classic script (it must run before first paint), so it cannot import lib.js.
  it('theme.js applies what saveTheme stored, and nothing else', () => {
    const source = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');
    const run = (storage: unknown) => {
      const documentElement = { dataset: {} as Record<string, string> };
      new Function('localStorage', 'document', source)(storage, { documentElement });
      return documentElement.dataset.theme;
    };
    for (const theme of ['light', 'dark'] as const) {
      const storage = memory();
      saveTheme(storage, theme);
      expect(run(storage)).toBe(theme);
    }
    const storage = memory();
    storage.setItem('firsthour:theme', 'sepia');
    expect(run(storage)).toBeUndefined();
    expect(run(broken)).toBeUndefined();
  });
});
