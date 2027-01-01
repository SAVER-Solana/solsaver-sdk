export interface Options {
  signal?: AbortSignal;
  /** Overall deadline in milliseconds, 1 to 300000. Defaults to 60000. */
  timeoutMs?: number;
}
export interface Summary {
  wallet: string;
  scannedAt?: string;
  reused: boolean;
  /** Coverage of the requested scope. Offline summaries cover quick inventory only. */
  complete: boolean;
  warnings: string[];
  emptyAccounts: number;
  excessAccounts: number;
  emptyLamports: bigint;
  excessLamports: bigint;
  /** Close authority only, never included in the bulk inventory. */
  closeOnlyReviewAccounts: number;
  /** Web review only. May overlap with excess rent. */
  withheldReviewAccounts: number;
  /** Before fees. Excludes protocol findings and native balance. */
  grossLamports: bigint;
  /** True when the stake lookup finished. False means unknown, not zero. */
  stakeChecked: boolean;
  /** Stake accounts with SOL this wallet can withdraw now. */
  stakeAccounts: number;
  /** Withdrawable stake before fees. Not part of grossLamports or bulk claims. */
  stakeLamports: bigint;
  /**
   * What claimDirect from 'solsaver-sdk/direct' can claim, one checked transaction each. lamports is
   * before fees. Quick scans list 'stake-withdraw' only; full scans list every kind.
   */
  claims: readonly {
    kind: ClaimKind;
    account: string;
    lamports: bigint;
  }[];
  deepStatus?: string;
  protocols: { name: string; status: string; findings: number }[];
}
export type ClaimKind =
  | 'stake-withdraw'
  | 'stake-excess'
  | 'mint-excess'
  | 'pump-creator'
  | 'launch-sol'
  | 'dbc-surplus'
  | 'marinade-claim'
  | 'openorders-close'
  | 'marginfi-close'
  | 'mango-close'
  | 'kamino-farm-close'
  | 'jupiter-dca-close'
  | 'jito-claim-close'
  | 'pump-volume-close'
  | 'lut-close'
  | 'buffer-close'
  | 'nonce'
  | 'vote-withdraw'
  | 'candy-withdraw'
  | 'me-escrow-withdraw'
  | 'wsol-unwrap';
export interface Scan extends Summary {
  readonly recoverySummary: {
    readonly complete: boolean;
    /** false: only token accounts and stake were checked (scan). scanFull searches every source. */
    readonly fullScan: boolean;
    readonly bulkCandidateAccounts: number;
    readonly bulkGrossLamports: string;
    readonly protocolRows: number;
    readonly historyRows: number | null;
    readonly quoteRequired: true;
  };
  readonly bulkInventory: BulkInventory;
  prepareBulk(policy: BulkPolicy): Promise<BulkJob>;
  /**
   * Private one-time link. expiresAt is Unix time in milliseconds. With claimAll, the page opens
   * Claim all (the routine claims it groups) after the owner connects the scanned wallet, when the
   * full check is complete; other findings keep their own review in the report. The owner still
   * reviews and approves every transaction in the wallet.
   */
  createReviewLink(
    options?: Options & { attribute?: boolean; claimAll?: boolean },
  ): Promise<{ url: string; expiresAt: number }>;
}
export declare class SolsaverError extends Error {
  constructor(code: string, status?: number, retryAfterMs?: number);
  retryAfterMs?: number;
  code: string;
  status?: number;
}
export declare function scan(
  wallet: string,
  options?: ScanOptions,
): Promise<Scan>;
export declare function summarize(report: unknown): Summary;
export declare function ownerProofMessage(wallet: string, issuedAt: number): Uint8Array;

export interface ScanOptions extends Options {
  integrationKey?: string;
}
export interface FullOptions extends ScanOptions {
  /** Overall deadline in ms. Default 480000, maximum 900000. */
  timeoutMs?: number;
  /**
   * The wallet's own key (a @solana/kit signer). It signs a one-time off-chain text that cannot
   * move funds, so the full scan starts without a browser check.
   */
  signer?: {
    address: string;
    signMessages(
      messages: { content: Uint8Array; signatures: Record<string, unknown> }[],
    ): Promise<Record<string, Uint8Array>[]>;
  };
  /** Optional fresh token from the permitted SOLSAVER scan widget. */
  turnstileToken?: string;
  /** Deliver this one-time URL privately and return promptly. */
  onHumanCheck?: (link: {
    url: string;
    expiresAt: number;
  }) => void | Promise<void>;
  onProgress?: (progress: {
    quickStatus: string;
    deepStatus: string;
    historyStatus?: string;
    modulesFinished: number;
  }) => void;
}
export type Finding = Record<string, unknown>;
export interface RecoveryRoutes {
  readonly complete: boolean;
  /** Candidates only. The server still enforces access, thresholds and fees. */
  readonly hasBulkCandidates: boolean;
  readonly ownerReview: boolean;
  readonly historyRows: number;
  readonly nonceRows: number;
  readonly modules: readonly Readonly<{
    name: string;
    status: 'missing' | 'incomplete' | 'complete';
    findings: number;
    route:
      | 'hold'
      | 'unsupported'
      | 'check-bulk-inventory'
      | 'empty'
      | 'inventory'
      | 'owner-review';
  }>[];
}
export interface FullScan extends Scan {
  readonly routes: RecoveryRoutes;
  /**
   * Deposits in Save (formerly Solend) without a loan, for claimDirect({ kinds: ['save-withdraw'] }).
   * estimatedRaw is in the deposited token's smallest unit, before fees. Never part of SOL totals.
   */
  readonly saveDeposits: readonly {
    readonly kind: 'save-withdraw';
    readonly account: string;
    readonly reserve: string;
    /** True for a deposit receipt held in the wallet, false for a position in Save. */
    readonly receipt: boolean;
    readonly mint: string;
    readonly decimals: number;
    readonly estimatedRaw: bigint;
    /** Part of it is lent out: a withdrawal may pay only part now. */
    readonly limited: boolean;
  }[];
  /**
   * Everything that is paid out in its own tokens: the deposits in Save above, deposits in Kamino
   * without a loan, for claimDirect({ kinds: ['kamino-withdraw'] }), and tokens from trades on
   * Serum v3 and OpenBook v1 that were never moved to the wallet, for
   * claimDirect({ kinds: ['openorders-settle'] }). Never part of SOL totals.
   */
  readonly deposits: readonly (
    | FullScan['saveDeposits'][number]
    | {
        readonly kind: 'kamino-withdraw';
        readonly account: string;
        readonly reserve: string;
        readonly mint: string;
        readonly decimals: number;
        readonly estimatedRaw: bigint;
        /** Part of it is lent out: a withdrawal may pay only part now. */
        readonly limited: boolean;
      }
    | {
        readonly kind: 'openorders-settle';
        readonly account: string;
        readonly source: 'serum-v3' | 'openbook-v1';
        /** Orders still open there. They are cancelled first. */
        readonly openOrders: number;
        /** SOL held by the account. It can be claimed once the tokens are out. */
        readonly lamports: bigint;
        readonly assets: readonly {
          readonly mint: string;
          readonly decimals: number;
          readonly estimatedRaw: bigint;
        }[];
      }
  )[];
  coverage: {
    supported: boolean;
    expected: number;
    received: number;
    missingModules: string[];
    incompleteModules: string[];
  };
  quickComplete: boolean;
  deepStatus: 'complete' | 'partial' | 'paused';
  stopReason: string | null;
  history: {
    status: string;
    findings: Finding[];
    nonces: Finding[];
    errors: string[];
    transactionsRead: number;
    referencesChecked: number;
    referencesFound: number;
  };
  modules: {
    name: string;
    status: string;
    findings: Finding[];
    error?: string;
  }[];
}
/** Request full engine coverage. Monetary totals still cover quick inventory only. */
export declare function scanFull(
  wallet: string,
  options?: FullOptions,
): Promise<FullScan>;

export interface BulkInventory {
  readonly wallet: string;
  readonly accounts: number;
  readonly close: number;
  readonly excess: number;
  readonly grossLamports: bigint;
}
export interface BulkPolicy extends Options {
  /** Maximum service fee in basis points, 0 to 1000. */
  maxFeeBps: number;
  /** Positive estimate threshold. Actual settlement depends on chain state. */
  minEstimatedNetLamports: bigint;
}
export interface BulkQuote extends BulkInventory {
  readonly batches: number;
  readonly serviceFeeBps: number;
  readonly networkReserveLamports: bigint;
  readonly estimatedNetLamports: bigint;
  readonly estimatedServiceLamports: bigint;
  readonly expiresAt: string;
  readonly serviceWallet: string;
}
export interface BulkAccount {
  readonly account: string;
  readonly kind: 'token' | 'token-excess';
}
export interface BulkReceipt {
  state: 'complete' | 'pending' | 'partial' | 'blocked';
  finalizedAccounts: number;
  failedAccounts: number;
  skipped: number;
  grossLamports: bigint;
  serviceLamports: bigint;
  netLamports: bigint;
  networkLamports: bigint;
}
export interface BulkJob {
  readonly estimate: {
    readonly scope: 'bulk';
    readonly grossLamports: string;
    readonly estimatedServiceLamports: string;
    readonly estimatedNetLamports: string;
    readonly networkReserveLamports: string;
    readonly accounts: number;
    readonly batches: number;
    readonly serviceFeeBps: number;
  };
  readonly quote: BulkQuote;
  readonly accounts: readonly BulkAccount[];
  /** Secret capability for the official CLI. Never log it. */
  exportClaimCode(): string;
  exportStatusTicket(): BulkStatusTicket;
  status(options?: Options): Promise<BulkReceipt>;
  /** Live mainnet only. Pass a local Solana Kit signer and an explicit approval policy. */
  execute(options: {
    signer: { readonly address: string; signTransactions: Function };
    rpc: string;
    approve: (
      quote: BulkQuote,
      accounts: readonly BulkAccount[],
    ) => boolean | Promise<boolean>;
    signal?: AbortSignal;
    beforeSign?: (batch: {
      readonly accounts: readonly string[];
      readonly kind: BulkAccount['kind'];
      readonly grossLamports: bigint;
      readonly serviceLamports: bigint;
      readonly networkFeeLamports: bigint;
    }) => boolean | Promise<boolean>;
    beforeSubmit?: (batch: {
      readonly signature: string;
      readonly accounts: readonly string[];
      readonly kind: BulkAccount['kind'];
    }) => boolean | Promise<boolean>;
  }): Promise<BulkReceipt>;
}

export interface BatchOptions extends ScanOptions {
  concurrency?: 1 | 2 | 3 | 4;
  /** How long one wallet may wait in all at the start limit before the batch stops. Default 120000, 0 stops at once. */
  maxRetryWaitMs?: number;
  mode?: 'quick';
}
export interface FullBatchOptions extends ScanOptions {
  concurrency?: 1 | 2 | 3 | 4;
  /** How long one wallet may wait in all at the start limit before the batch stops. Default 120000, 0 stops at once. */
  maxRetryWaitMs?: number;
  mode: 'full';
  onHumanCheck?: (
    wallet: string,
    link: { url: string; expiresAt: number },
  ) => void | Promise<void>;
  onProgress?: (
    wallet: string,
    progress: Parameters<NonNullable<FullOptions['onProgress']>>[0],
  ) => void;
}
/**
 * What a failed scan reports: a SolsaverError, or the DOMException of an abort or timeout, which
 * carries no retry hint or HTTP status.
 */
export type ScanError =
  | SolsaverError
  | (DOMException & { readonly retryAfterMs?: undefined; readonly status?: undefined });
export type BatchItem<T extends Scan = Scan> =
  | { wallet: string; ok: true; result: T }
  | { wallet: string; ok: false; error: ScanError };
export declare function scanMany(
  wallets: readonly string[],
  options: FullBatchOptions,
): AsyncGenerator<BatchItem<FullScan>>;
export declare function scanMany(
  wallets: readonly string[],
  options?: BatchOptions,
): AsyncGenerator<BatchItem>;
export declare function scanMetrics(result: Summary): {
  complete: boolean;
  reused: boolean;
  emptyAccounts: number;
  excessAccounts: number;
  quickGrossLamports: string;
  warningCount: number;
  protocolCount: number;
  protocolFindingCount: number;
  historyFindingCount: number | null;
  nonceCount: number | null;
};

/** Private, JSON-compatible aggregate. Contains a public wallet address. */
export interface ScanCheckpoint {
  reviewDeferred?: boolean;
  fingerprint?: string;
  version: 1;
  mode: 'quick' | 'full';
  wallet: string;
  scannedAt: string;
  quickGrossLamports: string;
  emptyAccounts: number;
  excessAccounts: number;
  historyFindings: number | null;
  nonces: number | null;
  protocols: { name: string; findings: number }[];
}
export interface ChangeOptions {
  previous?: readonly ScanCheckpoint[];
  minIntervalMs?: number;
  minIncreaseLamports?: bigint;
}
export type ChangeItem<T extends Scan = Scan> =
  | {
      kind: 'error';
      wallet: string;
      ok: false;
      alert: false;
      error: ScanError;
    }
  | {
      kind: 'partial' | 'stale';
      wallet: string;
      ok: true;
      alert: false;
      result: T;
    }
  | {
      kind:
        | 'first'
        | 'increase'
        | 'decrease'
        | 'counts-changed'
        | 'findings-changed'
        | 'unchanged';
      wallet: string;
      ok: true;
      alert: boolean;
      result: T;
      checkpoint: ScanCheckpoint;
      deltaLamports: bigint;
      countsChanged: boolean;
      findingsChanged: boolean;
    };
export declare function scanChanges(
  wallets: readonly string[],
  options: FullBatchOptions & ChangeOptions,
): AsyncGenerator<ChangeItem<FullScan>>;
export declare function scanChanges(
  wallets: readonly string[],
  options?: BatchOptions & ChangeOptions,
): AsyncGenerator<ChangeItem>;
export interface BulkStatusTicket {
  readonly version: 1;
  readonly token: string;
  readonly id: string;
  readonly wallet: string;
  readonly serviceWallet: string;
  readonly serviceFeeBps: number;
  readonly accounts: number;
}
export declare function checkBulkStatus(
  ticket: BulkStatusTicket,
  options?: Options,
): Promise<BulkReceipt>;
export interface ApprovalPolicy {
  wallet: string;
  serviceWallet: string;
  allowed: readonly BulkAccount[];
  maxFeeBps: number;
  minEstimatedNetLamports: bigint;
  maxNetworkReserveLamports: bigint;
  expiresAt: number;
}
export declare function createBulkApproval(
  policy: ApprovalPolicy,
): (quote: BulkQuote, accounts: readonly BulkAccount[]) => boolean;
export declare const expectedModules: readonly string[];
export interface SmartOptions extends FullOptions {
  previousFull?: ScanCheckpoint;
  fullIntervalMs?: number;
  activityChanged?: boolean;
  fullBudgetAvailable?: boolean;
}
export declare function scanSmart(
  wallet: string,
  options?: SmartOptions,
): Promise<
  { reason: 'baseline' | 'activity' | 'interval' | 'recent' } & (
    | {
        mode: 'full';
        result: FullScan;
        checkpoint?: ScanCheckpoint;
        fullDeferred: false;
      }
    | { mode: 'quick'; result: Scan; fullDeferred: boolean }
  )
>;
export interface MonitorPolicy {
  minEstimatedNetLamports: bigint;
  networkReserveLamports: bigint;
  cleanupFeeBps?: number;
  recentActivity?: readonly string[];
}
export declare function monitor(
  wallets: readonly string[],
  options: (FullBatchOptions | (ScanOptions & { mode?: 'quick' })) &
    ChangeOptions &
    MonitorPolicy,
): AsyncGenerator<{
  item: ChangeItem<Scan | FullScan>;
  decision: 'hold' | 'active' | 'below-minimum' | 'unchanged' | 'review';
  estimatedQuickNetLamports?: bigint;
}>;

export interface AutoRecoveryPolicy {
  wallet: string;
  serviceWallet: string;
  /** Explicit opt-in. false only prepares a quote. */
  execute: boolean;
  expiresAt: number;
  maxFeeBps: number;
  minEstimatedNetLamports: bigint;
  minBatchNetLamports: bigint;
  maxNetworkLamportsPerRun: bigint;
  maxNetworkLamportsPerDay: bigint;
}
export type AutoRecoveryResult =
  | {
      state:
        | 'active'
        | 'no-eligible-accounts'
        | 'policy-expired'
        | 'scan-unavailable'
        | 'below-minimum'
        | 'scope-refused'
        | 'budget-exhausted';
    }
  | { state: 'preview'; estimate: BulkJob['estimate'] }
  | { state: 'held' | 'settled'; receipt: BulkReceipt };
export interface AutoRecoveryOptions {
  /** Require fresh full coverage before each new quote. Never downgrade to quick. */
  requireFullScan?: boolean;
  /** Immutable counts and review routes. Runs under the wallet lease, before quoting. */
  onCoverage?: (routes: RecoveryRoutes) => void | Promise<void>;
  policy: AutoRecoveryPolicy;
  signer: { readonly address: string; signTransactions: Function };
  rpc: string;
  integrationKey: string;
  stateDir: string;
  fullBudgetAvailable?: boolean;
  signal?: AbortSignal;
  /** Hold the same exclusive lease as the trading strategy until the callback finishes.
   * Return undefined without invoking it when active. Allowed actions must come from local strategy records. */
  withIdleWallet: (
    run: (allowed: readonly BulkAccount[]) => Promise<AutoRecoveryResult>,
  ) => Promise<AutoRecoveryResult | undefined>;
}
export declare function autoRecover(
  options: AutoRecoveryOptions,
): Promise<AutoRecoveryResult>;

/** Read server quota without starting a scan. Never pass integration keys to the browser. */
export declare function getUsage(
  options: Options & { integrationKey: string },
): Promise<
  Readonly<{
    day: string;
    daily: number;
    quick: number;
    full: number;
    remaining: number;
    /** Claims started with this key, finalized batches only. Absent on older servers. */
    revenue?: Readonly<{
      today: RevenueTotals;
      last30Days: RevenueTotals;
    }>;
  }>
>;

export type RevenueTotals = Readonly<{
  jobs: number;
  accounts: number;
  /** SOLSAVER's share. */
  serviceLamports: bigint;
  /** SOL your users received. */
  netLamports: bigint;
}>;

export type WebhookEvent = {
  id: string;
  type: 'bulk.progress' | 'bulk.completed';
  createdAt: string;
  data: {
    jobId: string;
    wallet: string | null;
    accounts: number;
    serviceLamports: string;
    netLamports: string;
    complete: boolean;
  };
};

/** The webhook registered for this key, or null. Server side only. */
export declare function getWebhook(
  options: Options & { integrationKey: string },
): Promise<Readonly<{ url: string; createdAt: string }> | null>;
/** Registers or replaces the key's webhook (public https URL). The secret is shown only once. */
export declare function setWebhook(
  url: string,
  options: Options & { integrationKey: string },
): Promise<Readonly<{ url: string; secret: string }>>;
export declare function removeWebhook(
  options: Options & { integrationKey: string },
): Promise<void>;
/** Verifies the x-solsaver-signature header over the raw body and returns the event. */
export declare function verifyWebhook(
  rawBody: string | Uint8Array,
  /** Pass req.headers['x-solsaver-signature'] as it is; anything but one string is refused. */
  signatureHeader: string | readonly string[] | undefined,
  secret: string,
  options?: { toleranceSeconds?: number; now?: number },
): WebhookEvent;
