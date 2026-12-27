import { NextRequest, NextResponse } from 'next/server';

import { extractAuthHeaders } from '../../../auth';

const RENDER_ORIGIN = process.env.RENDER_ORIGIN ?? 'http://localhost:8787';

interface PlanRouteContext {
  readonly params: Promise<{ readonly planHash: string }>;
}

export async function POST(request: NextRequest, context: PlanRouteContext) {
  const planHash = (await context.params)?.planHash;
  if (!planHash) {
    return NextResponse.json({ error: 'planHash_required' }, { status: 400 });
  }
  const upstreamUrl = new URL(
    `/render/plans/${encodeURIComponent(planHash)}/refresh`,
    RENDER_ORIGIN,
  );
  try {
    const response = await fetch(upstreamUrl, {
      method: 'POST',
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
