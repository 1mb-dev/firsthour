// @ts-check
import { accept, age, allDown, group, isActive, isNew, isRead, loadSeen, loadTheme, matches, nextSeen, parseFilter, parts, rememberSeen, resume, saveSeen, saveTheme, sourceLabel, statusItems, withoutPlace } from './lib.js';

/** @typedef {import('./lib.js').Posts} Posts */

const list = /** @type {HTMLElement} */ (document.getElementById('list'));
const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const updated = /** @type {HTMLElement} */ (document.getElementById('updated'));
const notice = /** @type {HTMLElement} */ (document.getElementById('notice'));
const count = /** @type {HTMLElement} */ (document.getElementById('count'));
const input = /** @type {HTMLInputElement} */ (document.getElementById('q'));

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const time = (/** @type {string} */ iso) => timeFmt.format(new Date(iso));

/** As long as /api/posts is cached: asking sooner returns the same list. */
const REFRESH_MS = 5 * 60_000;

function storage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** @type {import('./lib.js').Seen | null} */
let seen = loadSeen(storage());
/** What was saved when the page was last hidden. @type {import('./lib.js').Seen | null} */
let left = null;
/** @type {Posts | null} */
let posts = null;
/** Ids in the list now, after the filter. @type {string[]} */
let shown = [];
/** Ids listed at any time during this visit. @type {Set<string>} */
const everShown = new Set();
/** Set while the filter is being typed. @type {ReturnType<typeof setTimeout> | undefined} */
let settled;
let loading = false;
/** The running load is a background one the reader has not asked for: a failure keeps the page as it is. */
let quiet = false;
/** The last refresh failed, so the page shows an older list. */
let failed = false;
/** Ids whose row was on screen during this visit. @type {Set<string>} */
const viewed = new Set();
const onScreen = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of links(entry.target)) viewed.add(link.dataset.id ?? '');
      onScreen.unobserve(entry.target);
    }
  },
  { threshold: 0.6 },
);

/** The job links in a row, or in the whole list. A row for one job is itself the link. @param {Element} root */
function links(root) {
  return /** @type {HTMLElement[]} */ ([...(root.matches('[data-id]') ? [root] : []), ...root.querySelectorAll('[data-id]')]);
}

/**
 * @param {string} tag
 * @param {{ class?: string, text?: string, href?: string, target?: string, rel?: string }} [props]
 * @param {(Node | null)[]} [children]
 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  if (node instanceof HTMLAnchorElement) {
    if (props.href !== undefined) node.href = props.href;
    if (props.target !== undefined) node.target = props.target;
    if (props.rel !== undefined) node.rel = props.rel;
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function retryButton() {
  const button = el('button', { class: 'retry', text: 'Retry' });
  button.addEventListener('click', () => void load());
  return button;
}

/** @param {Posts} p */
function renderStatus(p) {
  const when = (/** @type {string} */ iso) => dateTimeFmt.format(new Date(iso));
  const items = statusItems(p, failed, when);
  // A live region: left alone when it would say the same.
  if (status.textContent !== items.map((s) => s.text).join('')) status.replaceChildren(...items.map((s) => el('span', { class: s.warn ? 'warn' : '', text: s.text })));
  // Outside the live region, or every refresh would be read out. An older list is dated by its warning.
  updated.textContent = failed || p.stale ? '' : `Updated ${time(p.generated)}`;
  notice.replaceChildren(
    ...(p.stale ? [el('p', { class: 'banner', text: `Sources are unavailable. Showing the last good copy from ${when(p.generated)}.` })] : []),
  );
}

/** The refreshed page, with the reader's row and keyboard focus where they were. */
function render() {
  if (!posts) return;
  const { scrollX, scrollY } = window;
  const anchor = scrollY > 0 ? links(list).find((node) => node.getBoundingClientRect().bottom > 0) : undefined;
  const top = anchor?.getBoundingClientRect().top ?? 0;
  const active = document.activeElement;
  const focused = active instanceof HTMLElement ? active.dataset.id : undefined;
  const button = active instanceof HTMLButtonElement && list.contains(active);
  renderStatus(posts);
  renderList();
  if (focused) links(list).find((node) => node.dataset.id === focused)?.focus({ preventScroll: true });
  else if (button) list.querySelector('button')?.focus({ preventScroll: true });
  const kept = anchor && links(list).find((node) => node.dataset.id === anchor.dataset.id);
  if (kept) window.scrollBy(0, kept.getBoundingClientRect().top - top);
  else window.scrollTo(scrollX, scrollY);
}

function renderList() {
  if (!posts) return;
  const now = Date.now();
  const filter = parseFilter(input.value);
  const visible = posts.items.filter((item) => matches(item, filter));
  shown = visible.map((item) => item.id);

  const groups = group(visible, now);
  const rows = groups.flatMap((g) => g.rows);
  const total = group(posts.items, now).flatMap((g) => g.rows).length;
  const fresh = rows.filter((items) => items.some((item) => isNew(item, seen))).length;
  const line = el('p', {}, [
    ...(isActive(filter) ? [el('span', { text: `${rows.length} of ${total}` })] : []),
    ...(seen && fresh > 0 ? [el('span', { class: 'new-count', text: `${fresh} new since ${dateTimeFmt.format(new Date(seen.at))}` })] : []),
  ]);
  // A live region, like #status: left alone when it would say the same.
  if (count.textContent !== line.textContent) count.replaceChildren(...line.childNodes);

  if (allDown(posts)) {
    list.replaceChildren(el('p', { class: 'empty', text: 'Every source is unavailable right now.' }), retryButton());
    return;
  }
  if (posts.items.length === 0) {
    list.replaceChildren(el('p', { class: 'empty', text: 'Nothing new in the last 7 days.' }), nextThreadLine(posts));
    return;
  }
  if (visible.length === 0) {
    const clear = el('button', { class: 'retry', text: 'Clear filter' });
    clear.addEventListener('click', () => {
      input.value = '';
      onFilter();
    });
    list.replaceChildren(el('p', { class: 'empty', text: 'No matches.' }), clear);
    return;
  }

  list.replaceChildren(
    ...(groups[0]?.label === 'First hour' ? [] : [nextThreadLine(posts)]),
    ...groups.map((g) =>
      el('section', { class: g.label === 'First hour' ? 'first' : '' }, [
        el('h2', { text: g.label }),
        el(
          'ol',
          {},
          g.rows.map((items) => el('li', {}, [row(items, now)])),
        ),
      ]),
    ),
  );
  onScreen.disconnect();
  for (const node of list.querySelectorAll('.row')) onScreen.observe(node);
}

/** New when any of its jobs is, read when all are. @param {import('./lib.js').Item[]} items newest first @param {number} now */
function row(items, now) {
  const [item] = items;
  if (!item) return null;
  const fresh = items.some((i) => isNew(i, seen));
  const { company, role } = parts(items.length > 1 ? withoutPlace(item) : item);
  const props = { class: ['row', fresh ? 'new' : '', items.every((i) => isRead(i, seen)) ? 'read' : ''].filter(Boolean).join(' ') };
  const cells = [
    el('span', { class: 'age' }, [el('span', { text: age(item.posted_at, now) }), fresh ? el('span', { class: 'mark', text: 'new' }) : null]),
    el('span', { class: 'co', text: company }),
    el('span', { class: 'role', text: role }, items.length > 1 ? items.flatMap((i) => [document.createTextNode('\u00a0· '), jobLink(i, { text: i.place })]) : []),
    el('span', { class: 'src', text: sourceLabel(item) }),
  ];
  return items.length > 1 ? el('div', props, cells) : jobLink(item, props, cells);
}

/** @param {import('./lib.js').Item} item @param {{ class?: string, text?: string }} props @param {(Node | null)[]} [children] */
function jobLink(item, props, children) {
  const a = el('a', { ...props, href: item.url, target: '_blank', rel: 'noopener' }, children);
  a.dataset.id = item.id;
  return a;
}

/** @param {Posts} p */
function nextThreadLine(p) {
  return el('p', { class: 'next', text: `Next Who is hiring thread expected ${dateTimeFmt.format(new Date(p.next_thread))}.` });
}

/** @param {boolean} [background] */
async function load(background = false) {
  if (!background) {
    quiet = false;
    list.setAttribute('aria-busy', 'true');
    list.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
  }
  if (loading) return;
  loading = true;
  quiet = background;
  try {
    const response = await fetch('/api/posts', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout?.(15_000) });
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error(`HTTP ${response.status}`);
    const body = /** @type {Posts} */ (await response.json());
    const next = accept(posts, body, quiet, document.visibilityState === 'hidden');
    if (!next) return;
    if (!settled) remember();
    posts = next;
    failed = false;
    render();
  } catch (error) {
    console.error('firsthour: /api/posts failed', error);
    if (quiet) {
      // Like an answer: a hidden tab refreshes again on coming back.
      if (document.visibilityState === 'hidden') return;
      failed = true;
      render();
    } else {
      posts = null;
      status.replaceChildren();
      updated.textContent = '';
      notice.replaceChildren();
      count.textContent = '';
      list.replaceChildren(el('p', { class: 'empty', text: 'Could not reach firsthour.' }), retryButton());
    }
  } finally {
    loading = false;
    list.removeAttribute('aria-busy');
  }
}

function onFilter() {
  // The list as it stood before the first key.
  if (!settled) remember();
  const url = new URL(location.href);
  if (input.value.trim()) url.searchParams.set('q', input.value);
  else url.searchParams.delete('q');
  history.replaceState(null, '', url);
  renderList();
  // Not on each key: a filter emptied to type another shows every row for a moment.
  clearTimeout(settled);
  settled = setTimeout(() => {
    settled = undefined;
    remember();
  }, 1000);
}

/** A first visit counts what its filter hid, too: none of it is new later. */
function remember() {
  for (const id of seen ? shown : posts?.items.map((item) => item.id) ?? []) everShown.add(id);
}

function markSeen() {
  if (!posts) return;
  remember();
  // Nothing was listed, as in an outage: still a first visit next time.
  if (!seen && everShown.size === 0) return;
  const at = new Date();
  const next = nextSeen(seen, posts.items.map((item) => item.id), everShown, [...viewed].filter((id) => everShown.has(id)));
  saveSeen(storage(), next, at, seen);
  left = rememberSeen(next, at);
}

function comeBack() {
  if (left) seen = resume(seen, left, Date.now());
  void load(true);
}

const themeButtons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-theme-choice]'));

/** @param {import('./lib.js').Theme} theme */
function applyTheme(theme) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const button of themeButtons) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
}

for (const button of themeButtons) {
  button.addEventListener('click', () => {
    const theme = button.dataset.themeChoice;
    if (theme !== 'auto' && theme !== 'light' && theme !== 'dark') return;
    saveTheme(storage(), theme);
    applyTheme(theme);
  });
}
applyTheme(loadTheme(storage()));

input.value = new URL(location.href).searchParams.get('q') ?? '';
input.addEventListener('input', onFilter);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') markSeen();
  else comeBack();
});
window.addEventListener('pagehide', () => {
  // A hidden tab was recorded when it was hidden. Closing it, maybe days later, is not a visit.
  if (document.visibilityState !== 'hidden') markSeen();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) comeBack();
});
setInterval(() => {
  if (document.visibilityState === 'visible') void load(true);
}, REFRESH_MS);
void load();
