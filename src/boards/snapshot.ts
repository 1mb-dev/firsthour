import { isRecord, str } from '../http.ts';
import { select } from '../select.ts';
import { SourceError, type Item } from '../types.ts';
import { jobUrl, parseBoard } from './ats.ts';
import { isValidSlug, type Board } from './discover.ts';

export const SNAPSHOT_KEY = 'boards:latest';
/** Limits on one run, under select's CAP. */
export const ROWS_PER_BOARD = 25;
export const ROWS_MAX = 150;

export interface Snapshot {
  generated: string;
  boards_total: number;
  boards_ok: number;
  items: Item[];
}

export interface BoardFailure {
  board: Board;
  error: string;
}

export interface SnapshotRun {
  snapshot: Snapshot;
  failures: BoardFailure[];
  /** False when no board answered, or under half of those that exist: keep the previous snapshot instead. */
  writable: boolean;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function buildSnapshot(
  boards: readonly Board[],
  fetchBoard: (board: Board) => Promise<unknown>,
  now: Date,
  concurrency = 6,
): Promise<SnapshotRun> {
  const failures: BoardFailure[] = [];
  const perBoard = await mapLimit(boards, concurrency, async (board): Promise<Item[]> => {
    try {
      return select(parseBoard(board, await fetchBoard(board)), now).slice(0, ROWS_PER_BOARD);
    } catch (error) {
      // A non-SourceError is a bug in a parser, not an upstream outage: log it and say so.
      if (!(error instanceof SourceError)) console.error(`${board.platform}:${board.slug}`, error);
      failures.push({ board, error: error instanceof SourceError ? error.code : 'internal' });
      return [];
    }
  });
  const boardsOk = boards.length - failures.length;
  const existing = boards.length - failures.filter((f) => f.error === '404').length;
  // One row from every board, then a second from each, until full.
  const items = Array.from({ length: ROWS_PER_BOARD }, (_, i) => perBoard.flatMap((rows) => rows[i] ?? [])).flat().slice(0, ROWS_MAX);
  // Sorted, not selected again: titles are cut by now, and a second pass through the gates would drop rows.
  items.sort((a, b) => Date.parse(b.posted_at) - Date.parse(a.posted_at));
  return {
    snapshot: {
      generated: now.toISOString(),
      boards_total: boards.length,
      boards_ok: boardsOk,
      items,
    },
    failures,
    writable: boardsOk > 0 && boardsOk >= existing / 2,
  };
}

/** The job's page, from `boards:<platform>:<slug>:<job id>`. Null when any part has the wrong shape. */
function linkFor(id: string): string | null {
  const [source, platform, slug, job, ...rest] = id.split(':');
  if (source !== 'boards' || !slug || !job || rest.length > 0 || !isValidSlug(slug)) return null;
  if (platform !== 'ashby' && platform !== 'greenhouse' && platform !== 'lever') return null;
  return jobUrl(platform, slug, job);
}

/** Validates a snapshot read back from KV. Items that fail validation are dropped, not trusted. */
export function parseSnapshot(json: unknown): Snapshot {
  if (!isRecord(json) || !Array.isArray(json.items)) throw new SourceError('schema');
  const generated = str(json.generated);
  if (!generated || !Number.isFinite(Date.parse(generated))) throw new SourceError('schema');
  const items: Item[] = [];
  for (const raw of json.items) {
    if (!isRecord(raw)) continue;
    const id = str(raw.id);
    const where = str(raw.where);
    const title = str(raw.title);
    const posted = str(raw.posted_at);
    const url = id && linkFor(id);
    if (!url || !where || !title || !posted) continue;
    const place = str(raw.place);
    items.push({ id, source: 'boards', where, title, ...(place && { place }), posted_at: posted, url });
  }
  return {
    generated,
    boards_total: typeof json.boards_total === 'number' ? json.boards_total : 0,
    boards_ok: typeof json.boards_ok === 'number' ? json.boards_ok : 0,
    items,
  };
}
