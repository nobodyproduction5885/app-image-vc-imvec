import { NextRequest, NextResponse } from 'next/server';

import { extractAuthHeaders } from '../auth';

const RENDER_ORIGIN = process.env.RENDER_ORIGIN ?? 'http://localhost:8787';

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  try {
    const response = await fetch(`${RENDER_ORIGIN}/render/tile${url.search}`, {
      headers: { accept: 'application/octet-stream', ...extractAuthHeaders(request) },
    });
    const buffer = await response.arrayBuffer();
    return new NextResponse(buffer, {
      status: response.status,
      headers: {
        'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'render service unavailable';
    return NextResponse.json({ error: 'render_service_unavailable', message }, { status: 502 });
  }
}
