import { bech32 } from '@scure/base';
import {
  BOLT11_MAX_LENGTH,
  BOLT11_MIN_DATA_WORDS,
  bolt11PaymentHash,
  decodeBolt11,
  msatToSats,
} from '../../spark/device/bolt11';
import { WalletError } from '../../util/errors';
import {
  BOLT11_250K,
  BOLT11_DONATION,
  BOLT11_EXAMPLE_PAYMENT_HASH,
  invoiceOf,
  invoiceWithPrefix as withPrefix,
  paymentHashField,
  taggedField,
} from './bolt11-vectors';

function expectInvalid(text: unknown): void {
  let error: unknown;
  try {
    decodeBolt11(text as string);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(WalletError);
  expect((error as WalletError).code).toBe('invalid-bolt11');
}

describe('BOLT11 amount on the device', () => {
  it('reads an invoice without amount', () => {
    expect(decodeBolt11(BOLT11_DONATION)).toEqual({
      invoice: BOLT11_DONATION,
      paymentHash: BOLT11_EXAMPLE_PAYMENT_HASH,
    });
  });

  it('reads the amount of the 2500u example (250000 sats)', () => {
    const info = decodeBolt11(BOLT11_250K);
    expect(info.amountMsat).toBe(BigInt(250_000_000));
    expect(msatToSats(info.amountMsat as bigint)).toBe(250_000);
  });

  it('accepts upper case and a lightning: prefix and returns the normalized invoice', () => {
    expect(decodeBolt11(`  LIGHTNING:${BOLT11_250K.toUpperCase()} `).invoice).toBe(BOLT11_250K);
  });

  it.each([
    ['lnbc1', BigInt(100_000_000_000)],
    ['lnbc20m', BigInt(2_000_000_000)],
    ['lnbc7u', BigInt(700_000)],
    ['lnbc15n', BigInt(1_500)],
    ['lnbc10p', BigInt(1)],
  ])('converts the amount of %s to millisatoshis', (prefix, msat) => {
    expect(decodeBolt11(withPrefix(prefix)).amountMsat).toBe(msat);
  });

  it.each([
    ['regtest', 'lnbcrt10u'],
    ['testnet', 'lntb10u'],
    ['signet', 'lntbs10u'],
    ['a sub-millisatoshi amount', 'lnbc11p'],
    ['a zero amount', 'lnbc0u'],
    ['a leading zero', 'lnbc01u'],
    ['an unknown multiplier', 'lnbc10k'],
    ['a multiplier without amount', 'lnbcu'],
  ])('refuses %s', (_label, prefix) => {
    expectInvalid(withPrefix(prefix));
  });

  it('refuses a broken checksum, text that is not bech32, a non-string and an overlong invoice', () => {
    expectInvalid(`${BOLT11_DONATION.slice(0, -1)}q`);
    expectInvalid('not an invoice');
    expectInvalid(42);
    expectInvalid(`lnbc1${'q'.repeat(BOLT11_MAX_LENGTH)}`);
  });

  it('accepts the longest invoice wallet-api accepts and refuses one character more', () => {
    const atLimit = bech32.encode('lnbc', Array(BOLT11_MAX_LENGTH - 'lnbc1'.length - 6).fill(0), false);
    expect(atLimit).toHaveLength(BOLT11_MAX_LENGTH);
    expect(decodeBolt11(atLimit).invoice).toBe(atLimit);
    expectInvalid(bech32.encode('lnbc', Array(BOLT11_MAX_LENGTH - 'lnbc1'.length - 5).fill(0), false));
  });

  it('refuses a checksum-valid invoice with fewer data words than wallet-api requires', () => {
    const words = (count: number) => Array(count).fill(0);
    const shortest = bech32.encode('lnbc', words(BOLT11_MIN_DATA_WORDS - 6), BOLT11_MAX_LENGTH);
    expect(decodeBolt11(shortest).invoice).toBe(shortest);
    expectInvalid(bech32.encode('lnbc', words(BOLT11_MIN_DATA_WORDS - 7), BOLT11_MAX_LENGTH));
  });

  it('reads the payment hash of the BOLT #11 examples, with and without amount', () => {
    expect(decodeBolt11(BOLT11_DONATION).paymentHash).toBe(BOLT11_EXAMPLE_PAYMENT_HASH);
    expect(decodeBolt11(BOLT11_250K).paymentHash).toBe(BOLT11_EXAMPLE_PAYMENT_HASH);
    expect(decodeBolt11(BOLT11_250K.toUpperCase()).paymentHash).toBe(BOLT11_EXAMPLE_PAYMENT_HASH);
  });

  it.each([
    ['all bits set', 'ff'.repeat(32)],
    ['no bit set', '00'.repeat(32)],
    [
      'bytes that differ',
      Buffer.from(Array.from({ length: 32 }, (_, index) => (index * 37 + 11) % 256)).toString('hex'),
    ],
    ['a high first and a low last byte', `80${'00'.repeat(30)}01`],
  ])('reads a payment hash with %s, wherever its field stands', (_label, hash) => {
    const p = paymentHashField(hash);
    const description = taggedField(13, [1, 2, 3]);
    const empty = taggedField(6, []);
    expect(decodeBolt11(invoiceOf('lnbc10u', p)).paymentHash).toBe(hash);
    expect(decodeBolt11(invoiceOf('lnbc10u', description, p)).paymentHash).toBe(hash);
    expect(decodeBolt11(invoiceOf('lnbc', empty, p, description, empty)).paymentHash).toBe(hash);
    // The four bits after the hash are padding: they are not part of it.
    const padded = [...p.slice(0, -1), p[p.length - 1] | 0b01111];
    expect(decodeBolt11(invoiceOf('lnbc10u', padded)).paymentHash).toBe(hash);
    // A field of more than 31 words has its length in two words.
    const long = taggedField(13, Array(700).fill(7));
    expect(long.slice(0, 3)).toEqual([13, 21, 28]);
    expect(decodeBolt11(invoiceOf('lnbc10u', long, p)).paymentHash).toBe(hash);
  });

  it('reads no payment hash unless the invoice carries exactly one', () => {
    const hash = 'ab'.repeat(32);
    const other = 'cd'.repeat(32);
    const p = paymentHashField(hash);
    const none = (invoice: string) => expect(decodeBolt11(invoice)).toEqual({ invoice, amountMsat: BigInt(1_000_000) });
    // None at all; a payment secret (`s`, type 16) and a description hash (`h`, type 23) are no payment hash.
    none(invoiceOf('lnbc10u'));
    none(invoiceOf('lnbc10u', taggedField(16, p.slice(3)), taggedField(23, p.slice(3))));
    // Two, the same or not, in either order.
    none(invoiceOf('lnbc10u', p, p));
    none(invoiceOf('lnbc10u', p, paymentHashField(other)));
    none(invoiceOf('lnbc10u', paymentHashField(other), taggedField(13, [1]), p));
    // A `p` of another length is skipped, as the specification asks: alone it is none, next to a real one it is not
    // a second.
    const short = taggedField(1, p.slice(3, 54));
    const long = taggedField(1, [...p.slice(3), 0]);
    none(invoiceOf('lnbc10u', short));
    none(invoiceOf('lnbc10u', long));
    expect(decodeBolt11(invoiceOf('lnbc10u', short, p, long)).paymentHash).toBe(hash);
  });

  it('reads no payment hash from fields that do not fill the space before the signature', () => {
    const p = paymentHashField('ab'.repeat(32));
    const none = (invoice: string) => expect(decodeBolt11(invoice).paymentHash).toBeUndefined();
    // One or two words too many after the last field: no room for the type and length of another.
    none(invoiceOf('lnbc10u', p, [0]));
    none(invoiceOf('lnbc10u', p, [0, 0]));
    // A field that says it is longer than what is left before the signature.
    none(invoiceOf('lnbc10u', p, [13, 0, 5, 1, 2, 3, 4]));
    none(invoiceOf('lnbc10u', [13, 0, 1], p));
    // Exactly filled: the same fields with the right lengths.
    expect(decodeBolt11(invoiceOf('lnbc10u', p, [13, 0, 4, 1, 2, 3, 4])).paymentHash).toBe('ab'.repeat(32));
    expect(decodeBolt11(invoiceOf('lnbc10u', p, [0, 0, 0])).paymentHash).toBe('ab'.repeat(32));
  });

  it('reads the words of an invoice directly, and nothing from words that are no invoice', () => {
    const hash = '5a'.repeat(32);
    const words = [...Array(7).fill(0), ...paymentHashField(hash), ...Array(104).fill(0)];
    expect(bolt11PaymentHash(words)).toBe(hash);
    expect(bolt11PaymentHash([])).toBeUndefined();
    expect(bolt11PaymentHash(Array(111).fill(0))).toBeUndefined();
    // Without the signature the last 104 words would be taken for it.
    expect(bolt11PaymentHash(words.slice(0, -104))).toBeUndefined();
  });

  it('rounds a fraction of a sat up and refuses amounts beyond safe integers', () => {
    expect(msatToSats(BigInt(1))).toBe(1);
    expect(msatToSats(BigInt(1000))).toBe(1);
    expect(msatToSats(BigInt(1001))).toBe(2);
    expect(() => msatToSats(BigInt(Number.MAX_SAFE_INTEGER) * BigInt(1000) + BigInt(1000))).toThrow(WalletError);
  });
});
