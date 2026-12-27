import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const group = (text: string) => /^concurrency:\n {2}group: (\S+)\n {2}cancel-in-progress: (\S+)$/m.exec(text)?.slice(1);

describe('snapshot chain', () => {
  const chain = workflow('chain.yml');

  it('waits in its own group, so a waiting link never holds up a snapshot', () => {
    expect(group(chain)).toEqual(['snapshots-chain', 'false']);
    expect(group(workflow('snapshots.yml'))).toEqual(['snapshots', 'false']);
  });

  it('gives its token nothing but starting workflows, and runs no code beside it', () => {
    expect(chain).toMatch(/^permissions: \{\}$/m);
    expect(chain.match(/^ +[a-z-]+: (?:read|write)$/gm)).toEqual(['      actions: write']);
    expect(chain).not.toContain('uses:');
  });

  it('is off unless switched on, and never restarts itself without the timer', () => {
    expect(chain).toContain("if: vars.SNAPSHOT_CHAIN == 'on'");
    expect(chain).toMatch(/environment:\n +name: snapshot-timer\n/);
    expect(chain).toMatch(/name: Start the next link\n +if: \$\{\{ !cancelled\(\) && steps\.timer\.outcome == 'success' \}\}/);
  });
});
