#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { review } from './application/service.ts';
import { CliUsageError, formatCliHelp, parseCliArgs } from './cli.ts';
import { createReviewServer } from './http/server.ts';
import { KotlinDefinitions } from './infrastructure/kotlin.ts';
import { pullRequests } from './infrastructure/github.ts';
import { repository } from './infrastructure/repository.ts';

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function openBrowser(url: string): void {
  const command = process.platform === 'darwin'
    ? 'open'
    : process.platform === 'win32'
      ? 'cmd'
      : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore if browser launch is unavailable in this environment.
  }
}

async function main() {
  const version = readPackageVersion();
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliUsageError) {
      console.error(`エラー: ${error.message}\n`);
      console.error(formatCliHelp(version));
      process.exit(2);
    }
    throw error;
  }

  if (options.help) {
    console.log(formatCliHelp(version));
    return;
  }
  if (options.version) {
    console.log(version);
    return;
  }

  const definitions = new KotlinDefinitions();
  const service = review(repository, definitions, pullRequests);

  let defaultRepoPath: string | null = null;
  if (options.targetPath) {
    const candidate = resolve(options.targetPath);
    try {
      defaultRepoPath = await service.open(candidate);
    } catch (error) {
      console.error(`エラー: ${candidate} を Git リポジトリとして開けませんでした。`);
      if (error instanceof Error && error.message) console.error(error.message);
      await definitions.close();
      process.exit(1);
    }
  } else if (process.env.KTDIF_NO_CWD_REPO !== '1') {
    defaultRepoPath = await service.open(process.cwd()).catch(() => null);
  }

  const AUTO_EXIT_DELAY_MS = 3_000;
  let stopping = false;
  let server!: ReturnType<typeof createReviewServer>;
  async function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    await definitions.close();
    server.closeAllConnections();
  }

  server = createReviewServer(service, {
    defaultRepoPath,
    autoExitDelayMs: options.keepAlive ? 0 : AUTO_EXIT_DELAY_MS,
    onAutoExit: () => {
      console.log('ktdif · すべてのタブが閉じられたため終了します');
      void stop();
    },
  });

  server.on('error', async (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`エラー: ポート ${options.port} はすでに使用中です。`);
      console.error(`別のポートで起動するには: ktdif --port ${options.port + 1}`);
      console.error(`すでに ktdif が起動している場合は http://127.0.0.1:${options.port} を開いてください。`);
    } else {
      console.error(error);
    }
    await definitions.close();
    process.exit(1);
  });

  server.listen(options.port, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') return;
    const url = 'http://127.0.0.1:' + address.port;
    console.log(`ktdif v${version} · ${url}`);
    if (defaultRepoPath) {
      console.log(`repo · ${defaultRepoPath}`);
    }
    if (!options.noOpen) {
      openBrowser(url);
    }
  });

  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  process.on('SIGHUP', () => void stop());
}

void main();
