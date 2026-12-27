import type { NextRequest } from 'next/server';

import { proxyVerifiedRevisionRender } from '../../../../proxy';

interface RevisionRouteContext {
  readonly params: Promise<{
    readonly sourceHash: string;
    readonly revisionId: string;
  }>;
}

export const POST = async (request: NextRequest, context: RevisionRouteContext) => {
  const { sourceHash, revisionId } = await context.params;
  return proxyVerifiedRevisionRender(request, sourceHash, revisionId);
};
