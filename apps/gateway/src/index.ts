import { loadGatewayConfig } from './config.js';
import { buildGatewayApp } from './app.js';

async function main(): Promise<void> {
  const config = loadGatewayConfig(process.env);
  const app = await buildGatewayApp({ config });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down gateway gracefully');
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error(err, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    {
      host: config.host,
      port: config.port,
      nodeEnv: config.nodeEnv,
      databaseConfigured: Boolean(config.databaseUrl),
    },
    'Inkwash Gateway listening',
  );
}

main().catch((err: unknown) => {
  console.error(
    'Failed to start Inkwash Gateway:',
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
});
