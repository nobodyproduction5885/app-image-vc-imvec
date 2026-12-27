import { NextRequest, NextResponse } from 'next/server';

import { extractAuthHeaders } from './auth';

const RENDER_ORIGIN = process.env.RENDER_ORIGIN ?? 'http://localhost:8787';

export async function POST(request: NextRequest) {
  const body = await request.text();
  try {
    const response = await fetch(`${RENDER_ORIGIN}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...extractAuthHeaders(request) },
      body,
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
