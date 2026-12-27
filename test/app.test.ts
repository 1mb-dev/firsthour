import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// app.js drives the DOM at import, so it is pinned by source rather than run.
const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const link = source.match(/^function jobLink\([\s\S]*?^\}/m)?.[0] ?? '';
const row = source.match(/^function row\([\s\S]*?^\}/m)?.[0] ?? '';

describe('row link', () => {
  it('opens the posting in a new tab without handing it the page', () => {
    expect(link).toContain("target: '_blank'");
    expect(link).toContain("rel: 'noopener'");
    expect(row).toContain('jobLink(item, props, cells)');
  });
});

describe('a role in several places', () => {
  it('links each place, and marks and finds rows by those links', () => {
    expect(row).toContain('jobLink(i, { text: i.place, label: ');
    // Each link, as a row taller than the screen never shows enough of itself.
    expect(source).toContain('for (const link of links()) onScreen.observe(link);');
    expect(source.match(/\[\.\.\.links\(\)\]\.find\(/g)).toHaveLength(3);
    // The row, as its links sit lower in a shared one.
    expect(source).toContain("link.closest('.row')?.getBoundingClientRect().top");
  });
});

describe('what the page says it is', () => {
  it('is one sentence everywhere', () => {
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const { description } = JSON.parse(read('package.json')) as { description: string };
    expect(read('public/index.html')).toContain(`<meta name="description" content="${description}." />`);
    expect(read('public/index.html')).toContain(`<p class="tagline">${description}.</p>`);
    expect(read('README.md')).toContain(`\n${description}: https://firsthour.1mb.dev\n`);
  });
});

describe('refresh on return', () => {
  it('refreshes a returning tab in the background and keeps an open tab current', () => {
    expect(source).toMatch(/visibilityState === 'hidden'\) markSeen\(\);\s+else comeBack\(\);/);
    expect(source).toContain('left = rememberSeen(next, at);');
    expect(source).toMatch(/if \(left\) seen = resume\([^;]+;\s+void load\(true\);/);
    expect(source).toMatch(/setInterval\(\(\) => \{\s+if \(document\.visibilityState === 'visible'\) void load\(true\);\s+\}, REFRESH_MS\)/);
  });

  it('ends a request that never answers, so the next refresh can run', () => {
    expect(source).toMatch(/fetch\('\/api\/posts', \{[^}]+\}, signal: AbortSignal\.timeout\?\.\(15_000\) \}\)/);
    expect(source).toMatch(/finally \{\s+loading = false;/);
  });

  it('keeps what is on the page when a background refresh fails', () => {
    expect(source).toMatch(/catch \(error\) \{[^{}]+if \(quiet\) \{\s+\/\/[^\n]+\s+if \(document\.visibilityState === 'hidden'\) return;\s+failed = true;\s+render\(\);/);
    expect(source).toMatch(/posts = next;\s+failed = false;/);
  });
});

describe('what a visit remembers', () => {
  it('is every row it listed, and on a first visit the filtered-out ones too', () => {
    expect(source).toContain('for (const id of seen ? shown : posts?.items.map((item) => item.id) ?? []) everShown.add(id);');
    expect(source).toMatch(/nextSeen\(seen, [^;]+, everShown, \[\.\.\.viewed\]\.filter\(\(id\) => everShown\.has\(id\)\)\);\s+saveSeen\(storage\(\), next, at, seen\);/);
  });
});

describe('when a visit is recorded', () => {
  it('is not while a filter is being typed, which can show every row for a moment', () => {
    const list = source.match(/^function renderList\([\s\S]*?^\}/m)?.[0];
    expect(list).toContain('shown = ');
    expect(list).not.toContain('everShown');
    expect(list).not.toContain('remember(');
    const typed = source.match(/^function onFilter\([\s\S]*?^\}/m)?.[0];
    expect(typed).toMatch(/^function onFilter\(\) \{[^;]*if \(!settled\) remember\(\);/);
    expect(typed).toMatch(/clearTimeout\(settled\);\s+settled = setTimeout\(\(\) => \{\s+settled = undefined;\s+remember\(\);\s+\}, 1000\);/);
    expect(typed?.match(/remember\(\)/g)).toHaveLength(2);
    expect(source).toMatch(/if \(!next\) return;\s+if \(!settled\) remember\(\);\s+posts = next;/);
    expect(source).toMatch(/function markSeen\(\) \{\s+if \(!posts\) return;\s+remember\(\);[^;]*if \(!seen && everShown\.size === 0\) return;/);
  });

  it('is when the tab is hidden, not when a hidden tab is closed much later', () => {
    expect(source).toMatch(/'pagehide', \(\) => \{[^}]+?if \(document\.visibilityState !== 'hidden'\) markSeen\(\);\s+\}\)/);
  });
});

describe('Retry', () => {
  it('is answered while a background refresh is still running', () => {
    expect(source).toMatch(/if \(!background\) \{\s+quiet = false;[\s\S]+?\}\s+if \(loading\) return;\s+loading = true;\s+quiet = background;/);
    expect(source).toContain('accept(posts, body, quiet,');
  });
});

describe('status line', () => {
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

  it('speaks up only when its words change, and never for the time of an update', () => {
    expect(source).toMatch(/if \(status\.textContent !== \w+\.map\([^;]+?\.join\(''\)\) status\.replaceChildren\(/);
    expect(page).toMatch(/<p id="status"[^>]* aria-live="polite"><\/p>/);
    expect(page).toMatch(/<p id="updated"><\/p>/);
    expect(source).toContain('updated.textContent =');
  });
});

describe('older browsers', () => {
  it('uses no lookbehind, which stops the page from loading in Safari before 16.4', () => {
    for (const file of ['app.js', 'lib.js', 'theme.js']) {
      expect(readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')).not.toMatch(/\(\?<[!=]/);
    }
  });
});
