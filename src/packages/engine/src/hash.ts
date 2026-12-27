import { createHash } from 'crypto';

export const sha256hex = (bytes: string | Uint8Array | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');
