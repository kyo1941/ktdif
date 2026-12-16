import assert from 'node:assert/strict';
import { access, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { AnalysisWorktrees } from '../src/infrastructure/analysis-worktrees.ts';

test('the disk limit evicts older worktrees and skips oversized worktrees', async () => {
  const worktrees = new AnalysisWorktrees(180_000);
  try {
    const [first, second, third, oversized] = await Promise.all([
      worktrees.create(), worktrees.create(), worktrees.create(), worktrees.create(),
    ]);
    await Promise.all([
      ...[first, second, third].map(dir => writeFile(join(dir, 'index'), Buffer.alloc(70_000))),
      writeFile(join(oversized, 'index'), Buffer.alloc(181_000)),
    ]);

    await worktrees.retain('first', first);
    await worktrees.retain('second', second);
    await worktrees.retain('oversized', oversized);
    await worktrees.retain('third', third);

    assert.equal(await worktrees.take('first'), undefined);
    assert.equal(await worktrees.take('oversized'), undefined);
    await assert.rejects(access(first), { code: 'ENOENT' });
    await assert.rejects(access(oversized), { code: 'ENOENT' });
    assert.equal(await worktrees.take('second'), second);
    assert.equal(await worktrees.take('second'), undefined);
    await worktrees.close();
    await assert.rejects(access(dirname(third)), { code: 'ENOENT' });
  } finally {
    await worktrees.close();
  }
});
