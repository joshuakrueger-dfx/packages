/**
 * Contract of DFXswiss/wallet-api, reached through the DFX API host under `/v1/wallet/*` (front-api routes
 * that prefix to wallet-api, everything else to the DFX backend). wallet-api sessions are wallet sessions,
 * not DFX customer sessions: a wallet token is never sent to the backend and a customer token never to
 * wallet-api. Errors are `{ statusCode, code, message }` and surface as `ApiException` with `code` set.
 */

/** Bitcoin networks of the wallet-api Bitcoin endpoints. `BitcoinRegtest` never answers on PRD. */
export type WalletBitcoinBlockchain = 'Bitcoin' | 'BitcoinTestnet4' | 'BitcoinRegtest';

/** Chains of `PUT /wallet/addresses` (`UpsertAddressDto.chain`). */
export type WalletChainId = 'bitcoin' | 'ethereum' | 'spark';

/** Fiat currencies of the wallet-api history endpoints (lowercase, as on the wire). */
export type WalletFiatCurrency = 'chf' | 'eur' | 'usd';

/** Periods of the wallet-api history endpoints. */
export type WalletHistoryPeriod = '1d' | '1w' | '1m' | '1y' | 'all';

/**
 * One caller-supplied path segment of a wallet-api route, percent-encoded. A segment that a URL parser treats as `.` or
 * `..` (also written `%2e`, in any case) is refused: once `fetch` resolves the URL it would lead out of `wallet/`.
 */
export function walletSegment(value: string): string {
  const encoded = encodeURIComponent(value);
  if (/^(?:\.|%2e){1,2}$/i.test(encoded)) {
    throw new Error(`Path segment leaves wallet-api: ${value}`);
  }
  return encoded;
}

/**
 * The Esplora path of `WalletApiUrl.esplora`, kept below `wallet/esplora/<blockchain>/`: leading slashes are dropped
 * and every segment goes through {@link walletSegment}, so `..`, `?` and `#` cannot change the route.
 */
export function walletEsploraPath(path: string): string {
  try {
    return path
      .replace(/^\/+/, '')
      .split('/')
      .map((segment) => walletSegment(segment))
      .join('/');
  } catch {
    throw new Error(`Esplora path leaves wallet-api: ${path}`);
  }
}

/** Routes of wallet-api, relative to the versioned DFX API URL (`/v1`). */
export const WalletApiUrl = {
  registerBegin: 'wallet/register/begin',
  registerFinish: 'wallet/register/finish',
  authenticateBegin: 'wallet/authenticate/begin',
  authenticateFinish: 'wallet/authenticate/finish',
  revokeBegin: 'wallet/revoke/begin',
  revokeFinish: 'wallet/revoke/finish',
  credentials: 'wallet/credentials',
  logout: 'wallet/logout',
  // The reload secret of the session (`sessionReloadSecret`).
  sessionReloadSecret: 'wallet/session/reload-secret',
  addresses: 'wallet/addresses',
  config: 'wallet/config',
  chains: 'wallet/chains',
  list: (id: string) => `wallet/lists/${walletSegment(id)}`,
  prices: 'wallet/prices',
  btcPriceHistory: (currency: WalletFiatCurrency, period: WalletHistoryPeriod) =>
    `wallet/prices/btc/history?currency=${encodeURIComponent(currency)}&period=${encodeURIComponent(period)}`,
  btcValue: (sats: string, currency: WalletFiatCurrency, blockchain?: WalletBitcoinBlockchain) =>
    `wallet/prices/btc/value?sats=${encodeURIComponent(sats)}&currency=${encodeURIComponent(currency)}${
      blockchain === undefined ? '' : `&blockchain=${encodeURIComponent(blockchain)}`
    }`,
  ensAddress: 'wallet/ens/address',
  ensName: 'wallet/ens/name',
  lnurl: 'wallet/lnurl',
  // The LNURL lookups of scan to pay (switch `walletLookups.lnurl` of wallet-api).
  lnurlLookups: 'wallet/lnurl/lookups',
  lnurlLookup: (id: string, waitSeconds?: number) =>
    `wallet/lnurl/lookups/${walletSegment(id)}${
      waitSeconds === undefined ? '' : `?waitSeconds=${encodeURIComponent(String(waitSeconds))}`
    }`,
  lnurlLookupRenew: (id: string) => `wallet/lnurl/lookups/${walletSegment(id)}/renew`,
  lightningAddress: (address: string) => `wallet/lightning-address/${walletSegment(address)}`,
  diagnostics: 'wallet/diagnostics',
  esplora: (blockchain: WalletBitcoinBlockchain, path: string) =>
    `wallet/esplora/${walletSegment(blockchain)}/${walletEsploraPath(path)}`,
  evmRpc: (chainId: number | string) => `wallet/evm/${walletSegment(String(chainId))}/rpc`,
  bitcoinAccount: (blockchain: WalletBitcoinBlockchain) => `wallet/bitcoin/${walletSegment(blockchain)}/account`,
  bitcoinFees: (blockchain: WalletBitcoinBlockchain) => `wallet/bitcoin/${walletSegment(blockchain)}/fees`,
  bitcoinPrepare: (blockchain: WalletBitcoinBlockchain) => `wallet/bitcoin/${walletSegment(blockchain)}/prepare`,
  bitcoinSubmit: (blockchain: WalletBitcoinBlockchain) => `wallet/bitcoin/${walletSegment(blockchain)}/submit`,
  bitcoinCancelPrepare: (blockchain: WalletBitcoinBlockchain, prepareId: string) =>
    `wallet/bitcoin/${walletSegment(blockchain)}/prepare/${walletSegment(prepareId)}/cancel`,
  // Cancelling a sent payment with a replacement (`bitcoinCancel`).
  bitcoinPrepareCancel: (blockchain: WalletBitcoinBlockchain, txid: string) =>
    `wallet/bitcoin/${walletSegment(blockchain)}/outgoing/${walletSegment(txid)}/cancel`,
  bitcoinBalanceHistory: (blockchain: WalletBitcoinBlockchain) =>
    `wallet/bitcoin/${walletSegment(blockchain)}/balance-history`,
  bitcoinDescriptor: (blockchain: WalletBitcoinBlockchain) => `wallet/bitcoin/${walletSegment(blockchain)}/descriptor`,
  importedSeeds: 'wallet/imported-seeds',
  importedSeedSlots: (id: string) => `wallet/imported-seeds/${walletSegment(id)}/slots`,
  importedSeedDelete: (id: string) => `wallet/imported-seeds/${walletSegment(id)}/delete`,
  importedSeedSlotDelete: (id: string, slotId: string) =>
    `wallet/imported-seeds/${walletSegment(id)}/slots/${walletSegment(slotId)}/delete`,
  sparkIdentityChallenge: 'wallet/spark/identity-challenge',
  sparkSession: 'wallet/spark/session',
  sparkState: 'wallet/spark/state',
  sparkSignRequests: 'wallet/spark/sign-requests',
  sparkSignRequestAnswer: (id: string) => `wallet/spark/sign-requests/${walletSegment(id)}/answer`,
  sparkSignRequestRefusal: (id: string) => `wallet/spark/sign-requests/${walletSegment(id)}/refusal`,
  sparkPayments: 'wallet/spark/payments',
  sparkReceives: 'wallet/spark/receive',
  sparkReceive: (id: string) => `wallet/spark/receive/${walletSegment(id)}`,
  sparkSends: 'wallet/spark/send',
  sparkSend: (id: string) => `wallet/spark/send/${walletSegment(id)}`,
  sparkSendSignature: (id: string) => `wallet/spark/send/${walletSegment(id)}/signature`,
  sparkSendRefusal: (id: string) => `wallet/spark/send/${walletSegment(id)}/refusal`,
  sparkSendRenew: (id: string) => `wallet/spark/send/${walletSegment(id)}/renew`,
  sparkSendConfirm: (id: string) => `wallet/spark/send/${walletSegment(id)}/confirm`,
  /** `GET`: the sends that are not final, and those that became final in the last 24 hours. */
  sparkSendList: 'wallet/spark/sends',
  // What a scanned, pasted or typed text is and which family pays it (`destinationCheck`).
  destination: 'wallet/destination',
  // "Passkey before every payment" (`paymentConfirmation`).
  paymentConfirmation: 'wallet/payment-confirmation',
  paymentConfirmationSettingBegin: 'wallet/payment-confirmation/setting/begin',
  paymentConfirmationSetting: 'wallet/payment-confirmation/setting',
  paymentConfirmationBegin: 'wallet/payment-confirmation/begin',
  sparkLightningAddress: 'wallet/spark/lightning-address',
  // Asset registry (switch `assetList`), portfolio (`portfolioHistory`), chain receipts (`chainReceipts`).
  assets: 'wallet/assets',
  portfolio: 'wallet/portfolio',
  portfolioHistory: 'wallet/portfolio/history',
  bitcoinTransactionReceipt: (blockchain: WalletBitcoinBlockchain, txid: string) =>
    `wallet/bitcoin/${walletSegment(blockchain)}/transactions/${walletSegment(txid)}/receipt`,
  // Password wallet (`passwordWallet`).
  seed: 'wallet/seed',
  seedPasswordBegin: 'wallet/seed/password/begin',
  seedPassword: 'wallet/seed/password',
  // Wallet management (`walletManagement`).
  wallets: 'wallet/wallets',
  walletsAddresses: 'wallet/wallets/addresses',
  walletsXpub: 'wallet/wallets/xpub',
  walletsXpubCandidates: 'wallet/wallets/xpub/candidates',
  walletsDescriptor: 'wallet/wallets/descriptor',
  walletsPrivateKey: 'wallet/wallets/private-key',
  walletSlots: (id: string) => `wallet/wallets/${walletSegment(id)}/slots`,
  walletSlotDelete: (id: string, slotId: string) =>
    `wallet/wallets/${walletSegment(id)}/slots/${walletSegment(slotId)}/delete`,
  walletDelete: (id: string) => `wallet/wallets/${walletSegment(id)}/delete`,
  // DFX account link and merged history (`dfxHistory`), business receipts and CoinTracking export (`businessReceipts`).
  dfxLink: 'wallet/dfx-link',
  dfxLinkDelete: 'wallet/dfx-link/delete',
  history: 'wallet/history',
  historyEntry: (id: string) => `wallet/history/${walletSegment(id)}`,
  historyReceipt: (id: string) => `wallet/history/${walletSegment(id)}/receipt`,
  historyCoinTracking: 'wallet/history/export/cointracking',
  // Fiat balances of the linked DFX account (`fiatBalances`).
  fiat: 'wallet/fiat',
  // DFX Ultra, the watch-only 2-of-3 multisig account (`ultra`).
  ultraDescriptor: (blockchain: WalletBitcoinBlockchain) => `wallet/ultra/${walletSegment(blockchain)}/descriptor`,
  ultraAccount: (blockchain: WalletBitcoinBlockchain) => `wallet/ultra/${walletSegment(blockchain)}/account`,
  ultraPrepare: (blockchain: WalletBitcoinBlockchain) => `wallet/ultra/${walletSegment(blockchain)}/prepare`,
  ultraCombine: (blockchain: WalletBitcoinBlockchain) => `wallet/ultra/${walletSegment(blockchain)}/combine`,
  ultraSubmit: (blockchain: WalletBitcoinBlockchain) => `wallet/ultra/${walletSegment(blockchain)}/submit`,
};

/**
 * The query string of a wallet-api route (`?a=1&b=x`), every value percent-encoded; `undefined` values are left out,
 * and without any value it is empty.
 */
export function walletQuery(params: Record<string, string | number | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Error codes wallet-api answers with (`code` of the error body). Not exhaustive; unknown codes stay strings. */
export type WalletApiErrorCode =
  | 'SessionRequired'
  | 'SessionInvalid'
  | 'ChallengeInvalid'
  | 'ChallengeRateLimited'
  | 'PrfResultsRefused'
  | 'CrossDeviceRegistration'
  | 'PasskeyCredentialAlreadyRegistered'
  | 'PasskeyCredentialNotFound'
  | 'PasskeyCredentialRevoked'
  | 'LastCredential'
  | 'DiagnosticInvalid'
  | 'DiagnosticTooLarge'
  | 'EsploraNotConfigured'
  | 'EsploraPathInvalid'
  | 'AddressInvalid'
  | 'HistoryLimitInvalid'
  | 'OutboundRequestFailed'
  | 'FeeEstimatesUnavailable'
  | 'DestinationInvalid'
  | 'DestinationWrongNetwork'
  | 'AmountInvalid'
  | 'FeeRateChoiceInvalid'
  // Feature `customFeeRate`: a `feeRateSatPerVb` outside `custom` of `GET fees`; the refusal carries `min` and `max`.
  | 'FeeRateOutOfRange'
  | 'DestinationIsOwnAddress'
  | 'InsufficientFunds'
  | 'AmountBelowDust'
  | 'FeeExceedsAmount'
  | 'TooManyInputs'
  | 'PrepareRateLimited'
  | 'SubmitPayloadInvalid'
  | 'TransactionInvalid'
  | 'TransactionNotSigned'
  | 'PrepareNotFound'
  | 'PrepareExpired'
  | 'TransactionMismatch'
  | 'BroadcastRejected'
  | 'CurrencyInvalid'
  | 'PeriodInvalid'
  | 'WalletFamilyDisabled'
  | 'SparkAddressMissing'
  | 'SparkIdentityMismatch'
  | 'SparkIdentityProofRequired'
  | 'SparkIdentityProofInvalid'
  | 'SparkIdentityInUse'
  | 'SparkSessionRequired'
  | 'SparkRequestNotFound'
  | 'SparkRequestClosed'
  | 'SparkRequestExpired'
  | 'SparkAnswerTooLarge'
  | 'SparkTooManyOpenRequests'
  | 'SparkDestinationUnsupported'
  | 'SparkAmountRequired'
  | 'SparkInvoiceSendOpen'
  | 'SparkAmountConflict'
  | 'SparkAmountInvalid'
  | 'SparkInvoiceExpired'
  | 'SparkRequestIdConflict'
  // "Passkey before every payment" (`/wallet/payment-confirmation`).
  | 'PaymentConfirmationRequired'
  // The destination check (`POST /wallet/destination`).
  | 'DestinationRateLimited'
  | 'DestinationUnrecognized'
  | 'DestinationUnsupported'
  | 'DestinationOtherNetwork'
  | 'DestinationExpired'
  // The payment life cycle (wallet-api docs/payment-lifecycle.md).
  | 'PaymentUnresolved'
  | 'PaymentNotSubmitted'
  | 'BroadcastFailed'
  | 'SignatureInvalid'
  | 'PsbtTooLarge'
  | 'AddressNotOwned'
  | 'AccountSyncPending'
  | 'AccountRateLimited'
  | 'ChainSyncStale'
  | 'FeeEstimatesStale'
  | 'SpendLockBusy'
  | 'TooManyAddresses'
  | 'DescriptorNotRegistered'
  | 'DerivationUnknown'
  // Imported seeds (M-03 part B) and the descriptors of one wallet.
  | 'EncryptedSecretInvalid'
  | 'SlotKindNotSupported'
  | 'CredentialNotOwned'
  | 'EncryptedSecretIdTaken'
  | 'TooManyImportedSeeds'
  | 'ImportedSeedNotFound'
  | 'SlotNotFound'
  | 'SlotExists'
  | 'TooManySlots'
  | 'LastSlot'
  | 'ImportedSeedPaymentPending'
  | 'ImportedSeedRateLimited'
  | 'ImportIdInvalid'
  | 'WalletSelectorInvalid'
  | 'DescriptorInvalid'
  | 'DescriptorChecksumInvalid'
  | 'DescriptorKindNotSupported'
  | 'DescriptorRegisteredElsewhere'
  | 'DescriptorRegisteredInAccount'
  | 'DescriptorTypeRegistered'
  | 'TooManyDescriptors'
  // A feature that is deployed but switched off in this environment (`walletFeatures` of wallet-api): every route of
  // the feature answers 403 before any other work. `GET /wallet/config` also answers the feature switches under
  // `features`, but `WalletConfig` carries `families` alone: the packages learn that a feature is off from this code.
  | 'WalletFeatureDisabled'
  // Portfolio and receipts.
  | 'PortfolioRateLimited'
  | 'PricesNotSynced'
  | 'ReceiptRateLimited'
  | 'TxidInvalid'
  | 'LanguageInvalid'
  | 'TransactionNotFound'
  | 'TransactionDropped'
  // Password wallet.
  | 'SeedProtectionInvalid'
  | 'SeedProtectionMismatch'
  | 'WalletSeedExists'
  | 'WalletSeedRateLimited'
  | 'KdfParametersTooWeak'
  | 'PassphraseSlotsMismatch'
  | 'PlaintextSecretRefused'
  | 'ChallengeLockBusy'
  // Wallet management.
  | 'ExtendedKeyInvalid'
  | 'PublicKeyInvalid'
  | 'WalletNotFound'
  | 'TooManyWallets'
  | 'AddressInOtherWallet'
  | 'WalletPaymentPending'
  | 'PasskeyWalletNotRemovable'
  | 'WalletsRateLimited'
  | 'WalletFilterInvalid'
  | 'PasskeyNotConfigured'
  // DFX account link and merged history, business receipts.
  | 'DfxCredentialInvalid'
  | 'DfxLinkActive'
  | 'DfxLinkNotConfigured'
  | 'DfxHistoryRateLimited'
  | 'HistoryCursorInvalid'
  | 'HistoryEntryNotFound'
  | 'ScopeInvalid'
  // DFX Ultra.
  | 'PsbtCountInvalid'
  | 'SignatureRateLimited'
  // Cancelling a payment (`bitcoinCancel`).
  | 'PaymentNotFound'
  | 'PaymentConfirmed'
  | 'PaymentNotBroadcast'
  | 'PaymentNotCancellable'
  | 'CancelPending'
  | 'PaymentHasDescendants'
  | 'CancelNotAffordable'
  | 'PaymentCancelled';

/**
 * Whether `error` is wallet-api's refusal of a feature that is switched off in this environment (403
 * `WalletFeatureDisabled`). The app hides the feature then; the same request will be refused until a deploy switches
 * it on. Read by `code`, never by message.
 */
export function isWalletFeatureDisabled(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'WalletFeatureDisabled';
}

/**
 * A refusal of a wallet-api payment route (`POST account`, `prepare`, `submit` of `/wallet/bitcoin/:blockchain/`),
 * read from the `ApiException` the client throws. `userMessage` is a sentence meant for the user (show it, never the
 * code); `retryable` says whether the same request can succeed when it is sent again; `prepareId` names the
 * payment that is still being sent (`PaymentUnresolved`); `min` and `max` are the bounds of a custom fee rate in
 * sat/vB (`FeeRateOutOfRange`); `sendId` is the Spark send that holds an invoice (`SparkInvoiceSendOpen`).
 */
export interface WalletApiRefusal {
  statusCode: number;
  code: WalletApiErrorCode | string;
  userMessage: string;
  retryable: boolean;
  prepareId?: string;
  min?: number;
  max?: number;
  sendId?: string;
}

/**
 * The refusal of a wallet-api payment route, or `undefined` when `error` is none: another error, a network error,
 * a code outside wallet-api's catalog (`BadRequest`, `PayloadTooLarge`, `SessionRequired`, `SessionInvalid`,
 * `WalletFamilyDisabled` come without `userMessage` and `retryable`), or an answer of a wallet-api that does not send
 * them yet. Then nothing about a retry is known.
 */
export function walletApiRefusal(error: unknown): WalletApiRefusal | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { statusCode, code, userMessage, retryable, prepareId, min, max, sendId } = error as Partial<WalletApiRefusal>;
  if (
    typeof retryable !== 'boolean' ||
    typeof userMessage !== 'string' ||
    typeof code !== 'string' ||
    typeof statusCode !== 'number'
  ) {
    return undefined;
  }
  return {
    statusCode,
    code,
    userMessage,
    retryable,
    ...(typeof prepareId === 'string' ? { prepareId } : {}),
    ...(Number.isSafeInteger(min) ? { min } : {}),
    ...(Number.isSafeInteger(max) ? { max } : {}),
    ...(typeof sendId === 'string' ? { sendId } : {}),
  };
}

// --- WebAuthn JSON (shapes of @simplewebauthn/server, base64url strings) -----------------------------------

export type WalletAuthenticatorTransport = 'ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb';

export interface WalletCredentialDescriptorJSON {
  /** Credential id, base64url. */
  id: string;
  type: 'public-key';
  transports?: WalletAuthenticatorTransport[];
}

/** `PublicKeyCredentialCreationOptionsJSON`. */
export interface WalletCreationOptionsJSON {
  rp: { name: string; id?: string };
  /** `user.id` is base64url; wallet-api sets it to the `userHandle` of the ceremony. */
  user: { id: string; name: string; displayName: string };
  /** Base64url. */
  challenge: string;
  pubKeyCredParams: { alg: number; type: 'public-key' }[];
  timeout?: number;
  excludeCredentials?: WalletCredentialDescriptorJSON[];
  authenticatorSelection?: {
    authenticatorAttachment?: 'platform' | 'cross-platform';
    requireResidentKey?: boolean;
    residentKey?: 'discouraged' | 'preferred' | 'required';
    userVerification?: 'discouraged' | 'preferred' | 'required';
  };
  hints?: string[];
  attestation?: 'direct' | 'enterprise' | 'indirect' | 'none';
  attestationFormats?: string[];
  extensions?: Record<string, unknown>;
}

/** `PublicKeyCredentialRequestOptionsJSON`. */
export interface WalletRequestOptionsJSON {
  /** Base64url. */
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials?: WalletCredentialDescriptorJSON[];
  userVerification?: 'discouraged' | 'preferred' | 'required';
  hints?: string[];
  extensions?: Record<string, unknown>;
}

/** `RegistrationResponseJSON` or `AuthenticationResponseJSON`; PRF results must be stripped. */
export type WalletWebAuthnResponseJSON = Record<string, unknown>;

// --- Passkeys -----------------------------------------------------------------------------------------------

/** `POST /wallet/register/begin` (public). */
export interface WalletRegisterBeginResponse extends WalletCreationOptionsJSON {
  rpId: string;
  rpName: string;
  /** UUID; send it back with the finish call. */
  challengeId: string;
  /** Base64url user handle; equals `user.id`. */
  userHandle: string;
}

/**
 * How the seed of a wallet account is protected, fixed at registration: `prf` (the default) derives it on the device
 * from the passkey's PRF output; `password` (a passkey without PRF, switch `passwordWallet`) stores a seed the device
 * drew and encrypted under a personal password (`GET`/`POST /wallet/seed`).
 */
export type WalletSeedProtection = 'prf' | 'password';

/** `POST /wallet/register/finish` (public). */
export interface WalletRegisterFinishRequest {
  challengeId: string;
  /** `RegistrationResponseJSON` of a platform authenticator, PRF results stripped. */
  response: WalletWebAuthnResponseJSON;
  /**
   * Absent means `prf`. Sent only for a password account: while the switch `passwordWallet` is off, a request that
   * carries it is refused with 403 `WalletFeatureDisabled` (never silently registered as `prf`); another value is 400
   * `SeedProtectionInvalid`.
   */
  seedProtection?: WalletSeedProtection;
}

/** `POST /wallet/authenticate/begin` (public). Without `credentialId` the options allow any discoverable credential. */
export interface WalletAuthenticateBeginRequest {
  credentialId?: string;
}

export interface WalletAuthenticateBeginResponse extends WalletRequestOptionsJSON {
  challengeId: string;
}

/** `POST /wallet/authenticate/finish` (public). */
export interface WalletAuthenticateFinishRequest {
  challengeId: string;
  /** `AuthenticationResponseJSON`, PRF results stripped. */
  response: WalletWebAuthnResponseJSON;
}

/** Answer of register/finish and authenticate/finish: a wallet session, not a DFX customer session. */
export interface WalletSessionResponse {
  token: string;
  accountId: string;
}

/**
 * `POST /wallet/session/reload-secret` (bearer, switch `sessionReloadSecret`): the reload secret of the session of the
 * token, 32 random bytes in base64url without padding, the same for the whole session. wallet-api hands it out only
 * while the session is live (401 `SessionInvalid` afterwards) and erases it at sign-out and revocation. A device that
 * keeps something over a page reload encrypts it under this secret as well, and holds the secret in memory only.
 */
export interface WalletSessionReloadSecret {
  secret: string;
}

/** `POST /wallet/revoke/begin` (bearer). */
export type WalletRevokeBeginResponse = WalletAuthenticateBeginResponse;

/**
 * `POST /wallet/revoke/finish` (bearer). Revoking the last active passkey of the account needs `confirmLast: true`;
 * without it wallet-api answers 409 `LastCredential`; the passkey stays active and the challenge is used up, so a new
 * ceremony is needed.
 */
export interface WalletRevokeFinishRequest extends WalletAuthenticateFinishRequest {
  confirmLast?: boolean;
}

export interface WalletRevokeFinishResponse {
  /** ISO 8601. Every session of the account issued before this instant is invalid. */
  revokedAt: string;
}

/** `GET /wallet/credentials` (bearer), newest first. */
export interface WalletCredential {
  /** Credential id, base64url. */
  id: string;
  backupEligible: boolean;
  backedUp: boolean;
  revokedAt: string | null;
  createdAt: string;
  /**
   * `true` on the only active passkey of the account, `false` on every other row (also on every row while two or more
   * passkeys are active or none is). A client warns before blocking that passkey from this field and does not count
   * the list itself (measure M-05). Absent from a wallet-api that does not send it yet; treat that as `false`.
   */
  lastActive?: boolean;
}

// --- Addresses ----------------------------------------------------------------------------------------------

/**
 * `PUT /wallet/addresses` (bearer); refused when the chain's family is off in `GET /wallet/config`. A `spark` address
 * is stored only with the proof that the device holds its identity key ({@link WalletSparkIdentityProof} for purpose
 * `address`): 400 `SparkIdentityProofRequired` without `challenge` or `signature`, 403 `SparkIdentityProofInvalid` for
 * a proof that does not hold. Other chains take neither field.
 */
export interface WalletUpsertAddressRequest extends Partial<WalletSparkIdentityProof> {
  chain: WalletChainId;
  /** 1..512 characters. */
  address: string;
}

/**
 * A stored address (`AddressesService`). `chain` and `address` are the upserted values; further fields of the
 * service answer pass through untyped.
 */
export interface WalletAddress {
  chain: WalletChainId;
  address: string;
  [field: string]: unknown;
}

// --- Config -------------------------------------------------------------------------------------------------

/** The families the app shows: exactly those that are `true`. */
export interface WalletFamilies {
  /** Bitcoin on-chain. */
  bitcoin: boolean;
  /** Spark and Lightning. */
  spark: boolean;
  /** EVM chains. */
  evm: boolean;
}

/** The Spark network of an environment: `mainnet` (`spark1…`, `lnbc…`) or `regtest` (`sparkrt1…`, `lnbcrt…`). */
export type WalletSparkNetwork = 'mainnet' | 'regtest';

/** `GET /wallet/config` (public). */
export interface WalletConfig {
  families: WalletFamilies;
  /**
   * The Spark network wallet-api and its sync service run on, also while the spark family is off. wallet-api allows
   * `regtest` only on LOC, DEV and STG, never on PRD. A wallet-api that does not send the field yet runs on mainnet:
   * absent means `mainnet`.
   */
  sparkNetwork?: WalletSparkNetwork;
  /**
   * Only from a wallet-api of a local run (`ENVIRONMENT` `loc`) on a Spark network of its own: the service provider
   * (SSP) of that network. No deployed wallet-api sends it, and a device accepts it only in a local build
   * (`sparkLocalSspOf` of `@dfx.swiss/wallet`).
   */
  sparkLocalSsp?: { identityPublicKey: string };
  /**
   * Only from a wallet-api of a local run (`ENVIRONMENT` `loc`) on a Spark network of its own: the signing operators
   * of that network and their threshold, as the sync service's SDK is configured with them (`threshold` and
   * `signingOperators` of its `SparkConfig`). No deployed wallet-api sends it, and a device accepts it only in a
   * local build on regtest (`sparkLocalOperatorsOf` of `@dfx.swiss/wallet`); everywhere else the device pins the
   * operators itself. Without it a device signs no claim, transfer or Lightning receive on a local network, because
   * the operators of such a network are not the pinned ones.
   */
  sparkLocalOperators?: WalletSparkLocalOperators;
  /**
   * The feature switches of the environment (`walletFeatures` of wallet-api), each `true` or `false`, for example
   * `destinationCheck` for `POST /wallet/destination`. A feature that is off answers 403 `WalletFeatureDisabled` on
   * its routes. Absent on a wallet-api that does not list them yet; a switch this client does not know is a string
   * key like the others.
   */
  features?: WalletFeatures;
}

/**
 * `sparkLocalOperators` of `GET /wallet/config`: the signing operators of a local Spark network. `threshold` is the
 * number of operators whose shares rebuild a secret; each operator has its index `id`, its FROST `identifier` (32
 * bytes as 64 lower-case hex characters) and its `identityPublicKey` (compressed, 66 lower-case hex characters).
 */
export interface WalletSparkLocalOperators {
  threshold: number;
  operators: { id: number; identifier: string; identityPublicKey: string }[];
}

/** The feature switches `GET /wallet/config` lists; a wallet-api may list more than this client knows. */
export type WalletFeatures = { [feature in WalletFeatureName]?: boolean } & { [feature: string]: boolean | undefined };

export type WalletFeatureName =
  | 'assetList'
  | 'businessReceipts'
  | 'chainReceipts'
  | 'destinationCheck'
  | 'dfxHistory'
  | 'fiatBalances'
  | 'hardwareWallets'
  | 'lastPasskeyConfirmation'
  // The wallet's own Lightning address (`GET /wallet/spark/lightning-address`); needs the spark family.
  | 'lightningAddress'
  | 'liveUpdates'
  | 'nextBlockFee'
  | 'opaqueHistoryIds'
  | 'passwordWallet'
  | 'paymentConfirmation'
  | 'portfolioHistory'
  | 'ultra'
  | 'walletManagement';

// --- Destination --------------------------------------------------------------------------------------------

/** `POST /wallet/destination` (bearer; switch `destinationCheck`). */
export interface WalletDestinationRequest {
  /** The raw text of a QR code, a paste or a manual entry, 1 to 2048 characters; the app decodes nothing itself. */
  input: string;
  /** The blockchain id of the Bitcoin routes the wallet pays on; default `Bitcoin`. */
  blockchain?: WalletBitcoinBlockchain | string;
}

export type WalletDestinationKind = 'bolt11' | 'sparkAddress' | 'bitcoinAddress';

/** Where the amount of a destination answer comes from: the BOLT11 invoice, or the `amount` of a BIP-21 URI. */
export type WalletDestinationAmountSource = 'invoice' | 'uri';

/** The wallet family that pays a destination: `spark` for `bolt11` and `sparkAddress`, `bitcoin` else. */
export type WalletDestinationFamily = 'spark' | 'bitcoin';

/**
 * Answer of `POST /wallet/destination` (200; the route stores nothing). Refusals: 403 `WalletFeatureDisabled`, 401
 * `SessionRequired`/`SessionInvalid`, 400 `BadRequest`, 429 `DestinationRateLimited`, 400 `DestinationUnrecognized`,
 * `DestinationUnsupported`, `DestinationOtherNetwork`, `DestinationExpired` (these five carry `userMessage` and
 * `retryable`, see {@link walletApiRefusal}), 404 `EsploraNotConfigured` for a blockchain the Bitcoin routes do not
 * answer for.
 */
export interface WalletDestination {
  kind: WalletDestinationKind | string;
  family: WalletDestinationFamily | string;
  /**
   * Only for `lnurlPay` and `lightningAddress`: `service` for a link of a listed DFX API host, resolved by wallet-api in
   * a lookup; `device` for a third-party server, whose pay request and invoice the device fetches itself
   * (`fetchSparkLnurlPayRequest`, `fetchSparkLnurlInvoice` of `@dfx.swiss/wallet`, owner decision D2). Absent on a
   * wallet-api before the field: then every such target is a lookup.
   */
  resolver?: 'service' | 'device' | string;
  /** Only for `lightningAddress`: the address in lower case. */
  address?: string;
  /** The destination as the send routes take it (`POST /wallet/spark/send`, `POST /wallet/bitcoin/:blockchain/prepare`). */
  normalized: string;
  /** Only for `bitcoinAddress`: the blockchain id of the Bitcoin routes. */
  blockchain?: string;
  /** The amount the destination asks for, in sats: of the invoice, or of a BIP-21 URI. */
  amountSats?: number;
  /**
   * Where `amountSats` comes from; present exactly when `amountSats` is. `invoice`: the amount the BOLT11 invoice
   * carries, which Lightning pays whatever is sent with it, so the Spark send goes without an amount. `uri`: the
   * `amount` of a BIP-21 URI (always for `bitcoinAddress`); for `bolt11` and `sparkAddress` the destination fixes no
   * amount itself, so the client shows it for confirmation and sends it with the Spark send as `amountSats`
   * ({@link sparkSendRequestOfDestination}). Absent on a wallet-api before the field.
   */
  amountSource?: WalletDestinationAmountSource | string;
  /**
   * Only for `bolt11` from a BIP-21 URI whose `amount` differs from the invoice's: the URI's amount, in sats.
   * `amountSats` stays the invoice's, which is what is paid; this one is only shown.
   */
  uriAmountSats?: number;
  /** Only for `bolt11`: when the invoice expires, ISO 8601. */
  expiresAt?: string;
  /**
   * Only for the `bitcoinAddress` of a BIP-21 URI whose `lightning` value is not paid: the address is the on-chain
   * fallback of that value, with the reason it was not taken. Never pay it silently: show the payment as on-chain, not
   * Lightning, with its on-chain fee, for the user to confirm. Absent on a wallet-api before the field.
   */
  fallback?: WalletDestinationFallback;
}

/** Why the `lightning` value of a BIP-21 URI was not paid; a reason this client does not know is a string as well. */
export type WalletDestinationFallbackReason =
  | 'expired'
  | 'otherNetwork'
  | 'hostNotAllowed'
  | 'unsupported'
  | 'unrecognized';

export interface WalletDestinationFallback {
  from: 'lightning' | string;
  reason: WalletDestinationFallbackReason | string;
}

// --- Prices -------------------------------------------------------------------------------------------------

/**
 * `GET /wallet/prices` (public): the current BTC prices that wallet-api's sync service stored, in every environment
 * `{ bitcoin: { chf, eur, usd }, sourceTime, syncedAt, ageSeconds, stale }`. `sourceTime` (ISO) is the oldest source
 * time of the currencies, `syncedAt` (ISO) the last successful sync, `ageSeconds` the seconds since then, and `stale`
 * is true once that is more than 60 seconds ago (the prices are still answered). Error: 503 `PricesNotSynced` while
 * no price is stored.
 */
export interface WalletApiPrices {
  /** Price of 1 BTC per currency; a currency the sync service has no price for yet is absent. */
  bitcoin: { chf?: number; eur?: number; usd?: number };
  /** ISO 8601. */
  sourceTime: string;
  /** ISO 8601. */
  syncedAt: string;
  ageSeconds: number;
  stale: boolean;
}

/**
 * One point of `GET /wallet/prices/btc/history?currency=chf|eur|usd&period=1d|1w|1m|1y|all` (public, oldest first,
 * at most 120 points), read from the series wallet-api's sync service stores. Errors: 400 `CurrencyInvalid` /
 * `PeriodInvalid` (missing, repeated, or not exactly one of the lower-case values), 503 `PricesNotSynced` while the
 * series is not stored yet.
 */
export interface WalletBtcPricePoint {
  /** Unix seconds. */
  time: number;
  /** Price of 1 BTC in the requested currency. */
  price: number;
}

/**
 * `GET /wallet/prices/btc/value?sats=&currency=` (public, wallet-api feature `fiatValues`): the value of an amount of
 * sats in one currency at the stored BTC price; with `blockchain`, `testValue` says whether those are coins of a test
 * network. Errors: 403 `WalletFeatureDisabled` while the feature is off, 400 `CurrencyInvalid`/`SatsInvalid` (an integer
 * from 0 to 21 million BTC in sats without leading zeros), 404 `EsploraNotConfigured` (a `blockchain` wallet-api does
 * not know here), 503 `PricesNotSynced`. Every error carries `Cache-Control: no-store`.
 */
export interface WalletBtcValue {
  /** The sats asked for, as a decimal string. */
  sats: string;
  currency: WalletFiatCurrency;
  /** The value in `currency`: a decimal string with 2 decimals, rounded half-up. */
  value: string;
  /** Source time of the price, ISO 8601. */
  sourceTime: string;
  /** `true` once the price is older than 60 seconds; it is still answered. */
  stale: boolean;
  /**
   * `true` when `blockchain` named a test network (`BitcoinTestnet4`, `BitcoinRegtest`): the coins have no market value
   * and are valued at the BTC mainnet price, as `testValue` of the balance history. `false` for `Bitcoin` or without it.
   */
  testValue: boolean;
}

// --- Diagnostics --------------------------------------------------------------------------------------------

/** `POST /wallet/diagnostics` (optional bearer): any JSON object up to 16 KiB serialized. */
export type WalletDiagnostic = Record<string, unknown>;

export interface WalletDiagnosticResponse {
  accepted: true;
}

// --- Bitcoin ------------------------------------------------------------------------------------------------

/** Script types of the account descriptors of an imported seed (BIP-84, BIP-86, BIP-49, BIP-44). */
export type WalletBitcoinScriptType = 'wpkh' | 'tr' | 'sh-wpkh' | 'pkh';

/**
 * The wallet a descriptor-based read answers (M-03 part B): without `importId` the passkey wallet, with it one imported
 * seed of the account, optionally only its descriptor of `scriptType`. Not together with `addresses`.
 */
export interface WalletBitcoinWalletSelector {
  importId?: string;
  scriptType?: WalletBitcoinScriptType;
}

/**
 * `POST /wallet/bitcoin/:blockchain/account` (bearer): `addresses`, or `receiveAddresses` for the receive scan of
 * wallet-api (the BIP-84 receive addresses from index 0, in derivation order; wallet-api watches only the first
 * `max(5, last used index + 1 + 5)` and answers `receiveIndex`, `receiveAddress` and `receiveAddressReused`), or
 * neither for the addresses of the registered descriptors of one wallet (`WalletBitcoinWalletSelector`, M-03 part B).
 */
export type WalletBitcoinAccountRequest = {
  /** 1..100, default 50. */
  historyLimit?: number;
} & (
  | {
      /** 1..50 P2WPKH addresses of the network. */
      addresses: string[];
      receiveAddresses?: never;
      importId?: never;
      scriptType?: never;
    }
  | {
      /** 1..50 P2WPKH receive addresses of the network, from index 0. */
      receiveAddresses: string[];
      addresses?: never;
      importId?: never;
      scriptType?: never;
    }
  | (WalletBitcoinWalletSelector & { addresses?: never; receiveAddresses?: never })
);

/** `POST /wallet/bitcoin/:blockchain/descriptor` (bearer). */
export interface WalletBitcoinDescriptorRequest {
  /** Public account descriptor; BIP-84 `wpkh(...)` for the passkey wallet, all four types with `importId`. */
  descriptor: string;
  /** The imported seed the descriptor belongs to. */
  importId?: string;
}

export interface WalletBitcoinDescriptorResponse {
  descriptorId: string;
  /** The stored spelling, with checksum. */
  descriptor: string;
  /** When the sync service finished the gap-limit scan; null while it scans. */
  scannedAt: string | null;
}

// --- Imported seeds (M-03 part B) ---------------------------------------------------------------------------

/** AES-256-GCM ciphertext made on the device; binary fields base64url without padding. */
export interface WalletEncryptedPayload {
  v: 1;
  alg: 'A256GCM';
  /** 12 bytes. */
  nonce: string;
  /** 32..4096 bytes, tag included. */
  ciphertext: string;
}

/**
 * Slot kinds: `passkey-prf` (a key from the PRF output of one passkey) and `passphrase` (a key from the personal
 * password with Argon2id; accepted while the switch `passwordWallet` is on, else 400 `SlotKindNotSupported`).
 */
export type WalletEncryptedSlotKind = 'passkey-prf' | 'passphrase';

/**
 * The data key, wrapped on the device for one `passkey-prf` key slot. A `passphrase` slot has its own shape,
 * {@link WalletPassphraseSlotRequest}; `kind` keeps its earlier type so existing callers still compile.
 */
export interface WalletEncryptedSlotRequest {
  v: 1;
  /** Lower-case UUID chosen by the device. */
  id: string;
  kind: WalletEncryptedSlotKind;
  /** WebAuthn credential id (base64url) of an active passkey of the account. */
  credentialId: string;
  nonce: string;
  /** 48 bytes. */
  wrappedKey: string;
}

/**
 * The Argon2id parameters of a `passphrase` slot, exactly these fields; wallet-api answers them in this field order,
 * which is the order the device binds them into the associated data. Floors (400 `KdfParametersTooWeak`):
 * `memoryKiB` 65536, `iterations` 3, `salt` 16 bytes; ceilings (400 `EncryptedSecretInvalid`): 1048576, 64, 64 bytes.
 */
export interface WalletPassphraseKdf {
  name: 'argon2id';
  version: 19;
  memoryKiB: number;
  iterations: number;
  parallelism: 1;
  /** Base64url, 16..64 bytes. */
  salt: string;
}

/** The data key, wrapped on the device under a key from the personal password (switch `passwordWallet`). */
export interface WalletPassphraseSlotRequest {
  v: 1;
  /** Lower-case UUID chosen by the device. */
  id: string;
  kind: 'passphrase';
  kdf: WalletPassphraseKdf;
  /** Absent or null: a passphrase slot belongs to no passkey. */
  credentialId?: null;
  nonce: string;
  /** 48 bytes. */
  wrappedKey: string;
}

/** A key slot as the device sends it. */
export type WalletSlotRequest = WalletEncryptedSlotRequest | WalletPassphraseSlotRequest;

/** A stored key slot; `credentialId` is null and `kdf` set exactly for a `passphrase` slot. */
export interface WalletEncryptedSlot {
  v: 1;
  id: string;
  kind: WalletEncryptedSlotKind;
  credentialId: string | null;
  kdf: WalletPassphraseKdf | null;
  nonce: string;
  wrappedKey: string;
  createdAt: string;
}

/**
 * `POST /wallet/imported-seeds` (bearer). While `passwordWallet` is on, at most one slot may be a `passphrase` slot and
 * wallet-api refuses a body that carries a plaintext secret (400 `PlaintextSecretRefused`).
 */
export interface WalletImportedSeedRequest {
  /** Lower-case UUID chosen by the device; bound into the associated data. */
  id: string;
  payload: WalletEncryptedPayload;
  /** 1..10. */
  slots: WalletSlotRequest[];
}

export interface WalletImportedSeed {
  id: string;
  createdAt: string;
  updatedAt: string;
  payload: WalletEncryptedPayload;
  slots: WalletEncryptedSlot[];
}

/** `GET /wallet/imported-seeds` (bearer). */
export interface WalletImportedSeedList {
  items: WalletImportedSeed[];
}

/** Integer satoshis. */
export interface WalletBitcoinBalance {
  confirmed: number;
  unconfirmed: number;
  total: number;
}

export interface WalletBitcoinAddressSummary extends WalletBitcoinBalance {
  address: string;
  txCount: number;
  /** Drives the device's gap-limit discovery. */
  used: boolean;
  /** Not synced yet (no balance yet); the client asks again. */
  syncing?: boolean;
}

export interface WalletBitcoinAccountUtxo {
  txid: string;
  vout: number;
  value: number;
  address: string;
  confirmed: boolean;
  height: number | null;
  confirmations: number;
}

export type WalletBitcoinDirection = 'incoming' | 'outgoing' | 'self';

export interface WalletBitcoinHistoryEntry {
  txid: string;
  confirmed: boolean;
  /** Typed nullable for unconfirmed transactions. */
  height: number | null;
  /** Unix seconds; typed nullable for unconfirmed transactions. */
  time: number | null;
  confirmations: number;
  /** Signed satoshis from the wallet's point of view. */
  netAmount: number;
  fee: number;
  direction: WalletBitcoinDirection;
}

/**
 * Status of a submitted payment in wallet-api's outbox: `queued` (wallet-api holds the signed payment, the node has
 * not accepted it yet: the payment is unresolved), `broadcast` (the node took it), `confirmed` (in a block),
 * `rejected` (the node refused it), `failed` (not accepted within 24 hours) or `replaced` (a cancelling replacement of
 * it is in a block, so it never will be; feature `bitcoinCancel`). Only the sync service of wallet-api moves it.
 */
export type WalletBitcoinOutgoingStatus = 'queued' | 'broadcast' | 'rejected' | 'failed' | 'confirmed' | 'replaced';

/**
 * The state of the newest cancelling replacement of a payment (feature `bitcoinCancel`): `pending` (being sent or
 * waiting for a block), `cancelled` (in a block; the refund is back in the wallet), `confirmedFirst` (the payment
 * reached a block first, so it was not cancelled) or `failed` (the node refused the replacement while the payment is
 * still unconfirmed; it may be cancelled again).
 */
export type WalletBitcoinCancellationState = 'pending' | 'cancelled' | 'confirmedFirst' | 'failed';

/** The newest cancelling replacement of a payment, as wallet-api reports it. */
export interface WalletBitcoinCancellation {
  /** Txid of the replacement. */
  txid: string;
  state: WalletBitcoinCancellationState;
  /** Satoshis; the fee of the replacement. */
  fee: number;
  /** Satoshis the replacement pays back to the wallet. */
  refund: number;
  /** The node's reason, for `failed` only. */
  reason: string | null;
}

/** A submitted payment of the account (`outgoing[]` and `unresolvedPayment` of the account answer). */
export interface WalletBitcoinOutgoing {
  txid: string;
  /** Null for a payment whose prepared row is gone (submitted before wallet-api kept them). */
  prepareId: string | null;
  status: WalletBitcoinOutgoingStatus;
  /** Satoshis reaching the destination. */
  amount: number;
  fee: number;
  destination: string;
  createdAt: string;
  broadcastAt: string | null;
  confirmedAt: string | null;
  blockHeight: number | null;
  /** Broadcast attempts so far. */
  attempts: number;
  /** The node's reason, for `rejected` and `failed` only. */
  reason: string | null;
  /**
   * Set on a cancelling replacement: the txid of the payment it cancels; its `destination` is the wallet's own. Absent
   * from a wallet-api without the feature `bitcoinCancel`.
   */
  replacesTxid?: string | null;
  /**
   * `true` when `bitcoinPrepareCancel` would prepare a cancellation of this payment now; wallet-api decides it (always
   * `false` while its feature `bitcoinCancel` is off). Absent from a wallet-api without the feature.
   */
  cancellable?: boolean;
  /** Its newest cancelling replacement, or null. Absent from a wallet-api without the feature. */
  cancellation?: WalletBitcoinCancellation | null;
}

/**
 * `POST /wallet/bitcoin/:blockchain/outgoing/:txid/cancel` (bearer, feature `bitcoinCancel`): the prepared replacement
 * that cancels an unconfirmed payment of the account. It spends every input of the payment and pays everything but its
 * fee to `refundAddress`, an own address of the wallet. Sign `psbt` and submit it with `prepareId` like a payment
 * (`bitcoinSubmit`); release it with `bitcoinCancelPrepare` when the user declines.
 */
export interface WalletBitcoinCancelPrepare {
  prepareId: string;
  expiresAt: string;
  blockchain: WalletBitcoinBlockchain;
  /** The payment it cancels. */
  replacesTxid: string;
  /** Unsigned PSBT v0, base64; every input carries `witnessUtxo` and `nonWitnessUtxo`; one output. */
  psbt: string;
  /** Submit only accepts a transaction with exactly this txid. */
  txid: string;
  refundAddress: string;
  /** Satoshis back to the wallet. */
  refund: number;
  /** Satoshis; the fee of the replacement. */
  fee: number;
  /** sat/vB, rounded up. */
  feeRate: number;
  /** Upper bound of the virtual size of the signed replacement. */
  vsize: number;
  /** Satoshis; the fee of the payment it cancels. */
  originalFee: number;
  /** Satoshis; what the payment it cancels pays to its destination. */
  originalAmount: number;
  totalInput: number;
  inputs: WalletBitcoinPrepareInput[];
  /** The one output, to `refundAddress`. */
  outputs: WalletBitcoinPrepareOutput[];
}

export interface WalletBitcoinAccount {
  blockchain: WalletBitcoinBlockchain;
  tipHeight: number;
  balance: WalletBitcoinBalance;
  addresses: WalletBitcoinAddressSummary[];
  utxos: WalletBitcoinAccountUtxo[];
  /** First Esplora page per address, merged and cut at `historyLimit`; not paginated. */
  history: WalletBitcoinHistoryEntry[];
  historyLimit: number;
  /** `false` when older transactions exist. */
  historyComplete: boolean;
  /** Once every address is synced, when the sync service last confirmed the tip (ISO); null before. */
  syncedAt?: string | null;
  /**
   * `true` when every address is synced at a current tip (and, with `receiveAddresses`, the scanned window is wide
   * enough); `false` while wallet-api is still syncing: show the answer as the last known state and ask again.
   */
  complete?: boolean;
  /** Submitted payments that are not final yet, and those that became final in the last 7 days, newest first. */
  outgoing?: WalletBitcoinOutgoing[];
  /**
   * The unresolved payment of the account on this blockchain (its oldest `queued` payment), or null. While there is
   * one, `prepare` answers 409 `PaymentUnresolved`. Absent from a wallet-api that does not report it yet.
   */
  unresolvedPayment?: WalletBitcoinOutgoing | null;
  /** With `receiveAddresses`: the index of the address to show and to receive the change. */
  receiveIndex?: number;
  /** With `receiveAddresses`: the address at `receiveIndex`. */
  receiveAddress?: string;
  /** With `receiveAddresses`: every address sent is used, so `receiveAddress` is used already. */
  receiveAddressReused?: boolean;
}

/** `GET /wallet/bitcoin/:blockchain/fees` (bearer). Whole sat/vB for 1, 6 and 144 blocks. */
export interface WalletBitcoinFees {
  blockchain: WalletBitcoinBlockchain;
  /**
   * `sync`: the node's estimates stored by wallet-api's sync service. `fallback`: fixed rates of BitcoinTestnet4 and
   * BitcoinRegtest outside production while there is no estimate.
   */
  source: 'sync' | 'fallback';
  unit: 'sat/vB';
  /**
   * When the sync service stored the estimates (ISO), null without them. wallet-api always sends it; optional so that
   * fees built by a caller (fixtures, mocks) keep compiling.
   */
  syncedAt?: string | null;
  /** True when the estimates are older than 2 minutes. Always sent, optional like `syncedAt`. */
  stale?: boolean;
  rates: { fast: number; normal: number; slow: number };
  /**
   * Feature `customFeeRate` of wallet-api: the bounds of `feeRateSatPerVb` in prepare, from these rates. Absent while
   * the feature is off (or on a wallet-api without it): then there are no bounds to show.
   */
  custom?: WalletBitcoinFeeRateLimits;
}

/** The integer bounds of a custom fee rate in sat/vB, both included (feature `customFeeRate` of wallet-api). */
export interface WalletBitcoinFeeRateLimits {
  /** The relay minimum, 1 sat/vB. */
  min: number;
  /** Five times the `fast` rate, at least 10 and at most 1000 sat/vB. */
  max: number;
}

export type WalletBitcoinFeeRateChoice = 'fast' | 'normal' | 'slow';

interface WalletBitcoinPrepareBase {
  /** 1..50 own P2WPKH addresses whose UTXOs may be spent. */
  addresses: string[];
  changeAddress: string;
  destination: string;
  /** Integer satoshis as a decimal string, or `max` (everything spendable, no change). */
  amount: string;
  /** Default `true`. */
  rbf?: boolean;
  /** Default `false`. */
  includeUnconfirmed?: boolean;
  /** Default `false`. */
  allowOwnDestination?: boolean;
  /**
   * Default `false`. `true` for a hardware wallet (switch `hardwareWallets`, 403 `WalletFeatureDisabled` while it is
   * off): every input and the change output carry the BIP-32 derivation of the registered descriptor they come from
   * (422 `DerivationUnknown` when they do not come from one registered descriptor of the account).
   */
  bip32Derivation?: boolean;
}

/** `POST /wallet/bitcoin/:blockchain/prepare` (bearer): `feeRate` XOR `feeRateSatPerVb`. */
export type WalletBitcoinPrepareRequest = WalletBitcoinPrepareBase &
  ({ feeRate?: WalletBitcoinFeeRateChoice; feeRateSatPerVb?: never } | { feeRateSatPerVb: number; feeRate?: never });

export interface WalletBitcoinPrepareInput {
  txid: string;
  vout: number;
  value: number;
  /** The device signs input `i` with the key of `inputs[i].address`. */
  address: string;
}

export interface WalletBitcoinPrepareOutput {
  address: string;
  value: number;
  kind: 'destination' | 'change';
}

export interface WalletBitcoinPrepare {
  /** UUID; valid for 10 minutes. */
  prepareId: string;
  expiresAt: string;
  blockchain: WalletBitcoinBlockchain;
  /** Unsigned PSBT v0, base64; every input has `witnessUtxo`, no BIP-32 paths. */
  psbt: string;
  /** Submit only accepts a transaction with exactly this txid. */
  txid: string;
  destination: string;
  amount: number;
  fee: number;
  feeRate: number;
  change: number;
  changeAddress: string | null;
  /** Remainder below 294 sat that went into the fee. */
  changeAddedToFee: number;
  vsize: number;
  rbf: boolean;
  totalInput: number;
  uneconomicalUtxos: number;
  inputs: WalletBitcoinPrepareInput[];
  outputs: WalletBitcoinPrepareOutput[];
  /**
   * Feature `customFeeRate` of wallet-api: the bounds `feeRateSatPerVb` was checked against. Only for
   * `feeRateSatPerVb` while the feature is on; a rate outside them is refused with 422 `FeeRateOutOfRange`, whose
   * refusal ({@link walletApiRefusal}) carries `min` and `max`.
   */
  feeRateLimits?: WalletBitcoinFeeRateLimits;
  /**
   * wallet-api feature `fiatValues`: the values of `amount` and `fee` at the stored BTC prices. Absent while the feature
   * is off or no price is stored. For display only: it is no part of the checks of the PSBT.
   */
  fiat?: WalletBitcoinPrepareFiat;
}

/** The values of a prepared payment in one currency: decimal strings with 2 decimals, rounded half-up. */
export interface WalletBitcoinPrepareFiatValue {
  /** Value of `amount`, the sats reaching the destination. */
  amount: string;
  /** Value of `fee`. */
  fee: string;
}

/**
 * `fiat` of `POST /wallet/bitcoin/:blockchain/prepare`: each currency with a stored price (a currency without one is
 * absent), and `sourceTime` and `stale` of the oldest of these prices.
 */
export type WalletBitcoinPrepareFiat = Partial<Record<WalletFiatCurrency, WalletBitcoinPrepareFiatValue>> & {
  sourceTime: string;
  stale: boolean;
  /** `true` on a test network (`BitcoinTestnet4`, `BitcoinRegtest`): valued at the BTC mainnet price, no market value. */
  testValue: boolean;
};

/**
 * `POST /wallet/bitcoin/:blockchain/submit` (bearer): at most one of `transactionHex` or `psbt` (signed). Without
 * either, wallet-api answers the stored outcome of the prepared payment (409 `PaymentNotSubmitted` when its signed
 * transaction never arrived, so nothing was sent; wallet-api then ends the prepared payment, and a later submit of it
 * answers 410).
 */
export type WalletBitcoinSubmitRequest = {
  prepareId: string;
  /**
   * The passkey assertion for this prepared payment, needed with a signed transaction while the account's setting
   * "passkey before every payment" is on (403 `PaymentConfirmationRequired` without it); ignored otherwise.
   */
  confirmation?: WalletPaymentConfirmation;
} & (
  | { transactionHex: string; psbt?: never }
  | { psbt: string; transactionHex?: never }
  | { transactionHex?: never; psbt?: never }
);

export interface WalletBitcoinSubmitResponse {
  txid: string;
  prepareId: string;
  /** `true` for a repeat of an already submitted transaction (no second broadcast). */
  alreadySubmitted: boolean;
  /**
   * `broadcast` (HTTP 200), `queued` (HTTP 202: not sent yet, the sync service keeps trying; the payment is
   * unresolved) or `confirmed` (HTTP 200).
   */
  status?: 'queued' | 'broadcast' | 'confirmed';
}

/** `POST /wallet/bitcoin/:blockchain/balance-history` (bearer). */
export interface WalletBitcoinBalanceHistoryRequest extends WalletBitcoinWalletSelector {
  /** 1..50 own addresses of the network; without them the registered descriptors of one wallet. */
  addresses?: string[];
  currency: WalletFiatCurrency;
  period: WalletHistoryPeriod;
}

export interface WalletBitcoinBalanceHistoryPoint {
  /** Unix seconds. */
  time: number;
  /** Balance in integer satoshis as a decimal string. */
  btc: string;
  /** Balance valued in the requested currency at `time`. */
  fiat: number;
}

export interface WalletBitcoinBalanceHistory {
  blockchain: WalletBitcoinBlockchain;
  currency: WalletFiatCurrency;
  period: WalletHistoryPeriod;
  /** At most 120 points. */
  points: WalletBitcoinBalanceHistoryPoint[];
  /** `false` when the history behind the points is incomplete. */
  complete: boolean;
  /** `false` on `Bitcoin`; `true` on `BitcoinTestnet4` and `BitcoinRegtest`, where the fiat values are test values. */
  testValue: boolean;
}

// --- Asset registry (switch `assetList`) --------------------------------------------------------------------

/** Wallet families of the registry (`WalletFamilies` keys). */
export type WalletAssetFamily = 'bitcoin' | 'evm' | 'spark';

/** One network of `GET /wallet/assets`. */
export interface WalletRegistryNetwork {
  /** Stable key, e.g. `Bitcoin`, `BitcoinTestnet4`. */
  id: string;
  name: string;
  family: WalletAssetFamily;
  testnet: boolean;
}

/** One asset of `GET /wallet/assets`; the app shows only these, sorted by `sortOrder`. */
export interface WalletRegistryAsset {
  /** Stable key `<network id>:<symbol>`, e.g. `Bitcoin:BTC`; the `assetId` of the portfolio. */
  id: string;
  network: string;
  family: WalletAssetFamily;
  symbol: string;
  name: string;
  decimals: number;
  type: 'native' | 'token';
  /** Set exactly for a token. */
  contractAddress: string | null;
  /** Whether the app may offer sending and receiving it. */
  send: boolean;
  receive: boolean;
  sortOrder: number;
}

/**
 * `GET /wallet/assets` (public): the central, read-only registry of supported networks and assets. Entries of a family
 * that is off and, on production, test networks are left out. 403 `WalletFeatureDisabled` while `assetList` is off.
 */
export interface WalletAssetRegistry {
  networks: WalletRegistryNetwork[];
  assets: WalletRegistryAsset[];
  /** ISO 8601; moves whenever an entry is added, changed or removed. */
  updatedAt: string;
}

// --- Portfolio (switch `portfolioHistory`) ------------------------------------------------------------------

/** `synced`; `syncing` (initial synchronization, values unknown); `stale` (last known values, not current). */
export type WalletSyncState = 'synced' | 'syncing' | 'stale';

/**
 * Where a portfolio asset comes from: `chain` (the wallets synced from the chain) or `fiat` (the EUR and CHF balances
 * of the linked DFX account, while the switches `fiatBalances` and `dfxHistory` are on).
 */
export type WalletPortfolioSource = 'chain' | 'fiat';

/** The portfolio assets of the fiat balances (source `fiat`); their balance is in cents. */
export type WalletPortfolioFiatAssetId = 'fiat:EUR' | 'fiat:CHF';

/** One asset of the portfolio. An unknown balance or value is `null` with its state, never 0. */
export interface WalletPortfolioAsset {
  /** `<network id>:<symbol>` of the asset registry, or `fiat:EUR` / `fiat:CHF` of the source `fiat`. */
  assetId: WalletPortfolioFiatAssetId | string;
  /** A later source may follow; show an unknown one like any other asset. */
  source: WalletPortfolioSource | string;
  /** Integer of the smallest unit (sats for BTC, cents for a fiat balance) as a decimal string; null while unknown. */
  balance: string | null;
  value: number | null;
  state: WalletSyncState;
  /** A test network valued with the BTC mainnet price. */
  testValue: boolean;
}

/** The fields both portfolio answers share. */
export interface WalletPortfolioStatus {
  currency: WalletFiatCurrency;
  state: WalletSyncState;
  /** ISO 8601; null before the sync service first computed the account. */
  syncedAt: string | null;
  /** ISO 8601. */
  pricesSyncedAt: string | null;
  pricesStale: boolean;
  testValue: boolean;
}

/**
 * `GET /wallet/portfolio?currency=` (bearer), answered from wallet-api's database. Errors: 400 `CurrencyInvalid`, 403
 * `WalletFeatureDisabled`, 429 `PortfolioRateLimited`, 503 `PricesNotSynced`.
 */
export interface WalletPortfolio extends WalletPortfolioStatus {
  /** Null while any asset's value is unknown (never a partial sum). */
  total: number | null;
  assets: WalletPortfolioAsset[];
}

export interface WalletPortfolioPoint {
  /** Unix seconds. */
  time: number;
  /** Null while syncing. */
  value: number | null;
}

/**
 * `GET /wallet/portfolio/history?currency=&period=` (bearer): at most 120 points, oldest first, on a fixed grid; the
 * last point equals `total` of the portfolio. Errors as the portfolio, and 400 `PeriodInvalid`.
 */
export interface WalletPortfolioHistory extends WalletPortfolioStatus {
  period: WalletHistoryPeriod;
  points: WalletPortfolioPoint[];
}

// --- Receipts (switch `chainReceipts`) -----------------------------------------------------------------------

export type WalletReceiptLanguage = 'de' | 'en' | 'fr' | 'it';

/** The query string of a receipt (`?currency=…&language=…&importId=…`), every value percent-encoded. */
export function walletReceiptQuery(query: WalletReceiptQuery): string {
  const { currency, language, importId } = query;
  return `?${Object.entries({ currency, language, importId })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('&')}`;
}

/**
 * Query of `GET /wallet/bitcoin/:blockchain/transactions/:txid/receipt` (bearer). The answer is a PDF
 * (`application/pdf`, as a download); errors 400 `TxidInvalid`/`CurrencyInvalid`/`LanguageInvalid`/`ImportIdInvalid`,
 * 403 `WalletFamilyDisabled`/`WalletFeatureDisabled`, 404 `TransactionNotFound`, 409 `TransactionDropped`, 429
 * `ReceiptRateLimited`, 503 `PricesNotSynced`.
 */
export interface WalletReceiptQuery {
  currency: WalletFiatCurrency;
  /** Default `en`. */
  language?: WalletReceiptLanguage;
  /** The wallet of the receipt: absent for the passkey wallet, else the id of an imported seed or wallet. */
  importId?: string;
}

// --- Password wallet (switch `passwordWallet`) --------------------------------------------------------------

/** An encrypted secret as wallet-api stores it (the shape of an imported seed). */
export type WalletEncryptedSecret = WalletImportedSeed;

/** `GET /wallet/seed` (bearer). `walletSeed` is null for a `prf` account and before a password account stored it. */
export interface WalletSeedState {
  seedProtection: WalletSeedProtection;
  walletSeed: WalletEncryptedSecret | null;
}

/**
 * `POST /wallet/seed` (bearer): the wallet's own seed, drawn and encrypted on the device, with exactly one passphrase
 * slot. Once per `password` account (409 `WalletSeedExists`, 409 `SeedProtectionMismatch` for a `prf` account).
 */
export interface WalletSeedRequest {
  /** Lower-case UUID chosen by the device. */
  id: string;
  payload: WalletEncryptedPayload;
  slots: [WalletPassphraseSlotRequest];
}

/** `POST /wallet/seed/password/begin` (bearer): request options of the step-up assertion. */
export type WalletSeedPasswordBeginResponse = WalletAuthenticateBeginResponse;

export interface WalletSecretSlot<S> {
  secretId: string;
  slot: S;
}

/**
 * `POST /wallet/seed/password` (bearer): one new passphrase slot for every secret of the account that has one, and no
 * other (409 `PassphraseSlotsMismatch`), with a fresh passkey assertion on the challenge of `password/begin`.
 */
export interface WalletSeedPasswordRequest {
  /** 1..21 entries, distinct secret and slot ids. */
  slots: WalletSecretSlot<WalletPassphraseSlotRequest>[];
  challengeId: string;
  /** `AuthenticationResponseJSON`, PRF results stripped. */
  response: WalletWebAuthnResponseJSON;
}

export interface WalletSeedPasswordResponse {
  slots: WalletSecretSlot<WalletEncryptedSlot>[];
}

// --- Wallet management (switch `walletManagement`) ----------------------------------------------------------

export type WalletKind = 'passkey' | 'seed' | 'private-key' | 'xpub' | 'address';

/** Script types of the fixed addresses of a wallet. */
export type WalletAddressScriptType = WalletBitcoinScriptType | 'sh' | 'wsh';

export interface WalletListDescriptor {
  descriptorId: string;
  blockchain: WalletBitcoinBlockchain;
  descriptor: string;
  scriptType: WalletBitcoinScriptType;
  scannedAt: string | null;
}

export interface WalletListAddress {
  blockchain: WalletBitcoinBlockchain;
  address: string;
  scriptType: WalletAddressScriptType;
  /** The single-key descriptor of a private-key wallet, the account descriptor of an xpub wallet. */
  descriptor: string | null;
  /** xpub wallet: receive (0) or change (1); null otherwise. */
  chain: 0 | 1 | null;
  index: number | null;
  syncing: boolean;
}

/** One wallet of `GET /wallet/wallets`. Watch-only wallets carry no name; the device keeps it. */
export interface WalletListEntry {
  /** `passkey` for the passkey wallet, else a UUID (the `importId` of `account` and `balance-history`). */
  id: string;
  kind: WalletKind;
  createdAt: string;
  blockchains: WalletBitcoinBlockchain[];
  watchOnly: boolean;
  /** `['wpkh']` where `prepare` can spend the wallet's coins, else empty. */
  spendableScriptTypes: WalletBitcoinScriptType[];
  readOnlyReason: 'WatchOnly' | 'ScriptTypeNotSpendable' | null;
  syncState: 'none' | 'syncing' | 'synced' | 'error';
  /** The account descriptor of an xpub wallet, else null. */
  descriptor: string | null;
  descriptors: WalletListDescriptor[];
  addresses: WalletListAddress[];
  /** The ciphertext of a `seed` or `private-key` wallet, else null. */
  secret: { payload: WalletEncryptedPayload; slots: WalletEncryptedSlot[] } | null;
}

/** `GET /wallet/wallets` (bearer): the passkey wallet first, then by creation. */
export interface WalletList {
  items: WalletListEntry[];
}

/**
 * The optional filter of `GET /wallet/wallets?kind=&blockchain=`: only the wallets of that `kind`, and only those whose
 * `blockchains` hold that `blockchain`. An absent value is no filter. 400 `WalletFilterInvalid` for an unknown kind,
 * 403 `WalletFamilyDisabled` while the family of the network is off, 404 `EsploraNotConfigured` for an unknown network.
 */
export interface WalletListQuery {
  kind?: WalletKind;
  blockchain?: WalletBitcoinBlockchain;
}

/** `POST /wallet/wallets/addresses` (bearer): a watch-only wallet of 1..50 addresses of any standard type. */
export interface WalletAddressWalletRequest {
  blockchain: WalletBitcoinBlockchain;
  addresses: string[];
}

/**
 * `POST /wallet/wallets/xpub` (bearer): a watch-only account key (depth 3), xpub/ypub/zpub on Bitcoin, tpub/upub/vpub on
 * the test networks, optionally with its origin `[fingerprint/purpose'/coin'/account']`. Never a private key.
 */
export interface WalletXpubWalletRequest {
  blockchain: WalletBitcoinBlockchain;
  extendedKey: string;
  /** For a key whose origin and version do not name one; default `pkh`. Every given source must agree. */
  scriptType?: WalletBitcoinScriptType;
}

/**
 * `POST /wallet/wallets/descriptor` (bearer): a watch-only wallet of a single-key account descriptor, `wpkh(…)`, `tr(…)`,
 * `sh(wpkh(…))` or `pkh(…)` over `[origin]xpub/<0;1>/*` or `xpub/0/*`, with or without its BIP-380 checksum. Never a
 * private key. 400 `DescriptorInvalid`, `DescriptorChecksumInvalid`, `DescriptorKindNotSupported` (e.g. multisig); 409
 * `TooManyWallets`, `DescriptorRegisteredInAccount`, `TooManyAddresses`; 429 `WalletsRateLimited`.
 */
export interface WalletDescriptorWalletRequest {
  blockchain: WalletBitcoinBlockchain;
  descriptor: string;
}

/**
 * `POST /wallet/wallets/xpub/candidates` (bearer): which script types of an account extended public key whose origin and
 * version name none have been used, so the user can choose. Stores nothing. 400 `ExtendedKeyInvalid`, 409
 * `TooManyAddresses`, 429 `WalletsRateLimited`.
 */
export interface WalletXpubCandidatesRequest {
  blockchain: WalletBitcoinBlockchain;
  extendedKey: string;
}

/** One script type of {@link WalletXpubCandidates}; `syncing` while wallet-api is still reading its addresses. */
export interface WalletXpubCandidate {
  scriptType: WalletBitcoinScriptType;
  /** The account descriptor of this script type, as `POST /wallet/wallets/descriptor` takes it. */
  descriptor: string;
  state: 'used' | 'unused' | 'syncing';
  txCount: number;
  balance: WalletBitcoinBalance;
}

/** The answer of `POST /wallet/wallets/xpub/candidates`; `complete` false while a candidate is still `syncing`. */
export interface WalletXpubCandidates {
  candidates: WalletXpubCandidate[];
  complete: boolean;
}

/**
 * `POST /wallet/wallets/private-key` (bearer): a private key encrypted on the device (the format of the imported seeds,
 * purpose `private-key`) and its public key, from which wallet-api derives the addresses it watches. Passkey (PRF) and
 * passphrase slots alike; a passphrase slot answers 400 `SlotKindNotSupported` while wallet-api's `passwordWallet` is off.
 */
export interface WalletPrivateKeyWalletRequest {
  id: string;
  payload: WalletEncryptedPayload;
  slots: WalletSlotRequest[];
  blockchain: WalletBitcoinBlockchain;
  /** Hex: 33 bytes compressed, or 65 bytes uncompressed (P2PKH only). */
  publicKey: string;
}

// --- DFX account link and merged history (switch `dfxHistory`) -------------------------------------------------
// Every route needs a wallet session and answers 403 `WalletFeatureDisabled` while the switch is off, and 429
// `DfxHistoryRateLimited` (with `Retry-After`) over the account's budget. wallet-api answers from its own database; only
// its sync service reads the DFX account.

export type WalletDfxLinkState = 'none' | 'active' | 'revoking' | 'refused' | 'revoked';

/** `GET /wallet/dfx-link` (bearer), also the answer of `PUT`. */
export interface WalletDfxLink {
  state: WalletDfxLinkState;
  linkedAt: string | null;
  /** The last sync of the DFX history. */
  lastSyncAt: string | null;
  /** Short code of the last failure, e.g. `credential-refused`, `credential-unreadable`, `unreachable`. */
  lastError: string | null;
}

/**
 * `PUT /wallet/dfx-link` (bearer): the read-only history credential the DFX API issued to the signed-in user for this
 * wallet (`POST /v1/historyGrant` with the DFX login). wallet-api seals it at once to its sync service and never answers
 * it. 400 `DfxCredentialInvalid`, 409 `DfxLinkActive` (unlink first), 503 `DfxLinkNotConfigured`.
 */
export interface WalletDfxLinkRequest {
  credential: string;
}

/**
 * `deposit` is an unassigned bank deposit or a deposit to the fiat balance; `payout` is a bank payout from the fiat
 * balance of the linked DFX account (the payout of a sale stays part of its `sell`); `buy` and `sell` are also a buy
 * from and a sale into the fiat balance.
 */
export type WalletHistoryKind =
  | 'buy'
  | 'sell'
  | 'swap'
  | 'deposit'
  | 'send'
  | 'receive'
  | 'self'
  | 'referral'
  | 'payout';

export type WalletHistoryState = 'pending' | 'processing' | 'completed' | 'failed' | 'returned' | 'unassigned';

/** `in`: the wallet or the DFX account gains; `out`: it gives. */
export type WalletHistoryDirection = 'in' | 'out';

export interface WalletHistoryAssetLeg {
  /** `<network id>:<symbol>` of the asset registry, e.g. `Bitcoin:BTC`. */
  assetId: string;
  /** Positive decimal string. */
  amount: string;
  direction: WalletHistoryDirection;
}

export interface WalletHistoryFiatLeg {
  /** ISO code, e.g. `CHF`. */
  currency: string;
  /** Positive decimal string. */
  amount: string;
  direction: WalletHistoryDirection;
}

export interface WalletHistoryChainTxRef {
  networkId: string;
  txId: string;
}

/**
 * One entry of the merged history: a DFX business transaction with its chain transactions, a chain transaction, or an
 * order of the fiat balance of the linked DFX account. A failed or returned entry shows what was paid and what came
 * back: for a buy, sell, swap or payout the paid leg is `out` and what came back (a released reservation, a returned
 * payout, a chargeback) is a further leg `in`; a returned deposit keeps its `in` leg and shows the amount sent back to
 * the sender as a leg `out`.
 */
export interface WalletHistoryEntry {
  /**
   * Stable: `d-<DFX uid>`, `c-<network id>-<txid>`, or `f-<hash>` for an entry of the fiat balance (an opaque hash of
   * its order or of its single movement, 43 base64url characters).
   */
  id: string;
  kind: WalletHistoryKind;
  state: WalletHistoryState;
  /** ISO 8601. */
  time: string;
  legs: WalletHistoryAssetLeg[];
  fiatLegs: WalletHistoryFiatLeg[];
  chainTxIds: WalletHistoryChainTxRef[];
  /**
   * The DFX reference: the uid of the DFX business transaction, or for an entry of the fiat balance the id of its DFX
   * order, else the uid of the DFX transaction its movement names; null for a chain transaction and for a movement of
   * the fiat balance with neither.
   */
  dfxReference: string | null;
}

/** Query of `GET /wallet/history`: `limit` 1..100; `cursor` is the `nextCursor` of the previous page. */
export interface WalletHistoryQuery {
  limit?: number;
  cursor?: string;
}

/** `GET /wallet/history?limit=&cursor=` (bearer), newest first. 400 `HistoryLimitInvalid`, `HistoryCursorInvalid`. */
export interface WalletHistoryPage {
  entries: WalletHistoryEntry[];
  /** Null on the last page. */
  nextCursor: string | null;
  /** When the sync service last matched the history. */
  matchedAt: string | null;
}

export interface WalletHistoryFee {
  kind: 'network' | 'dfx' | 'payoutNetwork' | 'bank' | 'platform';
  amount: string;
  assetId?: string;
  currency?: string;
}

export interface WalletHistoryRate {
  from: string;
  to: string;
  /** Units of `from` per unit of `to`. */
  rate: string;
  /** `final` includes the fees. */
  kind: 'exchange' | 'final';
}

export interface WalletHistoryChainTransaction extends WalletHistoryChainTxRef {
  direction: 'in' | 'out' | 'self';
  assetId: string;
  amount: string | null;
  /** False when only DFX reported the transaction (a network the wallet does not sync). */
  synced: boolean;
  confirmed: boolean;
  blockTime: string | null;
}

/** `GET /wallet/history/:id` (bearer). 404 `HistoryEntryNotFound`. */
export interface WalletHistoryEntryDetail extends WalletHistoryEntry {
  fees: WalletHistoryFee[];
  rates: WalletHistoryRate[];
  paymentMethod: 'bank' | 'instant' | 'card' | 'crypto' | null;
  times: { created: string; updated: string; completed: string | null };
  chainTransactions: WalletHistoryChainTransaction[];
  /** The DFX state, e.g. `KycRequired` or `PayoutInProgress`. */
  dfx: { uid: string; state: string; reason: string | null } | null;
  /**
   * The movements of the fiat balance the entry is made of (an entry of the fiat balance) or that belong to it (a DFX
   * business transaction that moved the balance), oldest first. Absent on every other entry and while the switch
   * `fiatBalances` is off.
   */
  fiatMovements?: WalletFiatMovement[];
  /**
   * The payment of the Spark wallet the entry is (an entry with the id `s-…`, a `receive` or `send` of `Spark:BTC`):
   * its id in `GET /wallet/spark/payments`, `lightning` or `spark`, and the invoice, the Spark address a send went to
   * and the description of the invoice, null where it names none. Absent on every other entry and while the spark
   * family is off.
   */
  spark?: WalletHistorySparkPayment;
}

/** What the history names of a payment of the Spark wallet ({@link WalletHistoryEntryDetail.spark}). */
export interface WalletHistorySparkPayment {
  paymentId: string;
  method: WalletSparkPaymentKind;
  invoice: string | null;
  address: string | null;
  description: string | null;
}

/** The movements of a fiat balance as the DFX API names them; a later type may follow. */
export type WalletFiatMovementType =
  | 'DepositCredited'
  | 'BuyReserved'
  | 'BuyReservationReleased'
  | 'BuySettled'
  | 'SaleProceedsCredited'
  | 'PayoutReserved'
  | 'PayoutSent'
  | 'PayoutReturned';

/** One movement of a fiat balance of the linked DFX account, in the detail of a history entry. */
export interface WalletFiatMovement {
  /** The DFX id of the movement. */
  id: string;
  type: WalletFiatMovementType | string;
  /** ISO code, `EUR` or `CHF`. */
  currency: string;
  /** Positive decimal string with two places. */
  amount: string;
  /** `in` adds to the available balance (deposit, sale proceeds, release, returned payout); `out` takes from it. */
  direction: WalletHistoryDirection;
  /** ISO 8601. */
  time: string;
}

// --- Business receipts and CoinTracking export (switch `businessReceipts`) -------------------------------------

/**
 * Query of `GET /wallet/history/:id/receipt` (bearer): the PDF receipt of a history entry (`application/pdf`, as a
 * download). 400 `CurrencyInvalid`, `LanguageInvalid`, 403 `WalletFeatureDisabled` (`businessReceipts` or `dfxHistory`
 * off), 404 `HistoryEntryNotFound`, 429 `ReceiptRateLimited` (shared with the chain receipt). A `send`, `receive` or
 * `self` entry is answered by the chain receipt and so also with its answers: 403 `WalletFamilyDisabled`, 404
 * `TransactionNotFound`, 409 `TransactionDropped`, 503 `PricesNotSynced`.
 */
export interface WalletHistoryReceiptQuery {
  currency: WalletFiatCurrency;
  language?: WalletReceiptLanguage;
}

/**
 * `all`: every completed entry; `withoutDfxExport`: only what the DFX account's own CoinTracking export leaves out (bank
 * deposits and payouts, chain transactions without a DFX transaction), so both exports together count nothing twice.
 */
export type WalletCoinTrackingScope = 'all' | 'withoutDfxExport';

/** Query of `GET /wallet/history/export/cointracking` (bearer): a CSV (`text/csv`, as a download). 400 `ScopeInvalid`. */
export interface WalletCoinTrackingQuery {
  scope: WalletCoinTrackingScope;
}

// --- Fiat balances of the linked DFX account (switch `fiatBalances`) -------------------------------------------

export type WalletFiatBalanceCurrency = 'EUR' | 'CHF';

/** Amounts are decimal strings with two places. */
export interface WalletFiatBalance {
  currency: WalletFiatBalanceCurrency;
  available: string;
  /** Reserved for a buy or payout that is not settled yet. */
  reserved: string;
  /** Sale proceeds not credited yet; shown, not part of `total`. */
  pending: string;
  /** `available + reserved`. */
  total: string;
  state: 'ok' | 'stale';
  syncedAt: string;
}

/**
 * `GET /wallet/fiat` (bearer), answered from wallet-api's database. `notLinked` (no or a revoked DFX link) and
 * `notSynced` (linked, never synced) come with `syncedAt` null and no balances; `stale` keeps the last synced amounts.
 */
export interface WalletFiatBalances {
  syncedAt: string | null;
  state: 'ok' | 'stale' | 'notLinked' | 'notSynced';
  /** EUR, then CHF. */
  balances: WalletFiatBalance[];
}

// --- DFX Ultra: watch-only 2-of-3 multisig account (switch `ultra`) ---------------------------------------------
// Bitcoin family routes: 403 `WalletFamilyDisabled` while the family is off, 403 `WalletFeatureDisabled` while `ultra` is
// off. Only public keys reach wallet-api; it never signs. A prepared payment is released with `bitcoinCancelPrepare`.

/**
 * `POST /wallet/ultra/:blockchain/descriptor` (bearer): `wsh(sortedmulti(2,K1,K2,K3))`, each key
 * `[fingerprint/48h/coin h/account h/2h]xpub/<0;1>/*` (coin type 0 on Bitcoin, 1 on the test networks), with an optional
 * `#checksum`; up to 5 per account and blockchain. 400 `DescriptorInvalid`, 409 `DescriptorRegisteredElsewhere`,
 * `TooManyDescriptors`.
 */
export interface WalletUltraDescriptorRequest {
  descriptor: string;
}

/** 201; the same key set again, in any order or spelling, answers the stored registration. */
export interface WalletUltraDescriptorResponse {
  /** The id of the Ultra account. */
  id: string;
  /** Normalized: hardened steps as `h`, fingerprints in lower case, with checksum. */
  descriptor: string;
  /** The first receive address (`/0/0`). */
  firstAddress: string;
}

/** `POST /wallet/ultra/:blockchain/account` (bearer): one Ultra account, or without `id` every one. */
export interface WalletUltraAccountRequest {
  id?: string;
  historyLimit?: number;
}

/** One Ultra account with the account view of the Bitcoin routes. */
export interface WalletUltraWallet {
  id: string;
  descriptor: string;
  /** When the sync service first scanned the gap limit. */
  scannedAt: string | null;
  blockchain: WalletBitcoinBlockchain;
  tipHeight: number;
  balance: WalletBitcoinBalance;
  /** Receive addresses first, then change, by index. */
  addresses: WalletBitcoinAddressSummary[];
  utxos: WalletBitcoinAccountUtxo[];
  history: WalletBitcoinHistoryEntry[];
  historyLimit: number;
  historyComplete: boolean;
  syncedAt: string | null;
  complete: boolean;
  /** Submitted transactions of this Ultra account. */
  outgoing: WalletBitcoinOutgoing[];
}

/** Answer of `POST /wallet/ultra/:blockchain/account`. 404 `DescriptorNotRegistered`. */
export interface WalletUltraAccount {
  /** In the order of registration. */
  wallets: WalletUltraWallet[];
}

/**
 * `POST /wallet/ultra/:blockchain/prepare` (bearer): exactly one of `amount` (integer sats as a decimal string) and
 * `sendAll: true`; `feeRate` a choice (default `normal`) or integer sat/vB. 409 `AccountSyncPending` (with `Retry-After`)
 * until the account is scanned and synced; the other answers are those of the Bitcoin `prepare`.
 */
export type WalletUltraPrepareRequest = {
  id: string;
  destination: string;
  feeRate?: WalletBitcoinFeeRateChoice | number;
} & ({ amount: string; sendAll?: never } | { sendAll: true; amount?: never });

/**
 * 201: an unsigned PSBT (base64) whose inputs carry `witnessUtxo`, `nonWitnessUtxo`, `witnessScript` and the BIP-32
 * derivations of all three keys, as does the change output (change chain 1).
 */
export interface WalletUltraPrepare {
  /** Pass to combine and submit. */
  preparedId: string;
  psbt: string;
  /** The txid the signed transaction will have. */
  txid: string;
  expiresAt: string;
  destination: string;
  /** Sats reaching the destination. */
  amount: number;
  fee: number;
  /** sat/vB. */
  feeRate: number;
  /** 0 without a change output. */
  change: number;
  changeAddress: string | null;
  vsize: number;
  inputs: WalletBitcoinPrepareInput[];
  /** In transaction order. */
  outputs: WalletBitcoinPrepareOutput[];
}

/**
 * `POST /wallet/ultra/:blockchain/combine` (bearer): 1 to 3 partially signed PSBTs of the prepared payment. 400
 * `PsbtCountInvalid`, `TransactionInvalid`, 404 `PrepareNotFound`, 410 `PrepareExpired`, 422 `TransactionMismatch`,
 * `SignatureInvalid`, 429 `SignatureRateLimited` (shared with submit).
 */
export interface WalletUltraCombineRequest {
  preparedId: string;
  psbts: string[];
}

export interface WalletUltraCombineResponse {
  /** The prepared PSBT with every valid signature, base64. */
  psbt: string;
  /** Valid signatures per input, in input order. */
  signatures: number[];
  /** Every input has two valid signatures; submit takes it. */
  complete: boolean;
}

/**
 * `POST /wallet/ultra/:blockchain/submit` (bearer): finalizes a PSBT with two valid signatures on every input (400
 * `TransactionNotSigned` otherwise) and queues the broadcast; answered as the Bitcoin `submit`.
 */
export interface WalletUltraSubmitRequest {
  preparedId: string;
  psbt: string;
  /**
   * The passkey assertion for this prepared payment (`paymentConfirmationBegin` with kind `bitcoin` and the
   * `preparedId`), needed while the account's setting "passkey before every payment" is on; one per submit, not one
   * per co-signer.
   */
  confirmation?: WalletPaymentConfirmation;
}

// --- Spark --------------------------------------------------------------------------------------------------
// The Breez SDK runs in the sync service of wallet-api; the device only signs (wallet-api docs/spark-spike.md). All
// Spark routes are bearer routes and answer 403 `WalletFamilyDisabled` while the spark family is off.
//
// SDK values inside `request.args`, `answer`, `package` and `signature` are JSON with two tagged forms: a byte array
// (`Uint8Array`) is `{ "$bytes": "<lower-case hex>" }`, a `bigint` is `{ "$bigint": "<decimal>" }`. The SDK's
// `number[]` byte fields stay plain arrays.

/** What a Spark identity proof is for: storing the Spark address, or starting a device session. */
export type WalletSparkIdentityPurpose = 'address' | 'session';

/**
 * `POST /wallet/spark/identity-challenge` (bearer, 201): asks for a challenge the device signs to prove that it holds
 * the key of a Spark identity (wallet-api docs/spark-spike.md, section 9). Needed before `PUT /wallet/addresses` with
 * chain `spark` (purpose `address`) and before every `PUT /wallet/spark/session` (purpose `session`).
 */
export interface WalletSparkIdentityChallengeRequest {
  /** The compressed identity public key the device will prove (33 bytes, hex). */
  identityPublicKey: string;
  purpose: WalletSparkIdentityPurpose;
}

/**
 * Answer of `POST /wallet/spark/identity-challenge`. An account has one challenge per purpose; a new one replaces the
 * old one. A challenge is valid for 120 s and can be used once, also when the proof fails.
 */
export interface WalletSparkIdentityChallenge {
  purpose: WalletSparkIdentityPurpose | string;
  /** In lower-case hex. */
  identityPublicKey: string;
  /** 32 random bytes, hex. */
  challenge: string;
  /**
   * The text to sign: five lines joined with `\n`, without a final line end: the title `DFX wallet: prove Spark
   * identity`, `purpose: …`, `account: <wallet account id>`, `identity: …`, `challenge: …`. The device signs it only
   * after it found every value to be its own.
   */
  message: string;
  /** ISO 8601. */
  expiresAt: string;
}

/**
 * The proof of a Spark identity: the challenge and the identity key's signature of its message (ECDSA secp256k1 over
 * SHA-256 of the UTF-8 text, 64 bytes `r || s` as 128 hex characters), sent in the body of `PUT /wallet/addresses`
 * and `PUT /wallet/spark/session`.
 */
export interface WalletSparkIdentityProof {
  challenge: string;
  signature: string;
}

/**
 * `PUT /wallet/spark/session` (bearer): starts or renews the device session, with the proof of the identity for
 * purpose `session`. 400 `SparkIdentityProofRequired` without `challenge` or `signature`, 403
 * `SparkIdentityProofInvalid` for a proof that does not hold (also a challenge that expired, was replaced or was used
 * before), 409 `SparkIdentityInUse` while another account holds a live session on the identity, 409
 * `SparkAddressMissing` and `SparkIdentityMismatch` as before.
 */
export interface WalletSparkStartSessionRequest extends Partial<WalletSparkIdentityProof> {
  /** Compressed identity public key of account 1 (hex); must match the stored Spark address. */
  identityPublicKey: string;
}

export interface WalletSparkSessionView {
  live: boolean;
  startedAt: string;
  lastSeenAt: string;
}

/** Answer of `PUT /wallet/spark/session` and `GET /wallet/spark/state` (bearer). */
export interface WalletSparkState {
  session: WalletSparkSessionView | null;
  wallet: {
    status: string;
    /**
     * A short code of the last error of the wallet's sync, or `null`. Two of them say that an incoming transfer could
     * not be claimed because of its size ({@link WalletSparkStateSizeErrorCode}, `sparkStateSizeError`):
     * `claim-leaf-limit` and `claim-answer-too-large`; `claim-sign-context` says that the sync service had no leaf
     * data to hand the device ({@link WalletSparkStateSignErrorCode}, `sparkStateSignError`).
     */
    errorCode: WalletSparkStateSizeErrorCode | WalletSparkStateSignErrorCode | string | null;
    balanceSats: number | null;
    /**
     * The value of `balanceSats` at wallet-api's current prices; `null` while no balance is synced, absent on a
     * wallet-api before the field. The client converts nothing itself.
     */
    balanceFiat?: WalletSparkBalanceFiat | null;
    syncedAt: string | null;
  };
}

/**
 * `wallet.balanceFiat` of {@link WalletSparkState}: each value a decimal string with two places, or `null` when the
 * price of that currency is missing or older than 60 seconds (a balance is never valued at an old price).
 */
export interface WalletSparkBalanceFiat {
  chf: string | null;
  eur: string | null;
  usd: string | null;
  /** The oldest source time of the prices the values were computed with, ISO 8601; `null` when no currency has a value. */
  priceTime: string | null;
  /** True when at least one of the three currencies has no value. */
  stale: boolean;
}

/**
 * The job of the sync service that caused a sign request. `address` registers the wallet's own Lightning address; its
 * `jobRef` is the `id` that `GET /wallet/spark/lightning-address` answers with `pending`.
 */
export type WalletSparkJob = 'session' | 'claim' | 'receive' | 'send' | 'address';

/** `spark`: the SDK's `ExternalSparkSigner`; `breez`: its `ExternalBreezSigner`. */
export type WalletSparkSignerKind = 'spark' | 'breez';

/** One pending call of the sync service's signer proxy. */
export interface WalletSparkSignRequest {
  id: string;
  /** A string on the wire; anything but {@link WalletSparkJob} is refused by the device. */
  job: WalletSparkJob | string;
  /** Id of the receive or send request (jobs `receive`, `send`) or of the address row (`address`), else null. */
  jobRef: string | null;
  signer: WalletSparkSignerKind | string;
  /** SDK signer method in camelCase, e.g. `signAuthenticationChallenge`. */
  method: string;
  /**
   * `{ args: [...] }`, the method arguments in the JSON encoding above. A `prepareTransfer` and a `prepareClaim`
   * request carry `context` next to `args`: the `WalletSparkSignContext` of the leaves they name
   * (`decodeWalletSparkSignContext`), without which the device does not sign for them.
   */
  request: unknown;
  createdAt: string;
  expiresAt: string;
}

/** `GET /wallet/spark/sign-requests?waitSeconds=0..25` (bearer, long poll; also the session's heartbeat). */
export interface WalletSparkSignRequests {
  requests: WalletSparkSignRequest[];
}

/** `POST /wallet/spark/sign-requests/:id/answer` (bearer, 204): the method's result in the JSON encoding above. */
export interface WalletSparkAnswerRequest {
  answer: unknown;
}

/** Refusal codes the device sends; the server accepts any `^[a-z][a-z-]{0,39}$`. */
export type WalletSparkRefusalCode =
  | 'policy'
  | 'unknown-method'
  | 'invalid-request'
  | 'user-declined'
  | 'locked'
  // wallet-api answered the device's answer or signature with 413 `SparkAnswerTooLarge`: the device refuses instead
  // of sending it again. wallet-api then ends a send as `failed` with the error code `answer-too-large`, and a claim
  // with the wallet error code `claim-answer-too-large`.
  | 'answer-too-large';

/**
 * `errorCode` of a send ({@link WalletSparkSend}) that ended `failed` (or `refused`) because of the size of what the
 * device would have had to sign. Neither changes when the same payment is tried again as it is:
 * - `leaf-limit`: the payment needs a signature over more leaves than wallet-api asks a device to sign at once (48);
 *   no sign request was made;
 * - `answer-too-large`: the device signed, wallet-api refused its answer as too large (413 `SparkAnswerTooLarge`), and
 *   the device refused the request with this code.
 */
export type WalletSparkSendSizeErrorCode = 'leaf-limit' | 'answer-too-large';

/** Every {@link WalletSparkSendSizeErrorCode}. */
export const WALLET_SPARK_SEND_SIZE_ERROR_CODES: readonly WalletSparkSendSizeErrorCode[] = [
  'leaf-limit',
  'answer-too-large',
];

/**
 * `wallet.errorCode` of {@link WalletSparkState} (`GET /wallet/spark/state`) while an incoming transfer could not be
 * claimed because of its size; the wallet stays `ready`, the transfer stays pending at the operators, and the next
 * sync that claims clears the code:
 * - `claim-leaf-limit`: the transfer has more leaves than wallet-api asks a device to sign at once (48);
 * - `claim-answer-too-large`: the device's answer to the claim was too large for wallet-api (413).
 */
export type WalletSparkStateSizeErrorCode = 'claim-leaf-limit' | 'claim-answer-too-large';

/** Every {@link WalletSparkStateSizeErrorCode}. */
export const WALLET_SPARK_STATE_SIZE_ERROR_CODES: readonly WalletSparkStateSizeErrorCode[] = [
  'claim-leaf-limit',
  'claim-answer-too-large',
];

/**
 * `errorCode` of a send ({@link WalletSparkSend}) that ended `failed` because wallet-api's sync service could not hand
 * the device what it signs, or because the leaf swap of the send did not go as the user confirmed it. Nothing was
 * paid; a new payment shows what holds then:
 * - `sign-context`: there was no leaf data to hand over for the package or the swap, so the device was not asked;
 * - `package-value`: the leaves of the package were not worth exactly amount plus fee;
 * - `swap-cap`: the payment needs a leaf swap that gives away more than the device allows (1,000,000 sats);
 * - `swap-not-minimal`: the swap named a leaf the payment does not need;
 * - `swap-changed`: when the confirmed swap was to run, amount, fee or the value to swap were no longer the confirmed
 *   ones, or the package after the swap had another amount or fee;
 * - `swap-incomplete`: after its one swap the leaves still did not add up; a confirmation is good for one swap;
 * - `swap-interrupted`: the outcome of the swap is unknown, and the payment was not sent: the publish of the signed
 *   swap failed (its error does not tell whether the leaves reached the service provider), or the sync service stopped
 *   during the swap. What the swap moved comes back to the wallet with a later sync, so the balance may show less
 *   until then.
 */
export type WalletSparkSendSwapErrorCode =
  | 'sign-context'
  | 'package-value'
  | 'swap-cap'
  | 'swap-not-minimal'
  | 'swap-changed'
  | 'swap-incomplete'
  | 'swap-interrupted';

/** Every {@link WalletSparkSendSwapErrorCode}. */
export const WALLET_SPARK_SEND_SWAP_ERROR_CODES: readonly WalletSparkSendSwapErrorCode[] = [
  'sign-context',
  'package-value',
  'swap-cap',
  'swap-not-minimal',
  'swap-changed',
  'swap-incomplete',
  'swap-interrupted',
];

/**
 * `wallet.errorCode` of {@link WalletSparkState} while an incoming transfer could not be claimed because the sync
 * service had no leaf data to hand the device (`claim-sign-context`); the wallet stays `ready`, the transfer stays
 * pending at the operators, and the next sync that claims clears the code.
 */
export type WalletSparkStateSignErrorCode = 'claim-sign-context';

/** Every {@link WalletSparkStateSignErrorCode}. */
export const WALLET_SPARK_STATE_SIGN_ERROR_CODES: readonly WalletSparkStateSignErrorCode[] = ['claim-sign-context'];

/** The swap or sign-context error code of a send, or `undefined` when its `errorCode` is none of them. */
export function sparkSendSwapError(send: { errorCode?: string | null }): WalletSparkSendSwapErrorCode | undefined {
  return WALLET_SPARK_SEND_SWAP_ERROR_CODES.find((code) => code === send.errorCode);
}

/** The sign-context error code of the wallet state, or `undefined` when `wallet.errorCode` is none of them. */
export function sparkStateSignError(state: {
  wallet: { errorCode?: string | null };
}): WalletSparkStateSignErrorCode | undefined {
  return WALLET_SPARK_STATE_SIGN_ERROR_CODES.find((code) => code === state.wallet.errorCode);
}

/** The size error code of a send, or `undefined` when its `errorCode` is none (no error, or another one). */
export function sparkSendSizeError(send: { errorCode?: string | null }): WalletSparkSendSizeErrorCode | undefined {
  return WALLET_SPARK_SEND_SIZE_ERROR_CODES.find((code) => code === send.errorCode);
}

/** The size error code of the wallet state, or `undefined` when `wallet.errorCode` is none (no error, or another one). */
export function sparkStateSizeError(state: {
  wallet: { errorCode?: string | null };
}): WalletSparkStateSizeErrorCode | undefined {
  return WALLET_SPARK_STATE_SIZE_ERROR_CODES.find((code) => code === state.wallet.errorCode);
}

/**
 * `POST /wallet/spark/sign-requests/:id/refusal` (bearer, 204), and `POST /wallet/spark/send/:id/refusal` (bearer; closes
 * a prepared send as `refused` and answers the send).
 */
export interface WalletSparkRefusalRequest {
  code: WalletSparkRefusalCode;
}

export interface WalletSparkPaymentsQuery {
  /** 0..10000, default 0. */
  offset?: number;
  /** 1..100, default 20. */
  limit?: number;
}

/** `in`: received; `out`: sent. No other value. */
export type WalletSparkPaymentDirection = 'in' | 'out';

/** `lightning`: paid over a BOLT11 invoice; `spark`: a transfer between Spark wallets. No other value. */
export type WalletSparkPaymentKind = 'lightning' | 'spark';

/**
 * `pending`: not final yet, it may still change with a later sync; `completed`: final, the amount arrived or left;
 * `failed`: final, nothing arrived or left. No other value.
 */
export type WalletSparkPaymentStatus = 'pending' | 'completed' | 'failed';

/**
 * One payment of the wallet's history as wallet-api answers it: a stable shape of wallet-api with closed sets for
 * `direction`, `kind` and `status`. Every field is always present. A client shows it as it is and derives nothing.
 */
export interface WalletSparkPayment {
  /** Unique per account and stable; `paymentId` of a send (`GET /wallet/spark/send/:id`) names it. */
  id: string;
  direction: WalletSparkPaymentDirection;
  kind: WalletSparkPaymentKind;
  status: WalletSparkPaymentStatus;
  /** The amount in sats, without the fee; a whole number. */
  amountSats: number;
  /** The fee the wallet paid, in sats. */
  feeSats: number;
  /** The time of the payment, ISO 8601 in UTC with milliseconds. */
  time: string;
  /**
   * The BOLT11 invoice of the payment: the one the wallet reports, else the invoice of the account's send that made
   * it; `null` when neither names one.
   */
  invoice: string | null;
  /**
   * The Spark address a sent payment went to, from the account's send that made it; `null` for a received payment
   * and for a payment no send of wallet-api made.
   */
  address: string | null;
  /** The description of the invoice of a Lightning payment, as the wallet reports it; `null` when it has none. */
  description: string | null;
}

/**
 * Answer of `GET /wallet/spark/payments?offset&limit` (bearer, 200): the payments of the account, newest first, from
 * what wallet-api's sync service stored last (`wallet.syncedAt` of `GET /wallet/spark/state` says when). `payments`
 * is always present, empty when there is none. Paging: `offset` 0..10000 and `limit` 1..100 of
 * {@link WalletSparkPaymentsQuery}; a page shorter than `limit` is the last one. The payment of a published send
 * stays in this list after the send itself was removed.
 */
export interface WalletSparkPayments {
  payments: WalletSparkPayment[];
}

/** `POST /wallet/spark/receive` (bearer). */
export interface WalletSparkCreateReceiveRequest {
  method: 'bolt11' | 'sparkAddress';
  amountSats?: number;
  /**
   * For `bolt11` only, instead of `amountSats`: wallet-api converts it once with its current price, rounded up to the
   * next sat, and the invoice asks for those sats. Both at once answer 400 `SparkAmountConflict`; a malformed one, or
   * one with `sparkAddress`, 400 `SparkAmountInvalid`; without a price of the last 60 seconds 503 `PricesNotSynced`.
   */
  amountFiat?: WalletSparkAmountFiat;
  /** At most 639 characters. */
  description?: string;
}

/** Answer of `POST /wallet/spark/receive` and `GET /wallet/spark/receive/:id` (bearer). */
export interface WalletSparkReceive {
  id: string;
  method: 'bolt11' | 'sparkAddress' | string;
  amountSats: number | null;
  description: string | null;
  /** `requested`, `ready` or `failed`. */
  status: 'requested' | 'ready' | 'failed' | string;
  paymentRequest: string | null;
  errorCode: string | null;
  /**
   * For `bolt11` once `paymentRequest` is there: when the invoice expires, ISO 8601; `null` before, and for
   * `sparkAddress`. This and the three fields below are absent on a wallet-api before them.
   */
  invoiceExpiresAt?: string | null;
  /**
   * For `bolt11`: `true` once wallet-api's sync service has stored a completed incoming payment of this invoice, else
   * `false` (`status` stays `ready`). `null` for `sparkAddress`: an address is not paid once, its payments are in
   * `GET /wallet/spark/payments`.
   */
  paid?: boolean | null;
  /** The time of that payment, ISO 8601; `null` while not paid. */
  paidAt?: string | null;
  /** The id of that payment in `GET /wallet/spark/payments`; `null` while not paid. */
  paymentId?: string | null;
  /**
   * For an invoice asked for in fiat: the amount as entered (two decimal places) and the price its sats (`amountSats`)
   * were converted with; `null` for one in sats or without an amount. Absent on a wallet-api before them.
   */
  amountFiat?: WalletSparkAmountFiat | null;
  rate?: WalletSparkRate | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * An amount in fiat: `amount` a decimal string with at most nine digits before the point and at most two after it,
 * without a sign or a leading zero, above zero (`"10.50"`, `"10.5"`, `"10"`). A send answers it with two decimal
 * places.
 */
export interface WalletSparkAmountFiat {
  amount: string;
  currency: WalletFiatCurrency;
}

/** The price a fiat amount was converted with: `price` of one bitcoin in `currency`, `time` of that quote (ISO 8601). */
export interface WalletSparkRate {
  currency: WalletFiatCurrency | string;
  price: number;
  time: string;
}

/**
 * `POST /wallet/spark/send` (bearer, 201). A Spark address needs an amount (400 `SparkAmountRequired`), for an invoice
 * both amounts are optional; `amountSats` and `amountFiat` at once answer 400 `SparkAmountConflict`, a malformed
 * `amountFiat` 400 `SparkAmountInvalid`, an invoice that has expired 410 `SparkInvoiceExpired`, a fiat amount without
 * a price of the last 60 seconds 503 `PricesNotSynced`. While another send of the account holds the invoice: 409
 * `SparkInvoiceSendOpen`, whose error names that send as `sendId` (`ApiException.sendId`).
 */
export interface WalletSparkCreateSendRequest {
  /**
   * What the user pasted or scanned: a Spark address or a BOLT11 invoice (an optional `lightning:` prefix is
   * dropped), as `normalized` of `POST /wallet/destination` answers it. Anything else is refused with 400
   * `SparkDestinationUnsupported`. Required unless `lookupId` is given.
   */
  destination?: string;
  /**
   * Instead of `destination`: the id of a resolved LNURL lookup of the account ({@link WalletLnurlLookup}); the send
   * pays the invoice of its offer. 404 `LnurlLookupNotFound`, 409 `LnurlLookupNotReady` or `LnurlLookupFailed`, 400
   * `SparkLookupConflict` with a destination as well, 410 `SparkInvoiceExpired` when its quote or invoice ran out.
   */
  lookupId?: string;
  /** 1 to 2,100,000,000,000,000. */
  amountSats?: number;
  /** Instead of `amountSats`: wallet-api converts it once with its current price and rounds up to the next sat. */
  amountFiat?: WalletSparkAmountFiat;
  /**
   * A UUID the device makes once per payment intent and sends with every repetition of the request. The same id with
   * the same destination and amount answers the same send again (201) in whatever state it is, and stores nothing; with
   * another destination or amount it answers 409 `SparkRequestIdConflict`.
   */
  clientRequestId?: string;
}

export type WalletSparkSendKind = 'bolt11' | 'sparkAddress';

/**
 * `publishing`: the sync service is publishing the signed package; `unknown`: the outcome of a publish is not known
 * yet and is settled from the wallet's payments, never by publishing again.
 */
export type WalletSparkSendStatus =
  | 'requested'
  | 'prepared'
  | 'signed'
  | 'publishing'
  | 'published'
  | 'unknown'
  | 'failed'
  | 'refused'
  | 'expired';

/**
 * The leaf swap a send needs before its package exists: the wallet's leaves do not add up to amount plus fee, so
 * leaves worth `sats` go to the service provider, which sends leaves of the same total back in the denominations the
 * payment needs. The swap runs only after the user confirmed the send with it (`POST /wallet/spark/send/:id/confirm`).
 */
export interface WalletSparkSendSwap {
  /** The value of the leaves the swap gives to the service provider, in sats. */
  sats: number;
  /** When the device said the user confirmed the send with this swap, ISO 8601; `null` before. */
  confirmedAt: string | null;
}

/**
 * Answer of every send route: `POST /wallet/spark/send`, `GET /wallet/spark/send/:id`, and `POST
 * /wallet/spark/send/:id/signature`, `/refusal`, `/renew` and `/confirm` (bearer). Every field is always present; one
 * without a value is `null`.
 */
export interface WalletSparkSend {
  id: string;
  /** As stored: the invoice in lower case, or the Spark address. */
  destination: string;
  kind: WalletSparkSendKind | string;
  /** For `bolt11`: when the invoice expires, ISO 8601; `null` for `sparkAddress`. */
  invoiceExpiresAt: string | null;
  /** The amount requested, in sats: the request's `amountSats`, or the conversion of `amountFiat`. */
  amountSats: number | null;
  /** As stored, `amount` with two decimal places; `null` when the amount was not entered in fiat. */
  amountFiat: WalletSparkAmountFiat | null;
  /** The price `amountFiat` was converted with; `null` without `amountFiat`. It never changes, also not on a renewal. */
  rate: WalletSparkRate | null;
  /** The request id, in lower case. */
  clientRequestId: string | null;
  status: WalletSparkSendStatus | string;
  /**
   * The SDK's `UnsignedTransferPackage` in the JSON encoding above, while `prepared`; `null` while a prepared send
   * waits for its leaf swap ({@link swap}).
   */
  package: unknown;
  /**
   * The leaf swap the send needs first, or `null` when it needs none. A send that needs one is `prepared` with
   * `package` and `signContext` `null` and `amountSat`, `feeSat` and `swap.sats` set: the user confirms amount, fee
   * and the swap, the device calls `POST /wallet/spark/send/:id/confirm`, the sync service swaps once, and the package
   * follows with `swap.confirmedAt` set. Absent on a wallet-api before the field.
   */
  swap?: WalletSparkSendSwap | null;
  /**
   * With `package`: the `WalletSparkSignContext` (purpose `send`) of the leaves the package gives away
   * (`decodeWalletSparkSignContext`). The device signs no package without it: it rebuilds the refunds of these
   * leaves and checks that their values are the confirmed amount and fee. Absent on a wallet-api before it.
   */
  signContext?: unknown;
  amountSat: number | null;
  feeSat: number | null;
  /** The SDK's `TransferTarget`. */
  target: unknown;
  /**
   * For a send of an LNURL lookup (`lookupId`): the lookup and its offer as they were when the send was made; its
   * invoice is `destination`. `null` for every other send; absent on a wallet-api before it.
   */
  lnurl?: WalletSparkSendLnurl | null;
  paymentId: string | null;
  /**
   * Why the send ended without a payment: a short code, or `null`. For a refused send it is the device's refusal
   * code. Two codes say that the payment cannot be signed because of its size
   * ({@link WalletSparkSendSizeErrorCode}, `sparkSendSizeError`): `leaf-limit` and `answer-too-large`. Others say
   * that the device was handed nothing it signs, or that the leaf swap of the send did not go as confirmed
   * ({@link WalletSparkSendSwapErrorCode}, `sparkSendSwapError`).
   */
  errorCode: WalletSparkSendSizeErrorCode | WalletSparkSendSwapErrorCode | string | null;
  createdAt: string;
  preparedAt: string | null;
  signedAt: string | null;
  publishedAt: string | null;
  expiresAt: string | null;
  updatedAt: string;
  /**
   * Never sent by wallet-api: set by the device's session (`sends()` of `SparkDeviceSession`) on an unsigned row of a
   * payment this device already signed a package of. Such a row is listed without its `clientRequestId` (decline-only)
   * and is never signed again; the earlier payment may still complete, so it must not be paid again.
   */
  deviceSigned?: boolean;
}

// --- LNURL lookups of scan to pay (bearer; switch `walletLookups.lnurl` of wallet-api) --------------------------

export type WalletLnurlLookupStatus = 'pending' | 'invoice' | 'amountRequired' | 'failed';

/** The invoice of an offer, as the sync service of wallet-api checked it. The device decodes and checks it again. */
export interface WalletLnurlOfferInvoice {
  bolt11: string;
  amountMsat: number;
  amountSats: number;
  expiresAt: string;
  paymentHash: string;
  descriptionHash: string;
}

/**
 * What a resolved LNURL-pay target offers (wallet-api `src/lnurl/lnurl-offer.ts`): the values the app shows and the
 * device checks before it signs, and the link, host, link id, callback and quote with which a device can ask the DFX
 * API for the same invoice itself.
 */
export interface WalletLnurlOffer {
  kind: 'openCryptoPay' | 'lnurlPay' | 'lightningAddress' | string;
  address?: string;
  /** The URL of the pay request as the scanned text names it. */
  link: string;
  host: string;
  /** The DFX link or payment id of the callback (`…/lnurlp/cb/<id>`). */
  linkId?: string;
  callback: string;
  /** The metadata exactly as the pay request answered it: the input of the invoice's description hash. */
  metadata: string;
  /** Its `text/plain` entry. */
  description: string;
  merchant?: { displayName?: string; recipientName?: string };
  minSendableMsat: number;
  maxSendableMsat: number;
  quote?: { id: string; expiresAt: string; paymentId?: string };
  fiat?: { asset: string; amount: number };
  invoice?: WalletLnurlOfferInvoice;
  /** The earliest of the quote's and the invoice's expiry, ISO 8601. */
  expiresAt?: string;
}

/**
 * Answer of `POST /wallet/lnurl/lookups`, `GET /wallet/lnurl/lookups/:id` and `POST /wallet/lnurl/lookups/:id/renew`
 * (bearer). `errorCode` is one of wallet-api's failure codes (`noLightning`, `notPayRequest`, `hostNotAllowed`,
 * `expired`, `amountChanged`, `amountOutOfRange`, `nothingToPay`, ...).
 */
export interface WalletLnurlLookup {
  id: string;
  kind: 'lnurlPay' | 'lightningAddress' | string;
  target: string;
  address: string | null;
  amountSats: number | null;
  seenAmountSats: number | null;
  status: WalletLnurlLookupStatus | string;
  errorCode: string | null;
  offer: WalletLnurlOffer | null;
  requestedAt: string;
  resolvedAt: string | null;
}

/**
 * `POST /wallet/lnurl/lookups` (bearer, 201): what was scanned or pasted (an LNURL, an `lnurlp://` URI, a DFX payment
 * link or a Lightning address of a listed host), and for a pay request without a fixed amount the amount the user
 * chose. 400 `DestinationUnrecognized` or `DestinationUnsupported`, 403 `LookupDisabled` while the lookup is off, 429
 * `LnurlLookupTooMany` or `LnurlLookupRateLimited`.
 */
export interface WalletLnurlCreateLookupRequest {
  input: string;
  amountSats?: number;
  /** For a renewal by hand: the amount the user saw before; a fixed amount that differs ends `amountChanged`. */
  seenAmountSats?: number;
}

/** The lookup of a send and its offer as they were when the send was made ({@link WalletSparkSend}). */
export interface WalletSparkSendLnurl {
  lookupId: string;
  offer: WalletLnurlOffer;
}

/** `GET /wallet/spark/sends?open=` (bearer). */
export interface WalletSparkSendsQuery {
  /** `true`: only the sends that are not final. Absent or `false`: also those that became final in the last 24 hours. */
  open?: boolean;
}

/**
 * Answer of `GET /wallet/spark/sends` (bearer, 200; read from wallet-api's database only): the sends that are not
 * final (`requested`, `prepared`, `signed`, `publishing`, `unknown`; at most 50) and, unless `open=true`, those that
 * became final within the last 24 hours (`published`, `failed`, `refused`, `expired`; at most 20), newest first, each
 * exactly as `GET /wallet/spark/send/:id` answers it. No paging. 400 `BadRequest` for another `open` value. The
 * device keeps no storage of its own for an unfinished payment: after a reload it reads this list.
 */
export interface WalletSparkSends {
  sends: WalletSparkSend[];
}

/**
 * `POST /wallet/spark/send/:id/signature` (bearer): the SDK's `TransferSignature` in the JSON encoding above. 410
 * `SparkRequestExpired` for a package that has run out by time (the client then renews the send), 409
 * `SparkRequestClosed` for a send that is not `prepared`.
 *
 * `POST /wallet/spark/send/:id/renew` (bearer, no body, 201 with the send): a prepared send the device has not signed
 * (its package valid or run out), or an expired send that was never signed, goes back to `requested` with `package`,
 * `amountSat`, `feeSat`, `target`, `preparedAt` and `expiresAt` `null`; a `requested` send is answered unchanged. 409
 * `SparkRequestClosed` for a send that is signed, publishing, published, unknown, failed, refused, or expired after
 * its signature; 410 `SparkInvoiceExpired`; 409 `SparkInvoiceSendOpen` with `sendId`; 429 `SparkTooManyOpenRequests`;
 * 404 `SparkRequestNotFound`.
 *
 * `POST /wallet/spark/send/:id/confirm` (bearer, no body, 201 with the send): the user confirmed a prepared send that
 * waits for its leaf swap (`swap` set, no package). The sync service then swaps once and stores the package. Sent
 * again for a confirmed send it changes nothing and answers the send as it is. 404 `SparkRequestNotFound`; 409
 * `SparkRequestClosed` for a send that is not `prepared` or has no swap to confirm; 410 `SparkRequestExpired` when the
 * prepared send ran out before the confirmation arrived (the client then renews it, and the user confirms again).
 */
export interface WalletSparkSendSignatureRequest {
  signature: { type: 'transfer'; signed: unknown };
  /**
   * The passkey assertion for this send (`paymentConfirmationBegin` with kind `spark` and the send's `id`), needed
   * while the account's setting "passkey before every payment" is on (403 `PaymentConfirmationRequired` without it).
   * It is used up before the signature is stored: a renewed package needs a new one.
   */
  confirmation?: WalletPaymentConfirmation;
}

// --- Payment confirmation ("passkey before every payment") ----------------------------------------------------
// A setting of the wallet account, off by default (feature `paymentConfirmation`; 403 `WalletFeatureDisabled` on the
// four routes while the feature is off, and the payment routes then ignore the setting). While it is on, the routes
// that take the device's signature of a payment (`POST bitcoin/:blockchain/submit`, `POST ultra/:blockchain/submit`,
// `POST spark/send/:id/signature`) store it only together with a fresh passkey assertion with user verification for
// exactly that payment: 403 `PaymentConfirmationRequired` (with `userMessage`, `retryable` false) without it. Other
// codes: 400 `ChallengeInvalid`, 400 `PrfResultsRefused`, 404 `PasskeyCredentialNotFound`, 401
// `PasskeyCredentialRevoked`, 404 `PrepareNotFound` / `SparkRequestNotFound` (begin), 429 `ChallengeRateLimited`, 503
// `ChallengeLockBusy`.

/** `GET /wallet/payment-confirmation` (bearer), and the answer of `PUT /wallet/payment-confirmation/setting`. */
export interface WalletPaymentConfirmationSetting {
  passkeyBeforePayment: boolean;
}

/**
 * Answer of `POST /wallet/payment-confirmation/setting/begin` and `POST /wallet/payment-confirmation/begin` (bearer):
 * WebAuthn request options (`challenge`, `rpId`, `timeout` 60000, `userVerification: 'required'`, `allowCredentials`
 * with the account's active passkeys) and the `challengeId`. A challenge lives 300 s and is used once.
 */
export type WalletPaymentConfirmationBeginResponse = WalletAuthenticateBeginResponse;

/**
 * A passkey assertion with the id of its challenge: `response` is the `AuthenticationResponseJSON` of
 * `navigator.credentials.get`, with user verification and WITHOUT PRF results (400 `PrfResultsRefused` otherwise).
 */
export interface WalletPaymentConfirmation {
  challengeId: string;
  response: WalletWebAuthnResponseJSON;
}

/**
 * `PUT /wallet/payment-confirmation/setting` (bearer): the new value with the assertion of `setting/begin`. Switching
 * on and switching off both need it; the challenge is bound to the account and to the session that began it.
 */
export interface WalletPaymentConfirmationSettingRequest extends WalletPaymentConfirmation {
  passkeyBeforePayment: boolean;
}

/** `bitcoin`: a prepared payment of the Bitcoin routes or of a DFX Ultra account; `spark`: a Spark send. */
export type WalletPaymentKind = 'bitcoin' | 'spark';

/**
 * `POST /wallet/payment-confirmation/begin` (bearer): the challenge of the assertion for one payment. `paymentId` is
 * the `prepareId` of a prepared Bitcoin payment (Ultra: `preparedId`) or the `id` of a Spark send. Answered whatever
 * the setting says; one assertion allows one signature.
 */
export interface WalletPaymentConfirmationBeginRequest {
  kind: WalletPaymentKind;
  paymentId: string;
}

/**
 * `GET /wallet/spark/lightning-address` (bearer; spark family, then feature `lightningAddress`, both 403 before the
 * session check): the wallet's own Lightning address as the sync service of wallet-api keeps it. `pending` before the
 * sync service has a row for the identity of the account's Spark address and, with `id`, while its row waits for the
 * register (the sign request of the job `address` names that `id` as `jobRef`); `registered` with the address
 * `<name>@<domain>` once the LNURL server registered it; `failed` with a short code of the last attempt (for example
 * `sign-refused`, `sign-timeout`, `unreachable`, `server-error`, `rate-limited`, `name-taken`).
 */
export type WalletSparkLightningAddress =
  | { status: 'pending'; id?: string }
  | { status: 'registered'; address: string }
  | { status: 'failed'; errorCode: string };

// --- Proxies ------------------------------------------------------------------------------------------------

/** JSON-RPC request or batch item for `POST /wallet/evm/:chainId/rpc`. */
export interface WalletEvmRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: unknown[];
}
