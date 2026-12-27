import { createServer } from './server.js';

const main = async () => {
  const runtime = createServer();
  try {
    await runtime.start();
  } catch (err) {
    runtime.app.log.error({ err }, 'failed to start imagevc server');
    process.exit(1);
  }
};

void main();
