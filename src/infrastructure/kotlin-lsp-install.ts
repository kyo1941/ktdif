import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const RELEASES = 'https://github.com/Kotlin/kotlin-lsp/releases';
const LATEST_RELEASE = 'https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest';
const DOWNLOADS = 'https://download.jetbrains.com/language-server/kotlin-server';
const SERVER = join('bin', 'intellij-server');

const installation = fileURLToPath(new URL('../../.local/kotlin-lsp', import.meta.url));
export const installedServer = join(installation, SERVER);

const updater = fileURLToPath(new URL('../update-kotlin-lsp.ts', import.meta.url));
export const updateCommand = `node '${updater.replaceAll("'", `'\\''`)}'`;

export function archiveName(version: string, platform: string, arch: string): string {
  const extension = { darwin: 'sit', linux: 'tar.gz' }[platform];
  const suffix = { arm64: '-aarch64', x64: '' }[arch];
  if (extension === undefined || suffix === undefined) {
    throw new Error(`この環境（${platform} ${arch}）の自動更新には対応していません。${RELEASES} から入手してください。`);
  }
  return `kotlin-server-${version}${suffix}.${extension}`;
}

async function latestVersion(signal?: AbortSignal): Promise<string> {
  const response = await fetch(LATEST_RELEASE, { signal });
  if (!response.ok) throw new Error(`最新版を確認できませんでした（HTTP ${response.status}）。`);
  const { tag_name: tag } = await response.json() as { tag_name?: string };
  const version = /^kotlin-lsp\/v([\d.]+)$/.exec(tag ?? '')?.[1];
  if (!version) throw new Error(`最新版の番号を読み取れませんでした（${tag}）。`);
  return version;
}

async function installedVersion(): Promise<string | undefined> {
  const build = await readFile(join(installation, 'build.txt'), 'utf8').catch(() => '');
  return /[\d.]+$/.exec(build.trim())?.[0];
}

async function download(url: string, target: string, report: (detail: string) => void, signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw new Error(`ダウンロードに失敗しました（HTTP ${response.status}）。`);
  const total = Number(response.headers.get('content-length'));
  const hash = createHash('sha256');
  let received = 0;
  await pipeline(response.body, async function* (chunks: AsyncIterable<Uint8Array>) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      received += chunk.length;
      report(total ? `ダウンロード中 ${Math.floor(received / total * 100)}%` : 'ダウンロード中…');
      yield chunk;
    }
  }, createWriteStream(target), { signal });
  return hash.digest('hex');
}

async function publishedChecksum(url: string, signal?: AbortSignal) {
  const response = await fetch(url + '.sha256', { signal });
  if (!response.ok) throw new Error(`チェックサムを取得できませんでした（HTTP ${response.status}）。`);
  return (await response.text()).trim().split(/\s/)[0];
}

export async function updateKotlinLsp(report: (detail: string) => void, signal?: AbortSignal): Promise<string> {
  const run = promisify(execFile);
  report('最新版を確認中…');
  const version = await latestVersion(signal);
  if (await installedVersion() === version) return version;
  const name = archiveName(version, process.platform, process.arch);
  const url = `${DOWNLOADS}/${version}/${name}`;

  await mkdir(dirname(installation), { recursive: true });
  const work = await mkdtemp(join(dirname(installation), 'kotlin-lsp-update-'));
  try {
    const archive = join(work, name);
    const expected = await publishedChecksum(url, signal);
    if (await download(url, archive, report, signal) !== expected) {
      throw new Error('ダウンロードしたファイルのチェックサムが一致しません。');
    }

    report('展開中…');
    if (process.platform === 'darwin') await run('ditto', ['-x', '-k', archive, work], { signal });
    else await run('tar', ['-xzf', archive, '-C', work], { signal });
    const unpacked = join(work, `kotlin-server-${version}`);
    await run(join(unpacked, SERVER), ['--version'], { signal });

    // 別の ktdif が先に同じ版へ更新していたら、そちらで動き始めた LSP のファイルを消さないよう入れ替えない。
    if (await installedVersion() === version) return version;
    const previous = join(work, 'previous');
    const replacing = await access(installation).then(() => true, () => false);
    if (replacing) await rename(installation, previous);
    try {
      await rename(unpacked, installation);
    } catch (error) {
      if (replacing) await rename(previous, installation);
      throw error;
    }
    return version;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
