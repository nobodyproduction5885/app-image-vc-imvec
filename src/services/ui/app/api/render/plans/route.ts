import { NextRequest, NextResponse } from 'next/server';

import { extractAuthHeaders } from '../auth';

const RENDER_ORIGIN = process.env.RENDER_ORIGIN ?? 'http://localhost:8787';

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const planHash = url.searchParams.get('planHash');
  const upstreamUrl = new URL('/render/plans', RENDER_ORIGIN);
  if (planHash) {
    upstreamUrl.searchParams.set('planHash', planHash);
  }

  try {
    const response = await fetch(upstreamUrl, {
      method: 'GET',
      headers: { accept: 'application/json', ...extractAuthHeaders(request) },
    });
    const text = await response.text();
    return new NextResponse(text, {
      status: response.status,
      headers: { 'content-type': response.headers.get('content-type') ?? 'application/json' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'render service unavailable';
    return NextResponse.json({ error: 'render_service_unavailable', message }, { status: 502 });
  }
}
