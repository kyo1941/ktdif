import { updateKotlinLsp } from './infrastructure/kotlin-lsp-install.ts';

let shown = '';
const report = (detail: string) => {
  if (detail === shown) return;
  shown = detail;
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K' + detail);
};

try {
  const version = await updateKotlinLsp(report);
  report('');
  console.log(`Kotlin LSP は最新版です（${version}）。ktdif の画面に戻り、再解析してください。`);
} catch (error) {
  report('');
  console.error('Kotlin LSP を更新できませんでした。', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
