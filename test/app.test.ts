import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// app.js drives the DOM at import, so it is pinned by source rather than run.
const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const row = source.match(/^function row\([\s\S]*?^\}/m)?.[0] ?? '';

describe('row link', () => {
  it('opens the posting in a new tab without handing it the page', () => {
    expect(row).not.toBe('');
    expect(row).toContain("target: '_blank'");
    expect(row).toContain("rel: 'noopener'");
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
    expect(source).toMatch(/catch \(error\) \{[^{}]+if \(quiet\) \{\s+render\(\);/);
  });

  it('answers Retry while a background refresh is still running', () => {
    expect(source).toMatch(/if \(!background\) \{\s+quiet = false;[\s\S]+?\}\s+if \(loading\) return;\s+loading = true;\s+quiet = background;/);
    expect(source).toMatch(/catch \(error\) \{[^{}]+if \(quiet\) \{/);
  });
});

describe('older browsers', () => {
  it('uses no lookbehind, which stops the page from loading in Safari before 16.4', () => {
    for (const file of ['app.js', 'lib.js', 'theme.js']) {
      expect(readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')).not.toMatch(/\(\?<[!=]/);
    }
  });
});
