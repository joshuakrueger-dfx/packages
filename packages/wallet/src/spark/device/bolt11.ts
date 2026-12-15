import { bech32 } from '@scure/base';
import type { SparkNetwork } from '../../config/environment';
import { knownSparkNetwork, SPARK_NETWORKS } from '../../config/spark-network';
import { WalletError } from '../../util/errors';

/**
 * Reads the amount and the payment hash of a BOLT11 invoice on the device, so that a send never takes the amount from
 * the server (wallet-api docs/spark-spike.md, 6.1) and a receive shows only the invoice of its own payment hash. Only
 * what the device needs is decoded: the bech32 checksum, the human-readable part `ln` + currency + amount, and the
 * tagged field `p` (BOLT #11). The signature of the invoice is not checked. Only the currency of the given Spark network is accepted: Bitcoin mainnet
 * (`lnbc`) by default, regtest (`lnbcrt`) for a regtest session; an invoice of the other network, testnet (`lntb`) and
 * signet (`lntbs`) are refused.
 */

/**
 * Longest invoice accepted: the longest send destination wallet-api accepts (`POST /wallet/spark/send`, 2048
 * characters). BOLT #11 has no limit of its own; invoices seen in practice are far shorter.
 */
export const BOLT11_MAX_LENGTH = 2048;

/**
 * Fewest data words of an invoice: timestamp (7), signature with recovery id (104) and checksum (6), as wallet-api
 * requires. The bech32 decoder returns the words without the checksum.
 */
export const BOLT11_MIN_DATA_WORDS = 7 + 104 + 6;
const BECH32_CHECKSUM_WORDS = 6;

/** The human-readable part per network: its currency prefix (`SPARK_NETWORKS`), then an optional amount. */
function hrpPattern(network: SparkNetwork): RegExp {
  return new RegExp(`^${SPARK_NETWORKS[network].bolt11Hrp}(?:(0|[1-9][0-9]*)([munp]?))?$`);
}

const HRP: Readonly<Record<SparkNetwork, RegExp>> = Object.freeze({
  mainnet: hrpPattern('mainnet'),
  regtest: hrpPattern('regtest'),
});

/** Millisatoshis per unit of the multiplier; `p` is a tenth of a millisatoshi and handled apart. */
const MSAT_PER_UNIT: Readonly<Record<string, bigint>> = {
  '': BigInt(100_000_000_000),
  m: BigInt(100_000_000),
  u: BigInt(100_000),
  n: BigInt(100),
};

export interface Bolt11Info {
  /** The invoice in lower case, without a `lightning:` prefix. */
  invoice: string;
  /** Amount in millisatoshis; `undefined` for an invoice without amount. */
  amountMsat?: bigint;
  /**
   * The payment hash (tagged field `p`), 32 bytes as lower-case hex; `undefined` when the invoice does not carry
   * exactly one ({@link bolt11PaymentHash}).
   */
  paymentHash?: string;
}

/** Data words of the timestamp (35 bits) and of the signature with its recovery id (520 bits). */
const TIMESTAMP_WORDS = 7;
const SIGNATURE_WORDS = 104;
/** Words of the type (one) and of the length (two) in front of every tagged field. */
const TAG_HEADER_WORDS = 3;
/** The tagged field `p`, the payment hash: type 1 and 52 words, 256 bits and four bits of padding. */
const PAYMENT_HASH_TAG = 1;
const PAYMENT_HASH_WORDS = 52;
const PAYMENT_HASH_BYTES = 32;

/**
 * Reads the payment hash from the data words of an invoice (without the checksum): the words between the timestamp
 * and the signature are tagged fields, each a type, a length in words and that many words (BOLT #11). The payment
 * hash is the field `p` of 52 words; as the specification asks of a reader, a `p` of another length is skipped.
 *
 * Returns the hash only when it is beyond doubt: the fields fill the space between timestamp and signature exactly,
 * and exactly one of them is a payment hash. An invoice with two is no valid invoice, and readers differ in which
 * one they take, so the device takes neither.
 */
export function bolt11PaymentHash(words: readonly number[]): string | undefined {
  const end = words.length - SIGNATURE_WORDS;
  let hash: string | undefined;
  let found = 0;
  let at = TIMESTAMP_WORDS;
  while (at < end) {
    // The type and the length of a field that starts in the last words before the signature are read from the
    // signature; the field then ends behind `end`, and no hash is returned.
    const tag = words[at];
    const length = words[at + 1] * 32 + words[at + 2];
    const start = at + TAG_HEADER_WORDS;
    at = start + length;
    if (at > end) return undefined;
    if (tag !== PAYMENT_HASH_TAG || length !== PAYMENT_HASH_WORDS) continue;
    found++;
    // 52 words of five bits: the first 256 bits are the hash, the last four are padding.
    let bits = '';
    for (const word of words.slice(start, at)) bits += word.toString(2).padStart(5, '0');
    hash = '';
    for (let byte = 0; byte < PAYMENT_HASH_BYTES; byte++) {
      hash += parseInt(bits.slice(byte * 8, byte * 8 + 8), 2)
        .toString(16)
        .padStart(2, '0');
    }
  }
  return found === 1 ? hash : undefined;
}

function invalid(message: string): WalletError {
  return new WalletError('invalid-bolt11', message);
}

/**
 * Normalizes and checks a BOLT11 invoice of `network` (default mainnet) and reads its amount. Throws
 * `invalid-bolt11`, also for an invoice of another network; an unknown network throws `invalid-network`.
 */
export function decodeBolt11(text: string, network?: SparkNetwork): Bolt11Info {
  const known = knownSparkNetwork(network);
  if (typeof text !== 'string') throw invalid('Not a BOLT11 invoice');
  const invoice = text
    .trim()
    .toLowerCase()
    .replace(/^lightning:/, '');
  if (invoice.length > BOLT11_MAX_LENGTH) throw invalid('Invoice too long');
  let prefix: string;
  let words: number[];
  try {
    ({ prefix, words } = bech32.decode(invoice as `${string}1${string}`, BOLT11_MAX_LENGTH));
  } catch {
    throw invalid('Not a valid bech32 invoice');
  }
  if (words.length + BECH32_CHECKSUM_WORDS < BOLT11_MIN_DATA_WORDS) throw invalid('Invoice too short');
  const match = HRP[known].exec(prefix);
  if (!match) throw invalid(`Not a Bitcoin ${known} invoice`);
  const [, digits, multiplier] = match;
  const hash = bolt11PaymentHash(words);
  const paymentHash = hash === undefined ? {} : { paymentHash: hash };
  if (digits === undefined) return { invoice, ...paymentHash };
  const amount = BigInt(digits);
  let amountMsat: bigint;
  if (multiplier === 'p') {
    if (amount % BigInt(10) !== BigInt(0)) throw invalid('Amount is not a whole millisatoshi');
    amountMsat = amount / BigInt(10);
  } else {
    amountMsat = amount * MSAT_PER_UNIT[multiplier];
  }
  if (amountMsat === BigInt(0)) throw invalid('Amount is zero');
  return { invoice, amountMsat, ...paymentHash };
}

/** Whole sats a payment of `amountMsat` costs: a fraction of a sat is rounded up. */
export function msatToSats(amountMsat: bigint): number {
  const sats = (amountMsat + BigInt(999)) / BigInt(1000);
  if (sats > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid('Amount too large');
  return Number(sats);
}
