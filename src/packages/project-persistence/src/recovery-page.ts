import type { RecoveryCandidate } from './contracts.js';

/** A bounded page. Rejected records remain on disk and never hide healthy candidates. */
export interface RecoveryPage {
  readonly candidates: readonly RecoveryCandidate[];
  readonly rejected: readonly {
    readonly entryName: string;
    readonly code: string;
  }[];
  readonly nextCursor: string | null;
}

export interface RecoveryPageProvider {
  listRecoveryPage(cursor?: string | null): Promise<RecoveryPage>;
}
