import { isPostingShape, SEPARATOR } from '../select.ts';
import { decodeEntities, firstLine, htmlToText } from '../text.ts';
import type { Comment } from '../sources/hn.ts';

export type Platform = 'ashby' | 'greenhouse' | 'lever';

export interface Board {
  platform: Platform;
  slug: string;
  company: string;
}

const PATTERNS: readonly [Platform, RegExp][] = [
  ['ashby', /jobs\.ashbyhq\.com\/([^/?#&"'\s<>]+)/gi],
  ['greenhouse', /(?:boards|job-boards)\.greenhouse\.io\/(?:embed\/job_(?:board|app)\?for=)?([^/?#&"'\s<>]+)/gi],
  ['lever', /jobs\.lever\.co\/([^/?#&"'\s<>]+)/gi],
];

// The slug is interpolated into API and job URLs, so it is held to a strict shape.
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const RESERVED = new Set(['embed']);
const COMPANY_MAX = 60;
/** Limits on one run. Live on 2026-12-27: at most 1 board in a posting, 65 in all. */
export const BOARDS_PER_POSTING = 3;
export const BOARDS_MAX = 150;

// HN shortens long link labels to "jobs.ashbyhq.com/longcomp...", which would read as a second slug.
export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug) && !RESERVED.has(slug) && !slug.includes('..') && !slug.endsWith('.');
}

/** Board links in one comment's HTML. Algolia encodes `/` as `&#x2F;`, so entities are decoded first. */
export function extractBoards(html: string): { platform: Platform; slug: string }[] {
  const text = decodeEntities(html);
  const found: { platform: Platform; slug: string }[] = [];
  for (const [platform, pattern] of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const slug = match[1]?.toLowerCase();
      if (slug && isValidSlug(slug)) found.push({ platform, slug });
    }
  }
  return found;
}

function companyOf(line: string): string {
  const name = line.split(SEPARATOR)[0]?.trim() ?? '';
  return Array.from(name).slice(0, COMPANY_MAX).join('').trim();
}

/** Letters of any script count as part of a word, so a name cannot fit on its Latin words alone. */
function wordsOf(text: string): string[] {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The address starts with the whole name (`Acme` on `acme-health`), or the name's first words spell it (`Acme Labs` on `acme`). */
function nameFits(company: string, slug: string): boolean {
  const words = wordsOf(company);
  const address = wordsOf(slug).join('');
  return words.length > 0 && (address.startsWith(words.join('')) || words.some((_, i) => words.slice(0, i + 1).join('') === address));
}

/**
 * Boards linked from postings, up to the limits above, earliest first. The newest posting whose name
 * fits the address names the company, so a renamed company shows its current name; without one, the
 * address stands in.
 */
export function discover(comments: readonly Comment[]): Board[] {
  const boards = new Map<string, Board>();
  const oldestFirst = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const comment of oldestFirst) {
    const line = firstLine(htmlToText(comment.html));
    if (!isPostingShape(line)) continue;
    const company = companyOf(line);
    if (!company) continue;
    const linked = new Map(extractBoards(comment.html).map((b) => [`${b.platform}:${b.slug}`, b]));
    for (const [key, { platform, slug }] of [...linked].slice(0, BOARDS_PER_POSTING)) {
      const known = boards.get(key);
      if (!known && boards.size >= BOARDS_MAX) continue;
      boards.set(key, { platform, slug, company: nameFits(company, slug) ? company : (known?.company ?? slug) });
    }
  }
  return [...boards.values()];
}
