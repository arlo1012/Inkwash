import { loadGatewayConfig } from './config.js';
import { buildGatewayApp } from './app.js';
import { createDefaultOAuthRegistry } from './security/oauth/index.js';

async function main(): Promise<void> {
  const config = loadGatewayConfig(process.env);
  const oauthRegistry = createDefaultOAuthRegistry(config);
  const app = await buildGatewayApp({ config, oauthRegistry });

  const shutdown = async (signal: string) => {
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
      authRequired: config.authRequired,
      enabledOAuthProviders: oauthRegistry.listEnabled().map((p) => p.meta.id),
      deaiConfigured: Boolean(config.deai.apiKey),
    },
    'De-AI Studio Gateway listening',
  );
}

void main();
