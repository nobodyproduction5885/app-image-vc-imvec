import type { NextRequest } from 'next/server';

const DEFAULT_HEADER = 'x-api-key';
const headerName = (process.env.RENDER_API_KEY_HEADER ?? DEFAULT_HEADER).toLowerCase();

export const extractAuthHeaders = (request: NextRequest): Record<string, string> => {
  const headers: Record<string, string> = {};
  const explicitHeader = request.headers.get(headerName) ?? request.headers.get(DEFAULT_HEADER);
  if (explicitHeader) {
    headers[headerName] = explicitHeader;
  }
  const authorization = request.headers.get('authorization');
  if (authorization) {
    headers.authorization = authorization;
  }
  return headers;
};
