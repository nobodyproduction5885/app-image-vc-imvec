export type ScaffoldKind = 'plugin' | 'service';

export interface ScaffoldOptions {
  readonly name: string;
}

const toPascalCase = (value: string): string =>
  value
    .split(/[\W_]+/)
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join('');

const pluginTemplate = (name: string): string => {
  const pascal = toPascalCase(name);
  return `import type { RendererPlugin } from '@imagevc/engine';

export interface ${pascal}PluginOptions {
  readonly log: (message: string, context?: Record<string, unknown>) => void;
}

export const create${pascal}Plugin = ({ log }: ${pascal}PluginOptions): RendererPlugin => ({
  name: '${name}',
  async onWarm(payload) {
    log('plan warmed', { plan: payload.plan.hash, target: payload.target });
  },
  async onTileRendered(payload) {
    log('tile rendered', {
      plan: payload.plan.hash,
      tile: payload.tile,
      cacheHit: payload.cacheHit,
    });
  },
});
`;
};

const serviceTemplate = (name: string): string => {
  const pascal = toPascalCase(name);
  return `import Fastify from 'fastify';

export const create${pascal}Service = () => {
  const app = Fastify({ logger: true });

  app.get('/healthz', async () => ({ ok: true }));

  return app;
};

if (require.main === module) {
  const service = create${pascal}Service();
  service.listen({ port: Number(process.env.PORT ?? 3000), host: '127.0.0.1' }).catch((err) => {
    service.log.error(err, '${pascal} service failed to start');
    process.exit(1);
  });
}
`;
};

export const generateScaffold = (kind: ScaffoldKind, options: ScaffoldOptions): string => {
  if (!options.name) {
    throw new Error('Scaffold name is required');
  }

  switch (kind) {
    case 'plugin':
      return pluginTemplate(options.name);
    case 'service':
      return serviceTemplate(options.name);
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unsupported scaffold kind: ${exhaustive}`);
    }
  }
};
