import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveName } from '../src/infrastructure/kotlin-lsp-install.ts';

test('the Kotlin LSP archive matches the platform it is installed on', () => {
  assert.equal(archiveName('271.4960.0', 'darwin', 'arm64'), 'kotlin-server-271.4960.0-aarch64.sit');
  assert.equal(archiveName('271.4960.0', 'darwin', 'x64'), 'kotlin-server-271.4960.0.sit');
  assert.equal(archiveName('271.4960.0', 'linux', 'arm64'), 'kotlin-server-271.4960.0-aarch64.tar.gz');
  assert.equal(archiveName('271.4960.0', 'linux', 'x64'), 'kotlin-server-271.4960.0.tar.gz');
  assert.throws(() => archiveName('271.4960.0', 'win32', 'x64'), /releases/);
});
