import { review } from '../src/application/service.ts';
import { KotlinDefinitions } from '../src/infrastructure/kotlin.ts';
import { repository } from '../src/infrastructure/repository.ts';

const [directory, ref, path, ...symbols] = process.argv.slice(2);
if (!directory || !ref || !path || !symbols.length) {
  console.error('Usage: npm run probe -- <repo> <ref> <path> <symbol-at-reference> [...]');
  process.exit(2);
}

const definitions = new KotlinDefinitions();
const app = review(repository, definitions);
try {
  const root = await app.open(directory);
  const { revision } = await app.commit(root, ref);
  const source = { revision, path };
  const lines = (await app.file(root, source)).text?.split(/\r?\n/) ?? [];
  for (const symbol of symbols) {
    const line = lines.findIndex(line => line.includes(symbol));
    if (line < 0) throw new Error('Reference text not found: ' + symbol);
    const character = lines[line].indexOf(symbol);
    const targets = await app.definition(root, source, { line, character });
    if (!targets.length) process.exitCode = 1;
    const matches = await Promise.all(targets.map(async target => ({
      ...target,
      text: (await app.file(root, target)).text?.split(/\r?\n/)[target.line],
    })));
    console.log(JSON.stringify({ symbol, line, character, matches }));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await definitions.close();
}
