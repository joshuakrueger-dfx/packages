import fixture from '../fixtures/derivation-v1.json';
import type { WalletApi } from '@dfx.swiss/core';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { KeyRing, withPrivateKey } from '../../derivation/keyring';
import { hexToBytes } from '../../util/bytes';
import { BREEZ_SIGNER_METHODS, SPARK_SIGNER_METHODS } from '../../spark/device/spark-device-signer';
import type { BreezSdkModule, SdkExternalSigners } from '../../spark/sdk-types';
import { SPARK_NETWORKS } from '../../config/spark-network';

/** First known-answer vector: mnemonic and its Breez account-1 identity (generated with Breez SDK Spark 0.28.3). */
export const KAT = fixture.vectors[0];
export const KAT_MNEMONIC = KAT.mnemonic;
export const KAT_IDENTITY = KAT.spark.identityPublicKey;
/** A valid identity of another vector, i.e. a wallet that is not ours. */
export const OTHER_IDENTITY = fixture.vectors[1].spark.identityPublicKey;

export function katKeys(): KeyRing {
  return KeyRing.fromMnemonic(KAT_MNEMONIC, { bitcoinNetwork: 'mainnet' });
}

export function bytesOf(hex: string): { bytes: number[] } {
  return { bytes: Array.from(hexToBytes(hex)) };
}

/** The wallet account the fake wallet-api issues identity challenges for. */
export const FAKE_ACCOUNT_ID = '0193002d-0000-7000-8000-00000000aaaa';
/** The challenge the fake wallet-api issues: 32 bytes, hex. */
export const FAKE_CHALLENGE = 'c0ffee'.padEnd(64, '0');

let katRing: KeyRing | undefined;

/**
 * What the SDK's `signMessage` answers for the known-answer wallet: ECDSA secp256k1 over SHA-256 of the bytes with
 * its Spark identity key, 64 bytes `r || s` as `{ bytes }` (`spark-real-sdk.test.ts` shows that the real SDK answers
 * the same bytes).
 */
export function katSignMessage(message: Uint8Array): { bytes: number[] } {
  katRing ??= katKeys();
  return withPrivateKey(katRing, { family: 'spark' }, (key) => ({
    bytes: Array.from(secp256k1.sign(sha256(message), key).toBytes('compact')),
  }));
}

/**
 * The message wallet-api builds for an identity challenge (its `sparkIdentityProofMessage`), written out here on its
 * own so that the tests do not take it from the code under test.
 */
export function serverProofMessage(purpose: string, accountId: string, identity: string, challenge: string): string {
  return `DFX wallet: prove Spark identity\npurpose: ${purpose}\naccount: ${accountId}\nidentity: ${identity}\nchallenge: ${challenge}`;
}

/** `POST spark/identity-challenge` of a wallet-api that issues challenges for `accountId`. */
export function identityChallenges(accountId = FAKE_ACCOUNT_ID, challenge = FAKE_CHALLENGE): jest.Mock {
  return jest.fn(async (request: { identityPublicKey: string; purpose: string }) => ({
    purpose: request.purpose,
    identityPublicKey: request.identityPublicKey,
    challenge,
    message: serverProofMessage(request.purpose, accountId, request.identityPublicKey, challenge),
    expiresAt: '2026-12-01T12:02:00.000Z',
  }));
}

/** A whole number as a protobuf varint in its shortest form. */
export function varint(value: number): Buffer {
  const out: number[] = [];
  let rest = BigInt(value);
  do {
    const group = Number(rest & BigInt(0x7f));
    rest >>= BigInt(7);
    out.push(rest > BigInt(0) ? group | 0x80 : group);
  } while (rest > BigInt(0));
  return Buffer.from(out);
}

export interface LoginChallengeFields {
  /** Unix seconds. */
  timestamp: number;
  /** Hex; default 32 bytes of `0xa5`. */
  nonce?: string;
  /** Hex; default the identity of the known-answer wallet. */
  publicKey?: string;
  /** Hex; default 32 bytes of `0x5a` (SSP form only). */
  hmac?: string;
}

/**
 * The login challenge of a Spark operator, `spark_authn.Challenge`, written out field by field with Node's Buffer
 * (never by the code under test): `08 01`, `10` timestamp, `1a 20` nonce, `22 21` public key.
 */
export function operatorLoginChallenge(fields: LoginChallengeFields): Buffer {
  return Buffer.concat([
    Buffer.from([0x08, 0x01, 0x10]),
    varint(fields.timestamp),
    Buffer.from([0x1a, 0x20]),
    Buffer.from(fields.nonce ?? 'a5'.repeat(32), 'hex'),
    Buffer.from([0x22, 0x21]),
    Buffer.from(fields.publicKey ?? KAT_IDENTITY, 'hex'),
  ]);
}

/**
 * The login challenge of the SSP, `ssp_authn.ProtectedChallenge`, written out field by field: `08 01`, `52` length
 * { `08 01`, `50` timestamp, `a2 01 20` nonce, `f2 01 21` public key }, `a2 01 20` HMAC.
 */
export function sspLoginChallenge(fields: LoginChallengeFields): Buffer {
  const inner = Buffer.concat([
    Buffer.from([0x08, 0x01, 0x50]),
    varint(fields.timestamp),
    Buffer.from([0xa2, 0x01, 0x20]),
    Buffer.from(fields.nonce ?? 'a5'.repeat(32), 'hex'),
    Buffer.from([0xf2, 0x01, 0x21]),
    Buffer.from(fields.publicKey ?? KAT_IDENTITY, 'hex'),
  ]);
  return Buffer.concat([
    Buffer.from([0x08, 0x01, 0x52, inner.length]),
    inner,
    Buffer.from([0xa2, 0x01, 0x20]),
    Buffer.from(fields.hmac ?? '5a'.repeat(32), 'hex'),
  ]);
}

/**
 * A login challenge the known-answer wallet signs now (`Date.now()`, which a test with fake timers fixes): an
 * operator challenge issued to its identity, as the hex of the wire's `$bytes`.
 */
export function katLoginChallengeHex(nowMs: number = Date.now()): string {
  return operatorLoginChallenge({ timestamp: Math.floor(nowMs / 1000) }).toString('hex');
}

export type FakeHandle = Record<string, jest.Mock> & { free: jest.Mock };

/**
 * The payment hash the fake signer answers `prepareLightningReceive` with (`ExternalPreparedLightningReceive` of SDK
 * 0.28.3: `paymentHash` and the preimage packages for the operators).
 */
export const FAKE_PAYMENT_HASH = '6d'.repeat(32);

/**
 * Signers whose every method is a jest mock; `getIdentityPublicKey` answers `identity`, and `signMessage` signs like
 * the SDK does for the known-answer wallet.
 */
export function fakeSigners(identity: string = KAT_IDENTITY): SdkExternalSigners & {
  sparkSigner: FakeHandle;
  breezSigner: FakeHandle;
  free: jest.Mock;
} {
  const spark: FakeHandle = { free: jest.fn() } as FakeHandle;
  for (const method of SPARK_SIGNER_METHODS) spark[method] = jest.fn(async () => ({ bytes: [1, 2, 3] }));
  spark.getIdentityPublicKey = jest.fn(async () => bytesOf(identity));
  spark.signMessage = jest.fn(async (message: Uint8Array) => katSignMessage(message));
  spark.prepareLightningReceive = jest.fn(async () => ({
    paymentHash: Array.from(hexToBytes(FAKE_PAYMENT_HASH)),
    operatorPreimagePackages: [],
  }));
  const breez: FakeHandle = { free: jest.fn() } as FakeHandle;
  for (const method of BREEZ_SIGNER_METHODS) breez[method] = jest.fn(async () => ({ bytes: [4] }));
  return { sparkSigner: spark, breezSigner: breez, free: jest.fn() };
}

export function fakeModule(signers = fakeSigners()): BreezSdkModule & { defaultExternalSigners: jest.Mock } {
  return { defaultExternalSigners: jest.fn(() => signers) };
}

export function fakeLoader(module: BreezSdkModule = fakeModule()): { load: jest.Mock } {
  return { load: jest.fn(async () => module) };
}

/** Every Spark route of WalletApi as a jest mock with harmless defaults. */
export type FakeWalletApi = { [K in keyof WalletApi as K extends `spark${string}` ? K : never]: jest.Mock };

export function fakeWalletApi(): FakeWalletApi & WalletApi {
  const api: FakeWalletApi = {
    sparkIdentityChallenge: identityChallenges(),
    sparkStartSession: jest.fn(async () => ({ session: null, wallet: {} })),
    sparkEndSession: jest.fn(async () => undefined),
    sparkState: jest.fn(async () => ({ session: null, wallet: { status: 'idle' } })),
    sparkSignRequests: jest.fn(async () => ({ requests: [] })),
    sparkAnswerSignRequest: jest.fn(async () => undefined),
    sparkRefuseSignRequest: jest.fn(async () => undefined),
    sparkPayments: jest.fn(async () => ({ payments: [] })),
    sparkCreateReceive: jest.fn(),
    sparkReceive: jest.fn(),
    sparkCreateSend: jest.fn(),
    sparkSend: jest.fn(),
    sparkSignSend: jest.fn(),
    sparkRefuseSend: jest.fn(async () => ({ status: 'refused' })),
    sparkRenewSend: jest.fn(),
    sparkSends: jest.fn(async () => ({ sends: [] })),
  };
  return api as unknown as FakeWalletApi & WalletApi;
}

/** An `ApiException`-like error with a wallet-api error code. */
export function apiError(code: string, statusCode = 409): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(code), { code, statusCode });
}

/**
 * `operatorRecipients` of a signer request as the SDK builds them from its configuration: the operators the device
 * pins (the same for mainnet and regtest), with their threshold {@link OPERATOR_THRESHOLD}.
 */
export const OPERATOR_RECIPIENTS = SPARK_NETWORKS.mainnet.operators.operators.map((operator) => ({
  id: operator.id,
  identifier: bytesOf(operator.identifier),
  publicKey: Array.from(hexToBytes(operator.identityPublicKey)),
}));
export const OPERATOR_THRESHOLD = SPARK_NETWORKS.mainnet.operators.threshold;

/** A leaf of a `prepareClaim` request (`ExternalClaimLeafInput`): the leaf `id` comes to this wallet. */
export function claimLeaf(id: string): Record<string, unknown> {
  return { nodeId: { id }, senderSignature: [1, 2, 3], leafKeyCiphertext: [4, 5, 6] };
}

/**
 * A leaf of a `prepareTransfer` request (`ExternalTransferLeafInput`): the leaf `id` is given away; it is held under
 * the key derived from `heldUnder`, which SDK 0.28.3 always sets to the id of the leaf.
 */
export function transferLeaf(id: string, heldUnder: string = id): Record<string, unknown> {
  return { nodeId: { id }, newLeafId: { id: `${id}-new` }, signingKey: { derivedFrom: { id: heldUnder } } };
}

/** A FROST job (`ExternalFrostJob` of SDK 0.28.3) that signs with the key of the leaf `id`. */
export function frostJob(id: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    derivation: { type: 'signingLeaf', leafId: { id } },
    sighash: [1],
    verifyingKey: [2],
    operatorCommitments: [],
    adaptorV2: false,
    ...change,
  };
}

/** The transfer id of {@link seenLeafRequest}. */
export const SEEN_LEAF_TRANSFER_ID = '01a26576-a3f9-7f03-8dc2-a1264c16ff01';

/**
 * The `request` of a `prepareClaim` sign request that brings the leaves `ids` to this wallet. A session that has
 * answered it in a job signs FROST jobs for these leaves in that job (README "FROST rule").
 */
export function seenLeafRequest(...ids: string[]): { args: unknown[] } {
  return { args: [claimRequest(SEEN_LEAF_TRANSFER_ID, { leaves: ids.map(claimLeaf) })] };
}

/** A `prepareClaim` request (`ExternalPrepareClaimRequest`) for `transferId` that the device answers. */
export function claimRequest(transferId: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    transferId,
    senderIdentityPublicKey: Array.from(hexToBytes(OTHER_IDENTITY)),
    leaves: [{ nodeId: { id: 'leaf-1' }, senderSignature: [1, 2, 3], leafKeyCiphertext: [4, 5, 6] }],
    operatorRecipients: OPERATOR_RECIPIENTS,
    threshold: OPERATOR_THRESHOLD,
    ...change,
  };
}
