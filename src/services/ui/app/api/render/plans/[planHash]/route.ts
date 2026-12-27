import { NextRequest, NextResponse } from 'next/server';

import { extractAuthHeaders } from '../../auth';

const RENDER_ORIGIN = process.env.RENDER_ORIGIN ?? 'http://localhost:8787';

const forwardRequest = async (
  request: NextRequest,
  planHash: string,
  init: RequestInit,
): Promise<NextResponse> => {
  const upstreamUrl = new URL(`/render/plans/${encodeURIComponent(planHash)}`, RENDER_ORIGIN);
  try {
    const response = await fetch(upstreamUrl, {
      ...init,
      headers: {
        accept: 'application/json',
        ...extractAuthHeaders(request),
        ...(init.headers as Record<string, string> | undefined),
      },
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
};

interface PlanRouteContext {
  readonly params: Promise<{ readonly planHash: string }>;
}

export async function GET(request: NextRequest, context: PlanRouteContext) {
  const planHash = (await context.params)?.planHash;
  if (!planHash) {
    return NextResponse.json({ error: 'planHash_required' }, { status: 400 });
  }
  return forwardRequest(request, planHash, { method: 'GET' });
}

export async function DELETE(request: NextRequest, context: PlanRouteContext) {
  const planHash = (await context.params)?.planHash;
  if (!planHash) {
    return NextResponse.json({ error: 'planHash_required' }, { status: 400 });
  }
  return forwardRequest(request, planHash, { method: 'DELETE' });
}
