import assert from 'node:assert/strict';
import test from 'node:test';
import { RpcClient } from '../src/infrastructure/rpc.ts';

test('closing an LSP connection reports whether it acknowledged shutdown', async () => {
  const response = JSON.stringify({ jsonrpc: '2.0', id: 1, result: null });
  const frame = `Content-Length: ${Buffer.byteLength(response)}\r\n\r\n${response}`;
  const start = (program: string) => new RpcClient({
    command: process.execPath, args: ['-e', program], cwd: process.cwd(), env: process.env,
  }, () => null);

  const graceful = start(`process.stdin.once('data', () => process.stdout.write(${JSON.stringify(frame)}));`);
  const shutdown = graceful.close();
  assert.equal(graceful.close(), shutdown);
  assert.equal(await shutdown, true);

  const disconnected = start(`process.stdin.once('data', () => process.exit(0));`);
  assert.equal(await disconnected.close(), false);
});

test('an expired LSP build asks for an update, while other exits keep the LSP output', async () => {
  const exit = (output: string) => new RpcClient({
    command: process.execPath,
    args: ['-e', `process.stderr.write(${JSON.stringify(output)}, () => process.exit(7))`],
    cwd: process.cwd(),
    env: process.env,
  }, () => null).request('initialize');

  await assert.rejects(exit('License verification failed.\nThis build of kotlin-server has expired.\nThe IDE will now close.\n'), {
    status: 503,
    message: [
      'Kotlin LSP の使用期限が切れています。最新版に更新してください。',
      '使用中: ' + process.execPath,
      'https://github.com/Kotlin/kotlin-lsp/releases',
    ].join('\n'),
  });
  await assert.rejects(exit('Could not start.\n'), {
    status: 503,
    message: 'Kotlin LSP exited (7).\nCould not start.',
  });
});
