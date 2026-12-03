import { review } from './application/service.ts';
import { createReviewServer } from './http/server.ts';
import { KotlinDefinitions } from './infrastructure/kotlin.ts';
import { repository } from './infrastructure/repository.ts';

const definitions = new KotlinDefinitions();
const server = createReviewServer(review(repository, definitions));
const port = Number(process.env.KTDIF_PORT || '4173');

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log('ktdif · http://127.0.0.1:' + address.port);
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await definitions.close();
  server.closeAllConnections();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
