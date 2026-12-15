import {
  decodeWalletSparkSignContext,
  WALLET_SPARK_SIGN_MAX_ID_LENGTH,
  WALLET_SPARK_SIGN_MAX_LEAVES,
  WALLET_SPARK_SIGN_MAX_TX_HEX,
  WALLET_SPARK_SIGN_PURPOSES,
  type WalletSparkSend,
  type WalletSparkSignContext,
  type WalletSparkSignLeaf,
  type WalletSparkSignPurpose,
} from '../index';

/**
 * The context wallet-api hands a device with a request to sign for Spark leaves. The device signs nothing for a
 * context it cannot read, so the decoder is strict: it reads exactly one shape and corrects nothing.
 */

const KEY = `02${'ab'.repeat(32)}`;
const TX = '0300000001' + 'cd'.repeat(60);

function leaf(change: Record<string, unknown> = {}): Record<string, unknown> {
  return { leafId: 'leaf-1', nodeTx: TX, refundSequence: 2000, verifyingKey: KEY, ...change };
}

function context(change: Record<string, unknown> = {}): Record<string, unknown> {
  return { purpose: 'send', leaves: [leaf()], ...change };
}

/** `value` without the field `key`. */
function without(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

describe('decodeWalletSparkSignContext', () => {
  it('reads a context with every field in its form, for each purpose', () => {
    const purposes: WalletSparkSignPurpose[] = ['send', 'swap', 'claim'];
    expect([...WALLET_SPARK_SIGN_PURPOSES]).toEqual(purposes);
    for (const purpose of purposes) {
      const expected: WalletSparkSignContext = {
        purpose,
        leaves: [{ leafId: 'leaf-1', nodeTx: TX, refundSequence: 2000, verifyingKey: KEY }],
      };
      expect(decodeWalletSparkSignContext(context({ purpose }))).toEqual(expected);
    }
  });

  it('reads a leaf with and without a direct transaction, and several leaves in their order', () => {
    const withDirect: WalletSparkSignLeaf = {
      leafId: 'leaf-2',
      nodeTx: TX,
      directTx: `${TX}ef`,
      refundSequence: 0,
      verifyingKey: `03${'01'.repeat(32)}`,
    };
    const decoded = decodeWalletSparkSignContext(context({ leaves: [leaf(), withDirect] }));
    expect(decoded?.leaves).toEqual([
      { leafId: 'leaf-1', nodeTx: TX, refundSequence: 2000, verifyingKey: KEY },
      withDirect,
    ]);
    expect(Object.keys(decoded?.leaves[0] as object)).toEqual(['leafId', 'nodeTx', 'refundSequence', 'verifyingKey']);
    expect(Object.keys(decoded?.leaves[1] as object)).toEqual([
      'leafId',
      'nodeTx',
      'directTx',
      'refundSequence',
      'verifyingKey',
    ]);
  });

  it('answers a copy: a later change of what it read changes nothing', () => {
    const input = context();
    const decoded = decodeWalletSparkSignContext(input) as WalletSparkSignContext;
    (input.leaves as Record<string, unknown>[])[0].nodeTx = 'ff';
    (input.leaves as unknown[]).push(leaf({ leafId: 'late' }));
    input.purpose = 'swap';
    expect(decoded).toEqual({
      purpose: 'send',
      leaves: [{ leafId: 'leaf-1', nodeTx: TX, refundSequence: 2000, verifyingKey: KEY }],
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', JSON.stringify(context())],
    ['a list', [context()]],
    ['an unknown purpose', context({ purpose: 'renew' })],
    ['a purpose in another case', context({ purpose: 'Send' })],
    ['a purpose from the prototype of an object', context({ purpose: 'constructor' })],
    ['no purpose', without(context(), 'purpose')],
    ['no leaves', without(context(), 'leaves')],
    ['an empty list of leaves', context({ leaves: [] })],
    ['leaves that are no list', context({ leaves: { 0: leaf() } })],
    ['an unknown field', context({ note: 'x' })],
    ['a leaf that is no object', context({ leaves: ['leaf-1'] })],
    ['a leaf that is a list', context({ leaves: [[leaf()]] })],
    ['a leaf that is null', context({ leaves: [null] })],
    ['the same leaf twice', context({ leaves: [leaf(), leaf()] })],
    ['the same leaf id twice with other data', context({ leaves: [leaf(), leaf({ refundSequence: 1900 })] })],
  ])('reads nothing from %s', (_label, value) => {
    expect(decodeWalletSparkSignContext(value)).toBeUndefined();
  });

  it.each([
    ['without an id', without(leaf(), 'leafId')],
    ['with an empty id', leaf({ leafId: '' })],
    ['with a number as id', leaf({ leafId: 7 })],
    ['without a node transaction', without(leaf(), 'nodeTx')],
    ['with an empty node transaction', leaf({ nodeTx: '' })],
    ['with a node transaction in upper case', leaf({ nodeTx: TX.toUpperCase() })],
    ['with a node transaction of half a byte', leaf({ nodeTx: `${TX}a` })],
    ['with a node transaction that is no hex', leaf({ nodeTx: `${TX}zz` })],
    ['with a node transaction with a prefix', leaf({ nodeTx: `0x${TX}` })],
    ['with a node transaction as bytes', leaf({ nodeTx: [3, 0, 0, 0] })],
    ['with a direct transaction that is no hex', leaf({ directTx: 'xy' })],
    ['with a direct transaction of null', leaf({ directTx: null })],
    ['with a direct transaction that is named and undefined', leaf({ directTx: undefined })],
    ['with an empty direct transaction', leaf({ directTx: '' })],
    ['without a sequence', without(leaf(), 'refundSequence')],
    ['with a sequence as text', leaf({ refundSequence: '2000' })],
    ['with a negative sequence', leaf({ refundSequence: -1 })],
    ['with a sequence of more than 32 bits', leaf({ refundSequence: 0x100000000 })],
    ['with a sequence that is no whole number', leaf({ refundSequence: 2000.5 })],
    ['with a sequence that is no number at all', leaf({ refundSequence: NaN })],
    ['without a verifying key', without(leaf(), 'verifyingKey')],
    ['with an x-only verifying key', leaf({ verifyingKey: 'ab'.repeat(32) })],
    ['with an uncompressed verifying key', leaf({ verifyingKey: `04${'ab'.repeat(64)}` })],
    ['with a verifying key in upper case', leaf({ verifyingKey: KEY.toUpperCase() })],
    ['with a verifying key of one byte more', leaf({ verifyingKey: `${KEY}00` })],
    ['with a verifying key as bytes', leaf({ verifyingKey: [2, 171] })],
    ['with an unknown field', leaf({ value: 1000 })],
    ['with the refund transaction of an older form', leaf({ refundTx: TX })],
  ])('reads nothing from a context with a leaf %s, also next to a good leaf', (_label, bad) => {
    expect(decodeWalletSparkSignContext(context({ leaves: [bad] }))).toBeUndefined();
    expect(decodeWalletSparkSignContext(context({ leaves: [leaf({ leafId: 'good' }), bad] }))).toBeUndefined();
    expect(decodeWalletSparkSignContext(context({ leaves: [bad, leaf({ leafId: 'good' })] }))).toBeUndefined();
  });

  it('reads only an object of its own fields: no list that carries them, and no fields of a prototype', () => {
    expect(decodeWalletSparkSignContext(Object.assign([], context()))).toBeUndefined();
    expect(decodeWalletSparkSignContext(Object.create(context()))).toBeUndefined();
    expect(decodeWalletSparkSignContext(context({ leaves: [Object.assign([], leaf())] }))).toBeUndefined();
    expect(decodeWalletSparkSignContext(context({ leaves: [Object.create(leaf())] }))).toBeUndefined();
    // A leaf that owns all fields but one, which its prototype has.
    const partly = Object.assign(Object.create({ verifyingKey: KEY }), without(leaf(), 'verifyingKey'));
    expect(decodeWalletSparkSignContext(context({ leaves: [partly] }))).toBeUndefined();
  });

  it('reads a verifying key only as a compressed key: 33 bytes that begin with 02 or 03', () => {
    const one = (verifyingKey: string) => decodeWalletSparkSignContext(context({ leaves: [leaf({ verifyingKey })] }));
    expect(one(`02${'ab'.repeat(32)}`)).toBeDefined();
    expect(one(`03${'ab'.repeat(32)}`)).toBeDefined();
    for (const first of ['00', '01', '04', '05', '0a', '12', 'ff']) {
      expect(one(`${first}${'ab'.repeat(32)}`)).toBeUndefined();
    }
  });

  it('reads the largest sequence, the longest id and the longest transaction, and nothing beyond them', () => {
    expect(WALLET_SPARK_SIGN_MAX_ID_LENGTH).toBe(128);
    expect(WALLET_SPARK_SIGN_MAX_TX_HEX).toBe(8192);
    const one = (change: Record<string, unknown>) => decodeWalletSparkSignContext(context({ leaves: [leaf(change)] }));
    expect(one({ refundSequence: 0xffffffff })?.leaves[0].refundSequence).toBe(0xffffffff);
    expect(one({ leafId: 'x'.repeat(128) })).toBeDefined();
    expect(one({ leafId: 'x'.repeat(129) })).toBeUndefined();
    expect(one({ nodeTx: 'ab'.repeat(4096) })).toBeDefined();
    expect(one({ nodeTx: 'ab'.repeat(4097) })).toBeUndefined();
    expect(one({ directTx: 'ab'.repeat(4096) })).toBeDefined();
    expect(one({ directTx: 'ab'.repeat(4097) })).toBeUndefined();
    expect(one({ nodeTx: 'ab' })).toBeDefined();
  });

  it(`reads at most ${WALLET_SPARK_SIGN_MAX_LEAVES} leaves`, () => {
    expect(WALLET_SPARK_SIGN_MAX_LEAVES).toBe(48);
    const leaves = (count: number) => Array.from({ length: count }, (_, index) => leaf({ leafId: `leaf-${index}` }));
    expect(decodeWalletSparkSignContext(context({ leaves: leaves(48) }))?.leaves).toHaveLength(48);
    expect(decodeWalletSparkSignContext(context({ leaves: leaves(49) }))).toBeUndefined();
  });

  it('is what a send carries next to its package', () => {
    const send: Pick<WalletSparkSend, 'package' | 'signContext'> = { package: {}, signContext: context() };
    expect(decodeWalletSparkSignContext(send.signContext)?.purpose).toBe('send');
    const before: Pick<WalletSparkSend, 'package' | 'signContext'> = { package: {} };
    expect(decodeWalletSparkSignContext(before.signContext)).toBeUndefined();
  });
});
