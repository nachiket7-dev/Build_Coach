import { loadConfig } from './config.js';
import { createServer } from './app.js';

const config = loadConfig();
const server = await createServer({ config, logger: true });

try {
  await server.app.listen({ port: config.port, host: config.host });
} catch (error) {
  server.app.log.error(error);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void server.idle().then(() => server.close()).then(() => process.exit(0));
  });
}
