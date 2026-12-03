import assert from 'node:assert/strict';
import test from 'node:test';
import { CliUsageError, formatCliHelp, parseCliArgs } from '../src/cli.ts';

test('parseCliArgs parses defaults, positional path, port, and flags', () => {
  assert.deepEqual(parseCliArgs([], {}), {
    targetPath: null,
    port: 4173,
    noOpen: false,
    help: false,
    version: false,
  });

  assert.deepEqual(parseCliArgs(['.', '-p', '4200', '--no-open'], {}), {
    targetPath: '.',
    port: 4200,
    noOpen: true,
    help: false,
    version: false,
  });

  assert.deepEqual(parseCliArgs(['--port=4321', '/repo/app'], {}), {
    targetPath: '/repo/app',
    port: 4321,
    noOpen: false,
    help: false,
    version: false,
  });

  assert.deepEqual(parseCliArgs([], { KTDIF_PORT: '4500', KTDIF_NO_OPEN: '1' }), {
    targetPath: null,
    port: 4500,
    noOpen: true,
    help: false,
    version: false,
  });

  assert.equal(parseCliArgs(['-h'], {}).help, true);
  assert.equal(parseCliArgs(['--version'], {}).version, true);
  assert.match(formatCliHelp('0.1.0'), /ktdif v0\.1\.0/);
});

test('parseCliArgs rejects invalid ports and unknown flags', () => {
  assert.throws(() => parseCliArgs(['--port', 'abc'], {}), CliUsageError);
  assert.throws(() => parseCliArgs(['--port', '70000'], {}), CliUsageError);
  assert.throws(() => parseCliArgs(['--unknown'], {}), CliUsageError);
  assert.throws(() => parseCliArgs(['a', 'b'], {}), CliUsageError);
});
