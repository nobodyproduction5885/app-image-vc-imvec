import { NextResponse } from 'next/server';

import { parseRevisionId } from '../../../../../packages/engine/src/revisionIdentity';
import { parseHash } from '../../../../../packages/engine/src/types';

export const MAX_VERIFIED_RENDER_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_VERIFIED_RENDER_REQUEST_BYTES = 64 * 1024 * 1024;
export const MAX_VERIFIED_RENDER_RESPONSE_BYTES = 128 * 1024 * 1024;

const DEFAULT_RENDER_ORIGIN = 'http://localhost:8787';
const DEFAULT_API_KEY_HEADER = 'x-api-key';
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_API_KEY_HEADERS = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'host',
  'if-none-match',
  'proxy-authorization',
  'transfer-encoding',
]);
const RENDER_RESPONSE_HEADER_ALLOWLIST = [
  'content-type',
  'content-length',
  'cache-control',
  'etag',
  'x-imagevc-source-hash',
  'x-imagevc-revision-id',
  'x-imagevc-snapshot-id',
  'x-imagevc-renderer-semantics',
  'x-trace-id',
] as const;

export interface VerifiedRenderProxyConfig {
  readonly origin: string;
  readonly apiKey?: string;
  readonly apiKeyHeader: string;
}

export interface VerifiedRenderProxyEnvironment {
  readonly [name: string]: string | undefined;
  readonly RENDER_ORIGIN?: string;
  readonly RENDER_API_KEY?: string;
  readonly RENDER_API_KEY_HEADER?: string;
}

class ProxyRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const errorResponse = (status: number, error: string, message: string): NextResponse =>
  NextResponse.json({ error, message }, { status });

const configurationError = (): NextResponse =>
  errorResponse(
    500,
    'render_proxy_configuration_invalid',
    'The verified render proxy is not configured correctly.',
  );

const serviceUnavailable = (): NextResponse =>
  errorResponse(502, 'render_service_unavailable', 'The verified render service is unavailable.');

const normalizeOrigin = (value: string | undefined): string => {
  const candidate = (value ?? DEFAULT_RENDER_ORIGIN).trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('RENDER_ORIGIN must be a valid HTTP or HTTPS origin.');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.pathname !== '/' ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new Error('RENDER_ORIGIN must be an HTTP or HTTPS origin without credentials or a path.');
  }
  return parsed.origin;
};

const normalizeHeaderName = (value: string | undefined): string => {
  const candidate = (value ?? DEFAULT_API_KEY_HEADER).trim().toLowerCase();
  if (
    candidate.length === 0 ||
    !HEADER_NAME_PATTERN.test(candidate) ||
    FORBIDDEN_API_KEY_HEADERS.has(candidate)
  ) {
    throw new Error('RENDER_API_KEY_HEADER must be a safe HTTP credential header name.');
  }
  return candidate;
};

export const resolveVerifiedRenderProxyConfig = (
  env: VerifiedRenderProxyEnvironment = process.env,
): VerifiedRenderProxyConfig => {
  const apiKey = env.RENDER_API_KEY?.trim();
  const base = {
    origin: normalizeOrigin(env.RENDER_ORIGIN),
    apiKeyHeader: normalizeHeaderName(env.RENDER_API_KEY_HEADER),
  };
  return apiKey
    ? {
        ...base,
        apiKey,
      }
    : base;
};

const credentialHeaders = (request: Request, config: VerifiedRenderProxyConfig): Headers => {
  const headers = new Headers();
  const authorizationWasSupplied = request.headers.has('authorization');
  const configuredKeyWasSupplied = request.headers.has(config.apiKeyHeader);
  const defaultKeyWasSupplied =
    config.apiKeyHeader !== DEFAULT_API_KEY_HEADER && request.headers.has(DEFAULT_API_KEY_HEADER);

  if (authorizationWasSupplied) {
    headers.set('authorization', request.headers.get('authorization') ?? '');
  }
  if (configuredKeyWasSupplied || defaultKeyWasSupplied) {
    headers.set(
      config.apiKeyHeader,
      request.headers.get(config.apiKeyHeader) ?? request.headers.get(DEFAULT_API_KEY_HEADER) ?? '',
    );
  }

  if (authorizationWasSupplied || configuredKeyWasSupplied || defaultKeyWasSupplied) {
    return headers;
  }
  if (config.apiKey !== undefined) {
    headers.set(config.apiKeyHeader, config.apiKey);
  }
  return headers;
};

const contentTypeEssence = (value: string | null): string | null => {
  if (value === null) {
    return null;
  }
  return value.split(';', 1)[0]?.trim().toLowerCase() ?? null;
};

const requireContentType = (request: Request, expected: string): void => {
  if (contentTypeEssence(request.headers.get('content-type')) !== expected) {
    throw new ProxyRequestError(415, 'unsupported_media_type', `Content-Type must be ${expected}.`);
  }
};

const declaredContentLength = (headers: Headers): number | undefined => {
  const raw = headers.get('content-length');
  if (raw === null) {
    return undefined;
  }
  if (!/^(0|[1-9]\d*)$/.test(raw.trim())) {
    throw new ProxyRequestError(400, 'invalid_request', 'Content-Length must be a safe integer.');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new ProxyRequestError(400, 'invalid_request', 'Content-Length must be a safe integer.');
  }
  return value;
};

const readBoundedRequestBytes = async (
  request: Request,
  maximumBytes: number,
  tooLargeCode: string,
): Promise<Uint8Array> => {
  const declared = declaredContentLength(request.headers);
  if (declared !== undefined && declared > maximumBytes) {
    throw new ProxyRequestError(413, tooLargeCode, 'The request body exceeds the supported limit.');
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > maximumBytes) {
    throw new ProxyRequestError(413, tooLargeCode, 'The request body exceeds the supported limit.');
  }
  return bytes;
};

const parseSourceHashPath = (value: string): string => {
  try {
    return parseHash(value);
  } catch {
    throw new ProxyRequestError(
      400,
      'invalid_source_hash',
      'The source hash path parameter is invalid.',
    );
  }
};

const parseRevisionIdPath = (value: string): string => {
  try {
    return parseRevisionId(value);
  } catch {
    throw new ProxyRequestError(
      400,
      'invalid_revision_id',
      'The revision ID path parameter is invalid.',
    );
  }
};

const responseHeaders = (upstream: Response, renderResponse: boolean): Headers => {
  const headers = new Headers();
  const allowed = renderResponse ? RENDER_RESPONSE_HEADER_ALLOWLIST : (['content-type'] as const);
  for (const name of allowed) {
    const value = upstream.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  if (!headers.has('content-type') && upstream.status !== 204 && upstream.status !== 304) {
    headers.set('content-type', 'application/json');
  }
  return headers;
};

const readBoundedUpstreamBytes = async (
  upstream: Response,
  maximumBytes: number,
): Promise<Uint8Array> => {
  let declared: number | undefined;
  try {
    declared = declaredContentLength(upstream.headers);
  } catch {
    throw new ProxyRequestError(
      502,
      'render_response_invalid',
      'The verified render service returned an invalid response.',
    );
  }
  if (declared !== undefined && declared > maximumBytes) {
    throw new ProxyRequestError(
      502,
      'render_response_too_large',
      'The verified render response exceeds the supported limit.',
    );
  }
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (bytes.byteLength > maximumBytes) {
    throw new ProxyRequestError(
      502,
      'render_response_too_large',
      'The verified render response exceeds the supported limit.',
    );
  }
  return bytes;
};

const forwardUpstreamResponse = async (
  upstream: Response,
  renderResponse: boolean,
): Promise<NextResponse> => {
  const headers = responseHeaders(upstream, renderResponse);
  if (upstream.status === 204 || upstream.status === 205 || upstream.status === 304) {
    return new NextResponse(null, { status: upstream.status, headers });
  }
  const bytes = await readBoundedUpstreamBytes(upstream, MAX_VERIFIED_RENDER_RESPONSE_BYTES);
  return new NextResponse(Uint8Array.from(bytes), {
    status: upstream.status,
    headers,
  });
};

const getConfig = (): VerifiedRenderProxyConfig | NextResponse => {
  try {
    return resolveVerifiedRenderProxyConfig();
  } catch {
    return configurationError();
  }
};

const handleRequestError = (error: unknown): NextResponse | undefined =>
  error instanceof ProxyRequestError
    ? errorResponse(error.status, error.code, error.message)
    : undefined;

export const proxyVerifiedSourceUpload = async (
  request: Request,
  rawSourceHash: string,
): Promise<NextResponse> => {
  const config = getConfig();
  if (config instanceof NextResponse) {
    return config;
  }

  let sourceHash: string;
  let bytes: Uint8Array;
  try {
    sourceHash = parseSourceHashPath(rawSourceHash);
    requireContentType(request, 'image/png');
    bytes = await readBoundedRequestBytes(
      request,
      MAX_VERIFIED_RENDER_SOURCE_BYTES,
      'source_too_large',
    );
    if (bytes.byteLength === 0) {
      throw new ProxyRequestError(400, 'source_required', 'A PNG source body is required.');
    }
  } catch (error) {
    return (
      handleRequestError(error) ?? errorResponse(400, 'invalid_request', 'The request failed.')
    );
  }

  const headers = credentialHeaders(request, config);
  headers.set('content-type', 'image/png');
  headers.set('accept', 'application/json');

  let upstream: Response;
  try {
    upstream = await fetch(
      new URL(`/render/sources/${encodeURIComponent(sourceHash)}`, config.origin),
      {
        method: 'PUT',
        headers,
        body: Uint8Array.from(bytes).buffer,
        redirect: 'manual',
        signal: request.signal,
      },
    );
  } catch {
    return serviceUnavailable();
  }

  try {
    return await forwardUpstreamResponse(upstream, false);
  } catch (error) {
    return handleRequestError(error) ?? serviceUnavailable();
  }
};

export const proxyVerifiedRevisionRender = async (
  request: Request,
  rawSourceHash: string,
  rawRevisionId: string,
): Promise<NextResponse> => {
  const config = getConfig();
  if (config instanceof NextResponse) {
    return config;
  }

  let sourceHash: string;
  let revisionId: string;
  let bytes: Uint8Array;
  try {
    sourceHash = parseSourceHashPath(rawSourceHash);
    revisionId = parseRevisionIdPath(rawRevisionId);
    requireContentType(request, 'application/json');
    bytes = await readBoundedRequestBytes(
      request,
      MAX_VERIFIED_RENDER_REQUEST_BYTES,
      'request_too_large',
    );
    if (bytes.byteLength === 0) {
      throw new ProxyRequestError(400, 'invalid_request', 'A repository request body is required.');
    }
  } catch (error) {
    return (
      handleRequestError(error) ?? errorResponse(400, 'invalid_request', 'The request failed.')
    );
  }

  const headers = credentialHeaders(request, config);
  headers.set('content-type', 'application/json');
  headers.set('accept', 'image/png, application/json');
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch !== null) {
    headers.set('if-none-match', ifNoneMatch);
  }

  let upstream: Response;
  try {
    upstream = await fetch(
      new URL(
        `/render/sources/${encodeURIComponent(sourceHash)}/revisions/${encodeURIComponent(
          revisionId,
        )}`,
        config.origin,
      ),
      {
        method: 'POST',
        headers,
        body: Uint8Array.from(bytes).buffer,
        redirect: 'manual',
        signal: request.signal,
      },
    );
  } catch {
    return serviceUnavailable();
  }

  try {
    return await forwardUpstreamResponse(upstream, true);
  } catch (error) {
    return handleRequestError(error) ?? serviceUnavailable();
  }
};
