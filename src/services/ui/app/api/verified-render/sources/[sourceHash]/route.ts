import type { NextRequest } from 'next/server';

import { proxyVerifiedSourceUpload } from '../../proxy';

interface SourceRouteContext {
  readonly params: Promise<{
    readonly sourceHash: string;
  }>;
}

export const PUT = async (request: NextRequest, context: SourceRouteContext) => {
  const { sourceHash } = await context.params;
  return proxyVerifiedSourceUpload(request, sourceHash);
};
