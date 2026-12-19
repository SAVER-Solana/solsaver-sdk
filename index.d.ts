export interface Options {
  signal?: AbortSignal;
  /** Overall deadline in milliseconds, 1 to 300000. Defaults to 60000. */
  timeoutMs?: number;
}
export interface Summary {
  wallet: string;
  scannedAt?: string;
  reused: boolean;
  /** Coverage of quick inventory only. */
  complete: boolean;
  warnings: string[];
  emptyAccounts: number;
  excessAccounts: number;
  emptyLamports: bigint;
  excessLamports: bigint;
  /** Before fees. Excludes protocol findings and native balance. */
  grossLamports: bigint;
  deepStatus?: string;
  protocols: { name: string; status: string; findings: number }[];
}
export interface Scan extends Summary {
  /** Private one-time link. expiresAt is Unix time in milliseconds. */
  createReviewLink(options?: Options): Promise<{ url: string; expiresAt: number }>;
}
export declare class SolsaverError extends Error {
  constructor(code: string, status?: number);
  code: string;
  status?: number;
}
export declare function scan(wallet: string, options?: Options): Promise<Scan>;
export declare function summarize(report: unknown): Summary;
