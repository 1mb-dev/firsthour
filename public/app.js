// @ts-check
import { accept, age, allDown, countRows, emptyText, group, isActive, isNew, loadSeen, loadTheme, matches, nextSeen, parseFilter, parts, rememberSeen, resume, rowState, saveSeen, saveTheme, sourceLabel, statusItems } from './lib.js';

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
      const id = entry.target instanceof HTMLElement ? entry.target.dataset.id : undefined;
      if (!entry.isIntersecting || !id) continue;
      viewed.add(id);
      onScreen.unobserve(entry.target);
    }
  },
  { threshold: 0.6 },
);

/** Every job's link. A row for one job is itself the link; a shared row holds several. */
function links() {
  return /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('[data-id]'));
}

/**
 * @param {string} tag
 * @param {{ class?: string, text?: string, label?: string, href?: string, target?: string, rel?: string }} [props]
 * @param {(Node | null)[]} [children]
 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.label !== undefined) node.setAttribute('aria-label', props.label);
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
  const anchor = scrollY > 0 ? [...links()].find((node) => node.getBoundingClientRect().bottom > 0) : undefined;
  // The row, not the link: a link sits lower once its row is shared.
  const rowTop = (/** @type {HTMLElement} */ link) => link.closest('.row')?.getBoundingClientRect().top ?? 0;
  const top = anchor ? rowTop(anchor) : 0;
  const active = document.activeElement;
  const focused = active instanceof HTMLElement ? active.dataset.id : undefined;
  const button = active instanceof HTMLButtonElement && list.contains(active);
  renderStatus(posts);
  renderList();
  if (focused) [...links()].find((node) => node.dataset.id === focused)?.focus({ preventScroll: true });
  else if (button) list.querySelector('button')?.focus({ preventScroll: true });
  const kept = anchor && [...links()].find((node) => node.dataset.id === anchor.dataset.id);
  if (kept) window.scrollBy(0, rowTop(kept) - top);
  else window.scrollTo(scrollX, scrollY);
}

function renderList() {
  if (!posts) return;
  const now = Date.now();
  const filter = parseFilter(input.value);
  const visible = posts.items.filter((item) => matches(item, filter));
  shown = visible.map((item) => item.id);

  const groups = group(visible, now);
  const { rows, fresh } = countRows(visible, now, seen);
  const line = el('p', {}, [
    ...(isActive(filter) ? [el('span', { text: `${rows} of ${countRows(posts.items, now, seen).rows}` })] : []),
    ...(seen && fresh > 0 ? [el('span', { class: 'new-count', text: `${fresh} new since ${dateTimeFmt.format(new Date(seen.at))}` })] : []),
  ]);
  // A live region, like #status: left alone when it would say the same.
  if (count.textContent !== line.textContent) count.replaceChildren(...line.childNodes);

  if (allDown(posts)) {
    list.replaceChildren(el('p', { class: 'empty', text: 'Every source is unavailable right now.' }), retryButton());
    return;
  }
  if (posts.items.length === 0) {
    list.replaceChildren(el('p', { class: 'empty', text: emptyText(posts) }), nextThreadLine(posts));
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
  for (const link of links()) onScreen.observe(link);
}

/** @param {import('./lib.js').Item[]} items newest first @param {number} now */
function row(items, now) {
  const [item] = items;
  const { fresh, read, title } = rowState(items, seen);
  if (!item || !title) return null;
  const { company, role } = parts(title);
  const props = { class: ['row', fresh ? 'new' : '', read ? 'read' : ''].filter(Boolean).join(' ') };
  const shared = items.length > 1;
  // A place alone says little to someone tabbing from link to link.
  const label = (/** @type {import('./lib.js').Item} */ i) => [i.place, role, company, isNew(i, seen) ? 'new' : ''].filter(Boolean).join(', ');
  const cells = [
    el('span', { class: 'age' }, [el('span', { text: age(item.posted_at, now) }), fresh ? el('span', { class: 'mark', text: 'new' }) : null]),
    el('span', { class: 'co', text: company }),
    el('span', { class: 'role', text: role }, shared ? [el('span', { class: 'places' }, items.flatMap((i) => [el('span', { class: 'dot', text: '\u00a0· ' }), jobLink(i, { text: i.place, label: label(i) })]))] : []),
    el('span', { class: 'src', text: sourceLabel(item) }),
  ];
  return shared ? el('div', props, cells) : jobLink(item, props, cells);
}

/** @param {import('./lib.js').Item} item @param {{ class?: string, text?: string, label?: string }} props @param {(Node | null)[]} [children] */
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
