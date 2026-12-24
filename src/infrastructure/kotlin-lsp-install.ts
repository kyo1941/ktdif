import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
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

async function latestVersion(): Promise<string> {
  const response = await fetch(LATEST_RELEASE);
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

async function download(url: string, target: string) {
  const curl = spawn('curl', ['--fail', '--location', '--progress-bar', '--output', target, url], { stdio: 'inherit' });
  const code = await new Promise((resolve, reject) => curl.once('error', reject).once('close', resolve));
  if (code !== 0) throw new Error(`ダウンロードに失敗しました: ${url}`);
}

async function verify(archive: string, url: string) {
  const response = await fetch(url + '.sha256');
  if (!response.ok) throw new Error(`チェックサムを取得できませんでした（HTTP ${response.status}）。`);
  const expected = (await response.text()).trim().split(/\s/)[0];
  const hash = createHash('sha256');
  await pipeline(createReadStream(archive), hash);
  if (hash.digest('hex') !== expected) throw new Error('ダウンロードしたファイルのチェックサムが一致しません。');
}

export async function updateKotlinLsp(log: (message: string) => void) {
  const run = promisify(execFile);
  const version = await latestVersion();
  if (await installedVersion() === version) {
    log(`Kotlin LSP はすでに最新版です（${version}）。`);
    return;
  }
  const name = archiveName(version, process.platform, process.arch);
  const url = `${DOWNLOADS}/${version}/${name}`;

  await mkdir(dirname(installation), { recursive: true });
  const work = await mkdtemp(join(dirname(installation), 'kotlin-lsp-update-'));
  try {
    const archive = join(work, name);
    log(`Kotlin LSP ${version} をダウンロードしています…`);
    await download(url, archive);
    await verify(archive, url);

    log('展開しています…');
    if (process.platform === 'darwin') await run('ditto', ['-x', '-k', archive, work]);
    else await run('tar', ['-xzf', archive, '-C', work]);
    const unpacked = join(work, `kotlin-server-${version}`);
    await run(join(unpacked, SERVER), ['--version']);

    const previous = join(work, 'previous');
    const replacing = await access(installation).then(() => true, () => false);
    if (replacing) await rename(installation, previous);
    try {
      await rename(unpacked, installation);
    } catch (error) {
      if (replacing) await rename(previous, installation);
      throw error;
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
  log(`Kotlin LSP を ${version} に更新しました。ktdif の画面に戻り、再解析してください。`);
}
