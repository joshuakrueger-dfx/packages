// What wallet-api's sync service hands a device together with a request to sign for Spark leaves, so that the device
// can rebuild the transactions it signs instead of signing a hash it is given. The device trusts none of it: it
// builds each refund transaction from these bytes and from data it checked itself, and signs only the hashes it
// computed. Data that is false gives a hash no output accepts.
//
// Where the context travels:
// - `request.context` of a sign request (`WalletSparkSignRequest.request` is `{ args, context }`) for the methods
//   `prepareTransfer` (purpose `swap`) and `prepareClaim` (purpose `claim`);
// - `signContext` of a send (`WalletSparkSend.signContext`) with the package the device signs itself (purpose `send`).
// A `signFrost` request carries none: the device signs a FROST job only when its hash is one it computed from the
// context of the `prepareTransfer`, `prepareClaim` or package of the same job.

/**
 * What the leaves are for:
 * - `send`: the leaves of the package of a send (`package.prepareTransfer.leaves`), which the user confirms;
 * - `swap`: the leaves a leaf swap with the service provider gives away (`prepareTransfer` as a sign request);
 * - `claim`: the leaves a claim brings to the wallet (`prepareClaim`).
 */
export type WalletSparkSignPurpose = 'send' | 'swap' | 'claim';

export const WALLET_SPARK_SIGN_PURPOSES: readonly WalletSparkSignPurpose[] = ['send', 'swap', 'claim'];

/** One leaf of a sign context. Source: the `TreeNode` of the leaf as the SDK holds it. */
export interface WalletSparkSignLeaf {
  /**
   * The id of the leaf, `TreeNode.id`: the id its signing key is derived from. It is `signingKey.derivedFrom.id` of
   * the leaf in a `prepareTransfer` request, `nodeId.id` in a `prepareClaim` request, and `derivation.leafId.id` of
   * its FROST jobs.
   */
  leafId: string;
  /** The node transaction of the leaf, `TreeNode.node_tx`: the raw transaction as lower-case hex. */
  nodeTx: string;
  /** The direct transaction of the leaf, `TreeNode.direct_tx`, as lower-case hex; absent for a leaf without one. */
  directTx?: string;
  /**
   * The sequence of input 0 of the leaf's refund transaction as it is before this request
   * (`TreeNode.refund_tx.input[0].sequence`), an unsigned 32-bit number: the timelock the new refunds count from.
   */
  refundSequence: number;
  /** The verifying key of the leaf, `TreeNode.verifying_public_key`: 33 bytes, compressed, as lower-case hex. */
  verifyingKey: string;
}

/** The context of one request: what its leaves are for, and one entry per leaf, each leaf once. */
export interface WalletSparkSignContext {
  purpose: WalletSparkSignPurpose;
  leaves: WalletSparkSignLeaf[];
}

/** Most leaves of one context: wallet-api asks a device to sign for at most 48 leaves at once. */
export const WALLET_SPARK_SIGN_MAX_LEAVES = 48;
/** Longest transaction of a context, in hex characters (4 KiB of bytes; a Spark transaction has some 200 bytes). */
export const WALLET_SPARK_SIGN_MAX_TX_HEX = 8192;
/** Longest leaf id, in characters (a UUID has 36). */
export const WALLET_SPARK_SIGN_MAX_ID_LENGTH = 128;

const HEX = /^(?:[0-9a-f]{2})+$/;
const PUBLIC_KEY = /^0[23][0-9a-f]{64}$/;
const CONTEXT_KEYS = ['leaves', 'purpose'];
const LEAF_KEYS = ['leafId', 'nodeTx', 'refundSequence', 'verifyingKey'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `value` has exactly the keys `required`, and besides them at most the keys `optional`. */
function hasKeys(value: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.prototype.hasOwnProperty.call(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function isTxHex(value: unknown): value is string {
  return typeof value === 'string' && value.length <= WALLET_SPARK_SIGN_MAX_TX_HEX && HEX.test(value);
}

function decodeLeaf(value: unknown): WalletSparkSignLeaf | undefined {
  if (!isRecord(value) || !hasKeys(value, LEAF_KEYS, ['directTx'])) return undefined;
  const { leafId, nodeTx, directTx, refundSequence, verifyingKey } = value;
  if (typeof leafId !== 'string' || leafId.length === 0 || leafId.length > WALLET_SPARK_SIGN_MAX_ID_LENGTH) {
    return undefined;
  }
  if (!isTxHex(nodeTx)) return undefined;
  if (Object.prototype.hasOwnProperty.call(value, 'directTx') && !isTxHex(directTx)) return undefined;
  if (typeof refundSequence !== 'number' || !Number.isInteger(refundSequence)) return undefined;
  if (refundSequence < 0 || refundSequence > 0xffffffff) return undefined;
  if (typeof verifyingKey !== 'string' || !PUBLIC_KEY.test(verifyingKey)) return undefined;
  return { leafId, nodeTx, ...(isTxHex(directTx) ? { directTx } : {}), refundSequence, verifyingKey };
}

/**
 * Reads a sign context strictly, or answers `undefined`: an object with exactly `purpose` and `leaves`; a known
 * purpose; 1 to {@link WALLET_SPARK_SIGN_MAX_LEAVES} leaves, each an object with exactly the fields of
 * {@link WalletSparkSignLeaf} in their forms, and no leaf id twice. Nothing is corrected and nothing is ignored: an
 * unknown field, upper-case hex or a number as text make the whole context unreadable, and a device that cannot read
 * the context of a request does not sign for it. The answer is a copy that shares nothing with `value`.
 */
export function decodeWalletSparkSignContext(value: unknown): WalletSparkSignContext | undefined {
  if (!isRecord(value) || !hasKeys(value, CONTEXT_KEYS)) return undefined;
  const { purpose, leaves } = value;
  if (!(WALLET_SPARK_SIGN_PURPOSES as readonly unknown[]).includes(purpose)) return undefined;
  if (!Array.isArray(leaves) || leaves.length === 0 || leaves.length > WALLET_SPARK_SIGN_MAX_LEAVES) return undefined;
  const decoded: WalletSparkSignLeaf[] = [];
  for (const item of leaves as unknown[]) {
    const leaf = decodeLeaf(item);
    if (!leaf || decoded.some((other) => other.leafId === leaf.leafId)) return undefined;
    decoded.push(leaf);
  }
  return { purpose: purpose as WalletSparkSignPurpose, leaves: decoded };
}
