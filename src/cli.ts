export interface CliOptions {
  targetPath: string | null;
  port: number;
  noOpen: boolean;
  keepAlive: boolean;
  help: boolean;
  version: boolean;
}

export class CliUsageError extends Error {}

export function parseCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): CliOptions {
  const defaultPortRaw = env.KTDIF_PORT;
  let port = defaultPortRaw ? parsePort(defaultPortRaw) : 4173;
  let noOpen = env.KTDIF_NO_OPEN === '1' || env.KTDIF_NO_OPEN === 'true';
  let keepAlive = env.KTDIF_KEEP_ALIVE === '1' || env.KTDIF_KEEP_ALIVE === 'true';
  let help = false;
  let version = false;
  let targetPath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      version = true;
      continue;
    }
    if (arg === '--no-open') {
      noOpen = true;
      continue;
    }
    if (arg === '--keep-alive') {
      keepAlive = true;
      continue;
    }
    if (arg === '-p' || arg === '--port') {
      const next = argv[++i];
      if (!next) throw new CliUsageError(`${arg} にはポート番号を指定してください。`);
      port = parsePort(next);
      continue;
    }
    if (arg.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length));
      continue;
    }
    if (arg === '--') {
      const rest = argv[i + 1];
      if (rest && !targetPath) targetPath = rest;
      break;
    }
    if (arg.startsWith('-')) {
      throw new CliUsageError(`不明なオプションです: ${arg}`);
    }
    if (targetPath !== null) {
      throw new CliUsageError(`引数が多すぎます: ${arg}`);
    }
    targetPath = arg;
  }

  return { targetPath, port, noOpen, keepAlive, help, version };
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new CliUsageError(`ポート番号が不正です: ${raw}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535) {
    throw new CliUsageError(`ポート番号は 1〜65535 の範囲で指定してください: ${raw}`);
  }
  return value;
}

export function formatCliHelp(version: string): string {
  return [
    `ktdif v${version} — Local Git PR & commit review app with Kotlin LSP navigation`,
    '',
    '使い方:',
    '  ktdif [path] [options]',
    '',
    '引数:',
    '  path                 開く Git リポジトリのパス（省略時はカレントディレクトリが Git リポジトリなら自動オープン）',
    '',
    'オプション:',
    '  -p, --port <number>  待ち受けポート番号（既定: 4173 / 環境変数 KTDIF_PORT）',
    '  --no-open            起動時にブラウザを自動で開かない（環境変数 KTDIF_NO_OPEN=1）',
    '  --keep-alive         すべてのタブを閉じても終了せず常駐する（環境変数 KTDIF_KEEP_ALIVE=1）',
    '  -v, --version        バージョンを表示',
    '  -h, --help           このヘルプを表示',
    '',
    '例:',
    '  ktdif                       カレントリポジトリ（または前回開いたリポジトリ）を開く',
    '  ktdif ~/projects/my-app     指定したリポジトリを開く',
    '  ktdif --port 4200 --no-open ポート 4200 でブラウザを開かずに起動',
  ].join('\n');
}
