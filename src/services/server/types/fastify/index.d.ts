declare module 'fastify' {
  export interface FastifyLogger {
    child(bindings: Record<string, unknown>): FastifyLogger;
    debug(...args: unknown[]): void;
    error(...args: unknown[]): void;
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
  }

  export interface FastifyRequest {
    body?: unknown;
    query?: unknown;
    params?: unknown;
    headers: Record<string, string | string[] | undefined>;
    log: FastifyLogger;
    method: string;
    url: string;
    routerPath?: string;
    routeOptions: { url?: string };
    metricsStart?: bigint;
  }

  export interface FastifyReply {
    status(code: number): FastifyReply;
    code(code: number): FastifyReply;
    send(payload?: unknown): FastifyReply;
    header(name: string, value: string): FastifyReply;
    statusCode: number;
  }

  export type FastifyRequestHandler = (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<unknown> | unknown;

  export type onRequestAsyncHookHandler = (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<unknown>;

  export interface FastifyInjectOptions {
    method: string;
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
    remoteAddress?: string;
  }

  export interface LightMyRequestResponse {
    statusCode: number;
    headers: Record<string, string | undefined>;
    body: string;
    payload: string;
    rawPayload: Buffer;
    json<T = any>(): T;
  }

  export interface ContentTypeParserDoneFunction {
    (error: Error | null, body?: unknown): void;
  }

  export interface FastifyError extends Error {
    code?: string;
    statusCode?: number;
  }

  export interface FastifyInstance {
    log: FastifyLogger;
    register<TOptions>(
      plugin: (instance: FastifyInstance, options: TOptions) => Promise<void> | void,
      options?: TOptions,
    ): Promise<void> | void;
    addHook(name: 'onClose', hook: () => Promise<void> | void): void;
    addHook(name: 'onRequest' | 'onResponse', hook: FastifyRequestHandler): void;
    addContentTypeParser(
      contentType: string | readonly string[],
      options: { parseAs?: 'string' | 'buffer'; bodyLimit?: number },
      parser: (
        request: FastifyRequest,
        body: string | Buffer,
        done: ContentTypeParserDoneFunction,
      ) => void,
    ): void;
    setErrorHandler(
      handler: (
        error: FastifyError,
        request: FastifyRequest,
        reply: FastifyReply,
      ) => Promise<unknown> | unknown,
    ): void;
    get(path: string, handler: FastifyRequestHandler): void;
    get(path: string, options: Record<string, unknown>, handler: FastifyRequestHandler): void;
    post(path: string, handler: FastifyRequestHandler): void;
    post(path: string, options: Record<string, unknown>, handler: FastifyRequestHandler): void;
    delete(path: string, handler: FastifyRequestHandler): void;
    delete(path: string, options: Record<string, unknown>, handler: FastifyRequestHandler): void;
    put(path: string, handler: FastifyRequestHandler): void;
    put(path: string, options: Record<string, unknown>, handler: FastifyRequestHandler): void;
    inject(options: FastifyInjectOptions | string): Promise<LightMyRequestResponse>;
    ready(): Promise<void>;
    close(): Promise<void>;
    listen(options: { port: number; host?: string }): Promise<void>;
  }

  export interface FastifyServerOptions {
    logger?: boolean | FastifyLogger;
    bodyLimit?: number;
    trustProxy?: boolean | string | string[] | number | ((address: string, hop: number) => boolean);
  }

  export type FastifyOptions = FastifyServerOptions;

  function Fastify(options?: FastifyServerOptions): FastifyInstance;

  export type FastifyPlugin<TOptions = Record<string, unknown>> = (
    instance: FastifyInstance,
    options: TOptions,
  ) => Promise<void> | void;

  export default Fastify;
}
