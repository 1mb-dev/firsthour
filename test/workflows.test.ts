import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { threadTime } from '../src/next-thread.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const group = (text: string) => /^concurrency:\n {2}group: (\S+)\n {2}cancel-in-progress: (\S+)$/m.exec(text)?.slice(1);

describe('snapshots', () => {
  it('run hourly from the 1st through the latest day a thread can land', () => {
    const last = Number(/cron: '\d+ \* 1-(\d+) \* \*'/.exec(workflow('snapshots.yml'))?.[1]);
    const latest = Math.max(...Array.from({ length: 28 * 12 }, (_, m) => threadTime(2027 + Math.floor(m / 12), m % 12).getUTCDate()));
    expect(latest).toBe(4);
    expect(last).toBeGreaterThan(latest);
  });
});

describe('snapshot chain', () => {
  const chain = workflow('chain.yml');

  it('waits in its own group, so a waiting link never holds up a snapshot', () => {
    expect(group(chain)).toEqual(['snapshots-chain', 'false']);
    expect(group(workflow('snapshots.yml'))).toEqual(['snapshots', 'false']);
  });

  it('gives its token the Actions scope alone, and runs no other code beside it', () => {
    expect(chain).toMatch(/^permissions: \{\}$/m);
    expect(chain.match(/^ +[a-z-]+: (?:read|write)$/gm)).toEqual(['      actions: write']);
    expect(chain).not.toContain('uses:');
  });

  it('is off unless switched on, and waits on the timer environment', () => {
    expect(chain).toContain("if: vars.SNAPSHOT_CHAIN == 'on'");
    expect(chain).toMatch(/environment:\n +name: snapshot-timer\n/);
  });

  describe('its script, against a stand-in for gh', () => {
    const script = chain.slice(chain.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
    let dir = '';
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'chain-'));
      // Answers by URL: the list of chain runs through its real --jq, the rest as the value --jq would print. FAIL lists "<name>:<times>" to fail first.
      writeFileSync(join(dir, 'gh'), `#!/bin/bash
case "$*" in
  *POST*snapshots.yml*) name=start ;; *POST*chain.yml*) name=next ;;
  */actions/runs/*) name=waited ;; *snapshots.yml/runs*) name=recent ;; *chain.yml/runs*) name=waiting ;;
esac
echo "$name" >> "$DIR/calls"
times=$(sed -n "s/.*$name:\\([0-9]*\\).*/\\1/p" <<< "$FAIL")
if [ "$(grep -c "^$name$" "$DIR/calls")" -le "\${times:-0}" ]; then echo '{"message":"Bad gateway"}'; exit 1; fi
case "$name" in start | next) ;; waiting) jq -r "\${@: -1}" <<< "{\\"workflow_runs\\":[$waiting]}" ;; *) echo "\${!name}" ;; esac
`);
      writeFileSync(join(dir, 'sleep'), '#!/bin/bash\n');
      writeFileSync(join(dir, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n');
      for (const f of ['gh', 'sleep', 'timeout']) chmodSync(join(dir, f), 0o755);
    });
    afterAll(() => rmSync(dir, { recursive: true }));

    /** What got started, and whether the run is green. */
    function run(env: { waited?: string; recent?: string; waiting?: string; FAIL?: string } = {}) {
      writeFileSync(join(dir, 'calls'), '');
      const { status } = spawnSync('bash', ['-e', '-c', script], {
        env: { waited: '121', recent: '0', waiting: '', FAIL: '', ...env, DIR: dir, PATH: `${dir}:${process.env.PATH}`, API: 'repos/o/r', GITHUB_RUN_ID: '5' },
      });
      const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n');
      return { started: ['start', 'next'].filter((c) => calls.includes(c)), ok: status === 0 };
    }

    it('starts Snapshots and the next link', () => {
      expect(run()).toEqual({ started: ['start', 'next'], ok: true });
      expect(run({ waited: '60' })).toEqual({ started: ['start', 'next'], ok: true });
    });

    it.each(['0', '59', 'null', ''])('starts nothing after a wait of "%s" minutes', (waited) => {
      expect(run({ waited })).toEqual({ started: [], ok: false });
    });

    it('skips what is already there', () => {
      expect(run({ recent: '1' })).toEqual({ started: ['next'], ok: true });
      expect(run({ waiting: '{"id":6,"status":"waiting"}' })).toEqual({ started: ['start'], ok: true });
    });

    it.each(['{"id":5,"status":"waiting"}', '{"id":6,"status":"in_progress"}', '{"id":4,"status":"completed"}'])('does not take %s for the next link', (waiting) => {
      expect(run({ waiting })).toEqual({ started: ['start', 'next'], ok: true });
    });

    it('rides out failing calls', () => {
      expect(run({ FAIL: 'waited:2 recent:2 start:2 waiting:2 next:2' })).toEqual({ started: ['start', 'next'], ok: true });
    });

    it('goes on to the next link when Snapshots will not start, and says so', () => {
      expect(run({ FAIL: 'recent:3 start:3' })).toEqual({ started: ['start', 'next'], ok: false });
    });

    it('starts the next link when it cannot tell whether one is waiting', () => {
      expect(run({ FAIL: 'waiting:3' })).toEqual({ started: ['start', 'next'], ok: true });
    });
  });
});
