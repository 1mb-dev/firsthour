// @ts-check
// Pure page logic. No DOM here, so vitest can test it directly.

/**
 * @typedef {{ id: string, source: 'hn' | 'yc' | 'boards', where: string, title: string, place?: string, posted_at: string, url: string }} Item
 * @typedef {{ id: string, ok: boolean, fetched_at: string, error: string | null, count: number }} Status
 * @typedef {{ generated: string, stale: boolean, sources: Status[], next_thread: string, items: Item[] }} Posts
 * @typedef {{ include: string[], require: string[], exclude: string[] }} Filter any of include, all of require, none of exclude
 * @typedef {{ ids: Set<string>, read: Set<string>, at: string }} Seen ids listed last visit (arrival); read: rows that were on screen
 * @typedef {'auto' | 'light' | 'dark'} Theme
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** @param {string} postedAt @param {number} now */
export function age(postedAt, now) {
  const ms = Math.max(0, now - Date.parse(postedAt));
  if (ms < MINUTE) return 'now';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  return `${Math.floor(ms / DAY)}d`;
}

const GROUPS = [
  { label: 'First hour', max: HOUR },
  { label: 'Last 24 hours', max: DAY },
  { label: 'This week', max: Infinity },
];

/** The item as its role alone, for a row that lists the places itself. @param {Item} item @returns {Item} */
export function withoutPlace(item) {
  return item.place ? { ...item, title: item.title.slice(0, -` | ${item.place}`.length) } : item;
}

/**
 * One row per role: a board's jobs that differ only in place share one, where the newest is.
 * @param {Item[]} items @returns {Item[][]}
 */
function toRows(items) {
  /** @type {{ key: string, items: Item[] }[]} */
  const rows = [];
  for (const item of items) {
    // The id without its job number names the board.
    const key = item.place ? `${item.id.slice(0, item.id.lastIndexOf(':'))}\n${withoutPlace(item).title}` : item.id;
    // Two openings in one place get a row each: links with the same words could not be told apart.
    const row = rows.find((r) => r.key === key && !r.items.some((i) => i.place === item.place));
    if (row) row.items.push(item);
    else rows.push({ key, items: [item] });
  }
  return rows.map((r) => r.items);
}

/**
 * Rows by age, newest first; empty groups are left out.
 * @param {Item[]} items @param {number} now
 */
export function group(items, now) {
  /** @type {{ label: string, items: Item[] }[]} */
  const groups = GROUPS.map((g) => ({ label: g.label, items: [] }));
  for (const item of items) {
    const ms = now - Date.parse(item.posted_at);
    const i = GROUPS.findIndex((g) => ms < g.max);
    groups[i]?.items.push(item);
  }
  return groups.filter((g) => g.items.length > 0).map((g) => ({ label: g.label, rows: toRows(g.items) }));
}

/** @param {string} q @returns {Filter} */
export function parseFilter(q) {
  // A space is enough before a sign, but not before a bare number: "utc -5" is one term. A sign at the end is a term still being typed.
  const terms = q
    .replace(/\s+/g, ' ')
    .split(/,| (?=[-+](?!\d[\d:./+-]*(?:[ ,]|$))(?:\S| ?$))/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const signed = (/** @type {string} */ sign) => terms.filter((t) => t.startsWith(sign)).map((t) => t.slice(1).trim()).filter(Boolean);
  return { include: terms.filter((t) => !/^[-+]/.test(t)), require: signed('+'), exclude: signed('-') };
}

/** @param {Filter} f */
export function isActive(f) {
  return f.include.length > 0 || f.require.length > 0 || f.exclude.length > 0;
}

/**
 * Whole-word match with an optional plural, so `engineer` finds "Engineers" and `go` finds "Go"
 * but not "Google" or "Chicago".
 * @param {string} haystack @param {string} term @param {boolean} [plural]
 */
function hasWord(haystack, term, plural = true) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}${plural ? '(?:s|es)?' : ''}(?![a-z0-9])`).test(haystack);
}

/** Short and long names of the same place. Dots in a typed term are dropped, and "u.s" also finds "U.S.". */
const PLACE_ALIASES = [
  ['us', 'usa', 'u.s', 'u.s.a', 'united states', 'united states of america'],
  ['uk', 'u.k', 'united kingdom', 'great britain'],
  ['uae', 'u.a.e', 'united arab emirates'],
  ['eu', 'e.u', 'european union'],
];

/** @param {string} term */
function placeForms(term) {
  const bare = term.replace(/\./g, '');
  return PLACE_ALIASES.find((forms) => forms.includes(bare));
}

/**
 * Terms match the row's content as shown: company and role. Not the dropped URLs, the unshown `where`,
 * or the source word (`-hn` would also drop "HN jobs").
 * @param {Item} item @param {Filter} f
 */
export function matches(item, f) {
  const { company, role } = parts(item);
  const text = `${company}\n${role}`;
  const haystack = text.toLowerCase();
  const hit = (/** @type {string} */ t) => {
    const forms = placeForms(t);
    if (!forms) return hasWord(haystack, t);
    // No plural for a place: "us" would match "uses". And only a typed "us" matches the pronoun.
    return forms.some((form) => (form === 'us' && t !== 'us' ? /(?:^|[^A-Za-z0-9])US(?![A-Za-z0-9])/.test(text) : hasWord(haystack, form, false)));
  };
  if (f.exclude.some(hit) || !f.require.every(hit)) return false;
  return f.include.length === 0 || f.include.some(hit);
}

const SEEN_KEY = 'firsthour:seen';

/**
 * Null on first visit, unreadable storage, or a corrupt record: then nothing is marked new. A reload soon after is the
 * same visit, so its ticks still count from where that visit started.
 * @param {Pick<Storage, 'getItem'> | undefined} storage @param {number} [now] @returns {Seen | null}
 */
export function loadSeen(storage, now = Date.now()) {
  try {
    const raw = storage?.getItem(SEEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const dated = (/** @type {unknown} */ at) => typeof at === 'string' && Number.isFinite(Date.parse(at));
    if (!Array.isArray(parsed?.ids) || !dated(parsed.at)) return null;
    const strings = (/** @type {unknown[]} */ list) => new Set(/** @type {string[]} */ (list.filter((id) => typeof id === 'string')));
    const ids = strings(parsed.ids);
    // A record from before `read` existed: count everything it listed as read, so nothing jumps back to full ink.
    const read = Array.isArray(parsed.read) ? strings(parsed.read) : new Set(ids);
    const { base } = parsed;
    if (now - Date.parse(parsed.at) < VISIT_GAP_MS && Array.isArray(base?.ids) && dated(base.at)) return { ids: strings(base.ids), read, at: base.at };
    return { ids, read, at: parsed.at };
  } catch {
    return null;
  }
}

/** More than a week of rows. Listed ones come first, so only ids long gone are dropped. */
const REMEMBERED = 1000;

/**
 * The record after this visit. `ids` (arrival): what was listed before plus what this visit showed, so filtered-out
 * items still arrive as new later. `read`: what was read before plus what was on screen now, so rows never scrolled to
 * keep full ink. Rows no longer listed stay in both: a source that was down brings them back.
 * @param {Seen | null} seen @param {string[]} listed newest first @param {Iterable<string>} shown @param {Iterable<string>} viewed
 */
export function nextSeen(seen, listed, shown, viewed) {
  const keep = (/** @type {Iterable<string>} */ now, /** @type {Iterable<string>} */ before) => {
    const known = new Set([...now, ...before]);
    return [...new Set([...listed.filter((id) => known.has(id)), ...known])].slice(0, REMEMBERED);
  };
  return { ids: keep(shown, seen?.ids ?? []), read: keep(viewed, seen?.read ?? []) };
}

/** Away longer than this, and coming back is a new visit. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

/** The saved visit kept in memory, matching what saveSeen wrote. @param {{ ids: string[], read: string[] }} next @param {Date} at @returns {Seen} */
export function rememberSeen(next, at) {
  return { ids: new Set(next.ids), read: new Set(next.read), at: at.toISOString() };
}

/**
 * The baseline on coming back to an open tab. Opening a job hides the page too, so a short absence keeps the marks;
 * a first visit gets a baseline then: all it listed, with nothing dimmed.
 * @param {Seen | null} seen @param {Seen} left @param {number} now @returns {Seen}
 */
export function resume(seen, left, now) {
  if (now - Date.parse(left.at) >= VISIT_GAP_MS) return left;
  return seen ?? { ids: left.ids, read: new Set(), at: left.at };
}

/**
 * `seen`, where this visit's ticks count from, goes along as `base` for a reload.
 * @param {Pick<Storage, 'setItem'> | undefined} storage @param {{ ids: string[], read: string[] }} next @param {Date} at @param {Seen | null} seen
 */
export function saveSeen(storage, next, at, seen) {
  try {
    storage?.setItem(SEEN_KEY, JSON.stringify({ ...next, at: at.toISOString(), ...(seen && { base: { ids: [...seen.ids], at: seen.at } }) }));
  } catch {
    // Private mode or full storage: markers just won't carry over.
  }
}

const THEME_KEY = 'firsthour:theme';

/** @param {Pick<Storage, 'getItem'> | undefined} storage @returns {Theme} */
export function loadTheme(storage) {
  try {
    const theme = storage?.getItem(THEME_KEY);
    return theme === 'light' || theme === 'dark' ? theme : 'auto';
  } catch {
    return 'auto';
  }
}

/** Auto is the absence of a choice, so it clears the key. @param {Pick<Storage, 'setItem' | 'removeItem'> | undefined} storage @param {Theme} theme */
export function saveTheme(storage, theme) {
  try {
    if (theme === 'auto') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, theme);
  } catch {
    // Private mode or full storage: the choice lasts until reload.
  }
}

/** Arrived since the last visit. A first visit has no baseline, so nothing is new. @param {Item} item @param {Seen | null} seen */
export function isNew(item, seen) {
  return seen !== null && !seen.ids.has(item.id);
}

/** On screen during an earlier visit, or before a reload. A first visit has read nothing. @param {Item} item @param {Seen | null} seen */
export function isRead(item, seen) {
  return seen !== null && seen.read.has(item.id);
}

/** A row is new when any of its jobs is, and read when all are. `title` is the item to name it by. @param {Item[]} items @param {Seen | null} seen */
export function rowState(items, seen) {
  const [first] = items;
  return {
    fresh: items.some((item) => isNew(item, seen)),
    read: items.every((item) => isRead(item, seen)),
    title: first && items.length > 1 ? withoutPlace(first) : first,
  };
}

/** @param {Item[]} items @param {number} now @param {Seen | null} seen */
export function countRows(items, now, seen) {
  const rows = group(items, now).flatMap((g) => g.rows);
  return { rows: rows.length, fresh: rows.filter((row) => rowState(row, seen).fresh).length };
}

// A URL or bare `www.` host, with its wrapping parens, the closing one possibly lost to the 160-char title cap.
// A paren that closes surrounding text stays, so "(listed here https://x)" keeps its ")".
const URLISH = /\((?:https?:|www\.)[^\s)]*\)?|\b(?:https?:|www\.)[^\s)]*/gi;
// The cap can also cut a URL before its colon: "(http…", "ww…".
const CUT_URL = /\s*\(?\b(?:h(?:t(?:t(?:ps?)?)?)?|w{1,3})…$/i;
const EDGES = /^[\s,;:·-]+|[\s,;:·-]+$/g;

/**
 * Display split of an untrusted title on the `Company | Role | ...` convention, URLs dropped.
 * HN job stories and titles without a pipe have no company part. Text only: callers render with textContent.
 * @param {Item} item @returns {{ company: string, role: string }}
 */
export function parts(item) {
  const segs = item.title
    .split('|')
    .map((s) => s.replace(URLISH, '').replace(CUT_URL, '').replace(/\s+/g, ' ').replace(/ \)/g, ')').replace(EDGES, ''));
  const kept = segs.filter(Boolean);
  if (kept.length === 0) return { company: '', role: item.title };
  if (item.source === 'yc' || segs.length < 2) return { company: '', role: kept.join(' · ') };
  // Positions hold: a first segment that was only a URL leaves the company empty rather than promoting the role.
  return { company: segs[0] ?? '', role: segs.slice(1).filter(Boolean).join(' · ') };
}

const SOURCES = { hn: 'HN', yc: 'HN jobs', boards: 'board' };

/** @param {Item} item */
export function sourceLabel(item) {
  return SOURCES[item.source] ?? item.source;
}

const NAMES = { hn: 'HN', yc: 'HN jobs', boards: 'Boards' };

/** The error code stays in `/api/posts`. @param {Status} s @param {string} generated @param {(iso: string) => string} when */
function statusText(s, generated, when) {
  const name = NAMES[/** @type {keyof typeof NAMES} */ (s.id)] ?? s.id;
  if (s.ok) return `${name} ok`;
  if (s.error === 'stale') return `${name} stale since ${when(s.fetched_at)}`;
  // It failed, but some rows are listed: earlier ones, or what this fetch did get.
  if (s.count > 0) return `${name} incomplete${s.fetched_at === generated ? '' : `, from ${when(s.fetched_at)}`}`;
  return `${name} unavailable`;
}

/**
 * What the status line says. After a failed refresh the source states are out of date, so none is repeated.
 * @param {Posts} posts @param {boolean} failed @param {(iso: string) => string} when a date and time: any of these can be from another day
 */
export function statusItems(posts, failed, when) {
  if (failed) return [{ text: `Could not refresh.${posts.items.length ? ` Showing the list from ${when(posts.generated)}` : ''}`, warn: true }];
  return posts.sources.map((s) => ({ text: statusText(s, posts.generated, when), warn: !s.ok }));
}

/**
 * The list to show after an answer, or null to leave the page alone: a hidden tab refreshes again on coming back.
 * With every source down and no last good copy, a background refresh keeps the list the reader has.
 * Throws on JSON that is no list: kept, it would break every later refresh.
 * @param {Posts | null} posts @param {Posts} body @param {boolean} background @param {boolean} hidden @returns {Posts | null}
 */
export function accept(posts, body, background, hidden) {
  if (!Array.isArray(body?.items) || !Array.isArray(body?.sources)) throw new Error('not a list');
  if (!background) return body;
  if (hidden) return null;
  return posts?.items.length && allDown(body) ? { ...posts, stale: true, sources: body.sources } : body;
}

/** Why no row is listed: a quiet week, or a source that could not say. @param {Posts} posts */
export function emptyText(posts) {
  return posts.sources.every((s) => s.ok) ? 'No roles from the last 7 days.' : 'No roles listed. Some sources are missing data.';
}

/** @param {Posts} posts */
export function allDown(posts) {
  return posts.sources.length > 0 && posts.sources.every((s) => !s.ok) && posts.items.length === 0;
}
