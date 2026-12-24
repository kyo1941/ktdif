import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { review } from '../src/application/service.ts';
import { createReviewServer } from '../src/http/server.ts';
import { repository } from '../src/infrastructure/repository.ts';

async function connectSession(server: ReturnType<typeof createReviewServer>) {
  const req = Object.assign(new EventEmitter(), {
    method: 'GET',
    url: '/api/session',
    headers: { host: '127.0.0.1:4173' },
    socket: { localPort: 4173 },
  });
  let statusCode = 0;
  const chunks: string[] = [];
  let resolveReady!: () => void;
  const ready = new Promise<void>(resolve => {
    resolveReady = resolve;
  });
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false,
    setHeader() {},
    writeHead(status: number) {
      statusCode = status;
      resolveReady();
      return res;
    },
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(String(chunk));
      return true;
    },
    end() {
      res.writableEnded = true;
      res.emit('close');
    },
  });
  server.emit('request', req as unknown as IncomingMessage, res as unknown as ServerResponse);
  await ready;
  return {
    get statusCode() {
      return statusCode;
    },
    chunks,
    disconnect() {
      req.emit('close');
    },
  };
}

test('auto-exit waits for last tab to close, cancels on reload, and fires once after grace period', async () => {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  let exitCount = 0;
  let touchCount = 0;
  const service = review(repository, {
    async find() {
      return [];
    },
    touch() {
      touchCount++;
    },
  });
  const server = createReviewServer(service, {
    autoExitDelayMs: 90,
    onAutoExit: () => {
      exitCount++;
    },
  });

  try {
    // Before any tab connects, auto-exit must never trigger.
    await wait(130);
    assert.equal(exitCount, 0);

    // Two tabs open; closing only one must not trigger auto-exit.
    const tab1 = await connectSession(server);
    const tab2 = await connectSession(server);
    assert.equal(tab1.statusCode, 200);
    assert.equal(tab2.statusCode, 200);
    assert.equal(touchCount, 0);

    tab1.disconnect();
    await wait(130);
    assert.equal(exitCount, 0);

    // Closing the last tab and reconnecting within the grace window (reload) cancels auto-exit.
    tab2.disconnect();
    await wait(35);
    const reloaded = await connectSession(server);
    await wait(130);
    assert.equal(exitCount, 0);

    // Closing the reloaded tab with no reconnection triggers auto-exit exactly once.
    reloaded.disconnect();
    await wait(150);
    assert.equal(exitCount, 1);
  } finally {
    server.close();
  }
});

test('auto-exit is disabled when autoExitDelayMs is 0 (keep-alive mode)', async () => {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  let exitCount = 0;
  const service = review(repository, {
    async find() {
      return [];
    },
  });
  const server = createReviewServer(service, {
    autoExitDelayMs: 0,
    onAutoExit: () => {
      exitCount++;
    },
  });

  try {
    const tab = await connectSession(server);
    tab.disconnect();
    await wait(80);
    assert.equal(exitCount, 0);
  } finally {
    server.close();
  }
});

test('a failed request says whether the user can carry on another way', async t => {
  const server = createReviewServer(review(repository), { autoExitDelayMs: 0 });
  t.after(() => server.close());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const open = async (path: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    return (await response.json() as { severity: string }).severity;
  };
  assert.equal(await open('/nonexistent/repository'), 'warning');
  assert.equal(await open(null), 'error');
});
