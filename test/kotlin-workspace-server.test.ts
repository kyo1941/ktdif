import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('a missing Kotlin LSP is reported without stopping ktdif itself', async () => {
  const module = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));
  const program = `
    import { mkdtemp } from 'node:fs/promises';
    const { KotlinWorkspaceServer } = await import(${module('../src/infrastructure/kotlin-workspace-server.ts')});
    const { RpcClient } = await import(${module('../src/infrastructure/rpc.ts')});
    const missing = '/nonexistent/kotlin-lsp';
    const server = await KotlinWorkspaceServer.start(missing, await mkdtemp('/tmp/ktdif-missing-'), process.env);
    await server.open('file:///repo', undefined, new AbortController().signal, () => null, async () => ({})).catch(() => {});
    const client = new RpcClient({ command: missing, args: [], cwd: '/', env: process.env }, () => null);
    await client.close();
    console.log('still running');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', program], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const [code, signal] = await new Promise<[number | null, string | null]>(resolve => child.once('close', (...result) => resolve(result)));
  assert.deepEqual({ code, signal, output: output.trim() }, { code: 0, signal: null, output: 'still running' });
});
