declare module '@fastify/cors' {
  import type { FastifyPlugin } from 'fastify';

  export interface FastifyCorsOptions {
    origin?:
      | boolean
      | string
      | RegExp
      | ((origin: string, cb: (err: Error | null, allow?: boolean) => void) => void);
  }

  const plugin: FastifyPlugin<FastifyCorsOptions>;
  export default plugin;
}
