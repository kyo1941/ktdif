import { updateKotlinLsp } from './infrastructure/kotlin-lsp-install.ts';

try {
  await updateKotlinLsp(console.log);
} catch (error) {
  console.error('Kotlin LSP を更新できませんでした。', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
