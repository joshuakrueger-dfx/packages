import type { WalletLnurlOffer } from '@dfx.swiss/core';
import {
  checkSparkLnurlDirect,
  checkSparkLnurlOffer,
  checkSparkLnurlSend,
  checkSparkLnurlStillValid,
  SPARK_LNURL_DIRECT_HOSTS,
  SPARK_LNURL_LOCAL_HOSTS,
  SparkLnurlMismatchError,
  SparkLnurlUnreachableError,
  sparkLnurlDirectHost,
  sparkLnurlDirectRequest,
  sparkLnurlDirectRequired,
  sparkLnurlPayRequestUrl,
  sparkLnurlServerHost,
} from '../../index';
import type { SparkLnurlCheck, SparkLnurlMismatch } from '../../index';
import { paymentHashField, taggedField } from './bolt11-vectors';
import {
  CALLBACK,
  descriptionHashField,
  encodeLnurl,
  expiryField,
  expiryUntil,
  INVOICE_EXPIRES_AT,
  LINK,
  LNURL_NOW,
  LNURL_PAYMENT_HASH,
  LOOKUP_ID,
  lnurlInvoice,
  lnurlLookup,
  lnurlOffer,
  METADATA,
  QUOTE_EXPIRES_AT,
  QUOTE_ID,
  SATS,
  sha256Hex,
} from './lnurl-vectors';

function mismatchOf(run: () => unknown): SparkLnurlMismatch | string {
  try {
    run();
  } catch (error) {
    if (error instanceof SparkLnurlMismatchError) return error.mismatch;
    return `other: ${(error as Error).message}`;
  }
  return 'passed';
}

async function asyncMismatchOf(run: () => Promise<unknown>): Promise<SparkLnurlMismatch | string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof SparkLnurlMismatchError) return error.mismatch;
    return `other: ${(error as Error).message}`;
  }
  return 'passed';
}

const check = (offer: WalletLnurlOffer | null = lnurlOffer(), now = LNURL_NOW, network?: 'mainnet' | 'regtest') =>
  checkSparkLnurlOffer(lnurlLookup(offer), { now, ...(network ? { network } : {}) });

/** The offer with another invoice, everything else as checked. */
const withInvoice = (bolt11: string, invoice: Partial<NonNullable<WalletLnurlOffer['invoice']>> = {}) =>
  lnurlOffer({}, bolt11).invoice && {
    ...lnurlOffer({}, bolt11),
    invoice: { ...(lnurlOffer({}, bolt11).invoice as NonNullable<WalletLnurlOffer['invoice']>), ...invoice },
  };

describe('the check of a scanned link before the user is asked', () => {
  it('decodes the invoice itself and shows what the metadata the invoice commits to says', () => {
    const checked = check();
    expect(checked).toEqual({
      invoice: lnurlInvoice(),
      destination: { kind: 'bolt11', invoice: lnurlInvoice(), amountSats: SATS },
      // The quote runs out before the invoice.
      expiresAt: QUOTE_EXPIRES_AT,
      offer: lnurlOffer(),
      shown: {
        lookupId: LOOKUP_ID,
        kind: 'openCryptoPay',
        description: 'Coffeeshop - CHF 4.5',
        merchant: { displayName: 'Coffeeshop', recipientName: 'Coffeeshop GmbH' },
        fiat: { asset: 'CHF', amount: 4.5 },
        host: 'api.dfx.swiss',
        amountSats: SATS,
        paymentHash: LNURL_PAYMENT_HASH,
        expiresAt: new Date(QUOTE_EXPIRES_AT).toISOString(),
      },
    });
    // The description is read from the metadata, not from the offer's own `description`.
    expect(check(lnurlOffer({ description: 'Something else' })).shown.description).toBe('Coffeeshop - CHF 4.5');
    // Upper case with `lightning:` is the same invoice.
    expect(check(withInvoice(`lightning:${lnurlInvoice().toUpperCase()}`)).invoice).toBe(lnurlInvoice());
  });

  it('takes the invoice expiry when the offer has none or a later one', () => {
    expect(check(lnurlOffer({ expiresAt: undefined })).expiresAt).toBe(INVOICE_EXPIRES_AT);
    expect(check(lnurlOffer({ expiresAt: new Date(INVOICE_EXPIRES_AT + 1).toISOString() })).expiresAt).toBe(
      INVOICE_EXPIRES_AT,
    );
  });

  it('shows merchant and fiat only as the offer gives them', () => {
    expect(check(lnurlOffer({ merchant: undefined, fiat: undefined })).shown).toMatchObject({
      merchant: null,
      fiat: null,
    });
    expect(check(lnurlOffer({ merchant: { displayName: ' ' }, fiat: { asset: '', amount: 1 } })).shown).toMatchObject({
      merchant: null,
      fiat: null,
    });
    expect(check(lnurlOffer({ merchant: { recipientName: 'Shop AG' } })).shown.merchant).toEqual({
      recipientName: 'Shop AG',
    });
    expect(check(lnurlOffer({ merchant: { displayName: 'Shop' } })).shown.merchant).toEqual({ displayName: 'Shop' });
    const notFinite = lnurlOffer({ fiat: { asset: 'CHF', amount: Infinity } });
    expect(check(notFinite).shown.fiat).toBeNull();
    const notNumber = lnurlOffer({ fiat: { asset: 'CHF', amount: '4.5' as unknown as number } });
    expect(check(notNumber).shown.fiat).toBeNull();
  });

  it.each([
    ['a pending lookup', () => checkSparkLnurlOffer(lnurlLookup(null, { status: 'pending' }), { now: LNURL_NOW })],
    [
      'a lookup that waits for an amount',
      () => checkSparkLnurlOffer(lnurlLookup(lnurlOffer(), { status: 'amountRequired' }), { now: LNURL_NOW }),
    ],
    [
      'a failed lookup with an offer',
      () => checkSparkLnurlOffer(lnurlLookup(lnurlOffer(), { status: 'failed' }), { now: LNURL_NOW }),
    ],
    ['no offer', () => check(null)],
    ['an offer without an invoice', () => check(lnurlOffer({ invoice: undefined }))],
    ['an invoice that is no object', () => check(lnurlOffer({ invoice: 'lnbc' as never }))],
    ['an invoice without a BOLT11', () => check(withInvoice(lnurlInvoice(), { bolt11: 7 as never }))],
    ['no metadata', () => check(lnurlOffer({ metadata: undefined as never }))],
    ['metadata that is no JSON', () => check(lnurlOffer({ metadata: 'not json' }))],
    ['metadata that is no list', () => check(lnurlOffer({ metadata: '{"text/plain":"x"}' }))],
    ['metadata without text/plain', () => check(lnurlOffer({ metadata: '[["text/html","x"]]' }))],
    [
      'metadata with two text/plain entries',
      () => check(lnurlOffer({ metadata: '[["text/plain","a"],["text/plain","b"]]' })),
    ],
    ['a text/plain entry that is no text', () => check(lnurlOffer({ metadata: '[["text/plain",1]]' }))],
    ['an offer expiry that is no text', () => check(lnurlOffer({ expiresAt: 7 as never }))],
    ['an offer expiry that is no date', () => check(lnurlOffer({ expiresAt: 'soon' }))],
  ])('refuses %s as lnurl-offer', (_name, run) => {
    expect(mismatchOf(run)).toBe('lnurl-offer');
  });

  it('refuses an invoice it cannot read, and one of another network, apart', () => {
    expect(mismatchOf(() => check(withInvoice('lnbc1notaninvoice')))).toBe('lnurl-invoice');
    expect(mismatchOf(() => check(withInvoice(lnurlInvoice({ prefix: `lntb${SATS * 10}n` }))))).toBe('lnurl-invoice');
    expect(mismatchOf(() => check(withInvoice(lnurlInvoice({ prefix: `lnbcrt${SATS * 10}n` }))))).toBe('lnurl-network');
    // The same invoice on a regtest session is the session's network; a mainnet one is not.
    const regtest = withInvoice(lnurlInvoice({ prefix: `lnbcrt${SATS * 10}n` }));
    expect(check(regtest, LNURL_NOW, 'regtest').destination.amountSats).toBe(SATS);
    expect(mismatchOf(() => check(lnurlOffer(), LNURL_NOW, 'regtest'))).toBe('lnurl-network');
  });

  it('refuses an invoice whose amount is missing, no whole sats, or not the offer amount', () => {
    for (const offer of [
      withInvoice(lnurlInvoice({ prefix: 'lnbc' })),
      // 5 742 001 msat: whole millisatoshi, no whole sats.
      // The offer names the same msat and the sats they round up to: only the rule of whole sats refuses it.
      withInvoice(lnurlInvoice({ prefix: 'lnbc57420010p' }), { amountMsat: 5_742_001, amountSats: 5743 }),
      withInvoice(lnurlInvoice({ sats: SATS + 1 })),
      withInvoice(lnurlInvoice(), { amountMsat: SATS * 1000 + 1000 }),
      withInvoice(lnurlInvoice(), { amountSats: SATS + 1 }),
      withInvoice(lnurlInvoice(), { amountMsat: 'x' as never }),
    ]) {
      expect(mismatchOf(() => check(offer))).toBe('lnurl-amount');
    }
  });

  it('refuses an invoice whose description hash is not the SHA-256 of the metadata', () => {
    expect(mismatchOf(() => check(withInvoice(lnurlInvoice({ metadata: '[["text/plain","Evil - CHF 4.5"]]' }))))).toBe(
      'lnurl-description',
    );
    expect(mismatchOf(() => check(lnurlOffer({ metadata: '[["text/plain","Evil - CHF 4.5"]]' })))).toBe(
      'lnurl-description',
    );
    // An invoice without `h`, or with two.
    const noHash = lnurlInvoice({
      fields: [paymentHashField(LNURL_PAYMENT_HASH), expiryField(expiryUntil(INVOICE_EXPIRES_AT))],
    });
    expect(mismatchOf(() => check(withInvoice(noHash)))).toBe('lnurl-description');
    const twoHashes = lnurlInvoice({
      fields: [
        paymentHashField(LNURL_PAYMENT_HASH),
        descriptionHashField(sha256Hex(METADATA)),
        descriptionHashField(sha256Hex(METADATA)),
        expiryField(expiryUntil(INVOICE_EXPIRES_AT)),
      ],
    });
    expect(mismatchOf(() => check(withInvoice(twoHashes)))).toBe('lnurl-description');
  });

  it('refuses an invoice without one payment hash, or with another one than the offer names', () => {
    expect(mismatchOf(() => check(withInvoice(lnurlInvoice({ paymentHash: null }))))).toBe('lnurl-payment-hash');
    expect(mismatchOf(() => check(withInvoice(lnurlInvoice({ paymentHash: 'cd'.repeat(32) }))))).toBe(
      'lnurl-payment-hash',
    );
  });

  it('refuses an invoice whose expiry it cannot read, and one or a quote that has run out', () => {
    const twoExpiries = lnurlInvoice({
      fields: [
        paymentHashField(LNURL_PAYMENT_HASH),
        descriptionHashField(sha256Hex(METADATA)),
        expiryField(expiryUntil(INVOICE_EXPIRES_AT)),
        expiryField(expiryUntil(INVOICE_EXPIRES_AT)),
      ],
    });
    expect(mismatchOf(() => check(withInvoice(twoExpiries)))).toBe('lnurl-invoice');
    // The quote ends exactly now, or the invoice does.
    expect(mismatchOf(() => check(lnurlOffer(), QUOTE_EXPIRES_AT))).toBe('lnurl-expired');
    expect(check(lnurlOffer(), QUOTE_EXPIRES_AT - 1).expiresAt).toBe(QUOTE_EXPIRES_AT);
    const noQuote = lnurlOffer({ expiresAt: undefined });
    expect(mismatchOf(() => check(noQuote, INVOICE_EXPIRES_AT))).toBe('lnurl-expired');
    expect(check(noQuote, INVOICE_EXPIRES_AT - 1000).expiresAt).toBe(INVOICE_EXPIRES_AT);
    // An invoice without `x` lasts an hour from its timestamp: long gone.
    const noExpiry = lnurlInvoice({
      fields: [paymentHashField(LNURL_PAYMENT_HASH), descriptionHashField(sha256Hex(METADATA))],
    });
    expect(mismatchOf(() => check(withInvoice(noExpiry)))).toBe('lnurl-expired');
  });

  it('uses the clock of now and mainnet by default', () => {
    jest.useFakeTimers({ now: LNURL_NOW });
    try {
      expect(checkSparkLnurlOffer(lnurlLookup()).invoice).toBe(lnurlInvoice());
    } finally {
      jest.useRealTimers();
    }
    expect(mismatchOf(() => checkSparkLnurlOffer(lnurlLookup(), { network: 'x' as never }))).toMatch(/^other: /);
  });
});

describe('the checks before the signature', () => {
  const checked = (): SparkLnurlCheck => check();

  it('refuses once the invoice or the quote has run out', () => {
    expect(mismatchOf(() => checkSparkLnurlStillValid(checked(), QUOTE_EXPIRES_AT - 1))).toBe('passed');
    expect(mismatchOf(() => checkSparkLnurlStillValid(checked(), QUOTE_EXPIRES_AT))).toBe('lnurl-expired');
  });

  it('requires the send of this lookup that pays exactly the checked invoice', () => {
    const send = { destination: lnurlInvoice(), lnurl: { lookupId: LOOKUP_ID, offer: lnurlOffer() } };
    expect(mismatchOf(() => checkSparkLnurlSend(checked(), send))).toBe('passed');
    // The stored offer's invoice in upper case is still this invoice.
    const upper = lnurlOffer({}, lnurlInvoice().toUpperCase());
    expect(
      mismatchOf(() => checkSparkLnurlSend(checked(), { ...send, lnurl: { lookupId: LOOKUP_ID, offer: upper } })),
    ).toBe('passed');
    const other = lnurlInvoice({ paymentHash: 'cd'.repeat(32) });
    for (const changed of [
      { ...send, destination: other },
      { ...send, lnurl: { lookupId: 'another', offer: lnurlOffer() } },
      { ...send, lnurl: { lookupId: LOOKUP_ID, offer: lnurlOffer({}, other) } },
      { ...send, lnurl: { lookupId: LOOKUP_ID, offer: lnurlOffer({ invoice: undefined }) } },
      { ...send, lnurl: null },
      { destination: send.destination },
    ]) {
      expect(mismatchOf(() => checkSparkLnurlSend(checked(), changed))).toBe('lnurl-send');
    }
  });
});

describe('the direct check (D1)', () => {
  const checked = () => check();
  const expected = `${CALLBACK}?amount=${SATS * 1000}&quote=${QUOTE_ID}`;

  it('builds its request from the scanned text, never from the offer', () => {
    for (const scanned of [
      encodeLnurl(LINK),
      ` lightning:${encodeLnurl(LINK).toLowerCase()} `,
      `https://app.dfx.swiss/pl?lightning=${encodeLnurl(LINK)}`,
      LINK,
    ]) {
      expect(sparkLnurlDirectRequest(checked(), scanned, 'prd')).toBe(expected);
    }
    // The offer names another host and link: the scanned text decides.
    const lying = {
      ...checked(),
      offer: lnurlOffer({ link: 'https://evil.example/v1/lnurlp/x', callback: 'https://evil.example/cb' }),
    };
    expect(sparkLnurlDirectRequest(lying, LINK, 'prd')).toBe(expected);
    // Without a quote (a plain LNURL-pay), only the amount.
    const plain = { ...checked(), offer: lnurlOffer({ quote: undefined }) };
    expect(sparkLnurlDirectRequest(plain, LINK, 'prd')).toBe(`${CALLBACK}?amount=${SATS * 1000}`);
  });

  it.each([
    ['no scanned text', undefined],
    ['a host that is not listed', 'https://evil.example/v1/lnurlp/pl_1'],
    ['http', 'http://api.dfx.swiss/v1/lnurlp/pl_1'],
    ['another port', 'https://api.dfx.swiss:8443/v1/lnurlp/pl_1'],
    ['a user name', 'https://u@api.dfx.swiss/v1/lnurlp/pl_1'],
    ['a password', 'https://u:p@api.dfx.swiss/v1/lnurlp/pl_1'],
    ['the compact plp form without an id', 'https://api.dfx.swiss/v1/plp?r=Shop&a=4.5&m=1'],
    ['a callback instead of a pay request', 'https://api.dfx.swiss/v1/lnurlp/cb/pl_1/x'],
    ['no URL', 'hello'],
    ['a broken LNURL', `${encodeLnurl(LINK).slice(0, -1)}Q`],
    ['an LNURL in mixed case', `${encodeLnurl(LINK).slice(0, 12)}${encodeLnurl(LINK).slice(12).toLowerCase()}`],
    ['a link with a broken LNURL inside', 'https://app.dfx.swiss/pl?lightning=lnurl1broken'],
    ['an LNURL of no URL', encodeLnurl('not a url')],
  ])('refuses %s', (_name, scanned) => {
    expect(mismatchOf(() => sparkLnurlDirectRequest(checked(), scanned, 'prd'))).toBe('lnurl-direct');
  });

  it('signs only when the DFX API answers exactly this invoice', async () => {
    const get = jest.fn(async () => ({ pr: lnurlInvoice() }));
    expect(await asyncMismatchOf(() => checkSparkLnurlDirect(checked(), LINK, { get }, 'prd'))).toBe('passed');
    expect(get.mock.calls).toEqual([[expected]]);
    const upper = jest.fn(async () => ({ pr: ` LIGHTNING:${lnurlInvoice().toUpperCase()} ` }));
    expect(await asyncMismatchOf(() => checkSparkLnurlDirect(checked(), LINK, { get: upper }, 'prd'))).toBe('passed');
    for (const answer of [
      { pr: lnurlInvoice({ paymentHash: 'cd'.repeat(32) }) },
      { pr: 7 },
      { status: 'ERROR', reason: 'no' },
      null,
      ['pr'],
    ]) {
      const other = jest.fn(async () => answer);
      expect(await asyncMismatchOf(() => checkSparkLnurlDirect(checked(), LINK, { get: other }, 'prd'))).toBe(
        'lnurl-direct',
      );
    }
    const failing = jest.fn(async () => {
      throw new Error('offline');
    });
    // No answer is no check: nothing is signed, and the app can say that the server could not be asked.
    expect(await asyncMismatchOf(() => checkSparkLnurlDirect(checked(), LINK, { get: failing }, 'prd'))).toBe(
      'other: The device could not ask the server of the payment request itself',
    );
    // A scanned text it cannot read asks nothing.
    const unasked = jest.fn();
    expect(await asyncMismatchOf(() => checkSparkLnurlDirect(checked(), undefined, { get: unasked }, 'prd'))).toBe(
      'lnurl-direct',
    );
    expect(unasked).not.toHaveBeenCalled();
  });

  it('asks only the DFX API host of its own environment, a local one only in loc', () => {
    expect(SPARK_LNURL_DIRECT_HOSTS).toEqual({
      prd: ['api.dfx.swiss'],
      stg: ['stg.api.dfx.swiss'],
      dev: ['dev.api.dfx.swiss'],
      loc: [],
    });
    expect(SPARK_LNURL_LOCAL_HOSTS).toEqual(['localhost', '127.0.0.1']);
    const host = (url: string, env: 'prd' | 'stg' | 'dev' | 'loc') => sparkLnurlDirectHost(new URL(url), env);
    expect(host('https://api.dfx.swiss/x', 'prd')).toBe(true);
    expect(host('https://stg.api.dfx.swiss/x', 'stg')).toBe(true);
    expect(host('https://dev.api.dfx.swiss/x', 'dev')).toBe(true);
    for (const [url, env] of [
      ['https://dev.api.dfx.swiss/x', 'prd'],
      ['https://api.dfx.swiss/x', 'dev'],
      ['https://api.dfx.swiss/x', 'loc'],
      ['http://api.dfx.swiss/x', 'prd'],
      ['https://api.dfx.swiss:444/x', 'prd'],
      ['https://u:p@api.dfx.swiss/x', 'prd'],
      ['http://localhost:3000/x', 'dev'],
      ['http://localhost:3000/x', 'prd'],
      ['https://localhost/x', 'stg'],
      ['ftp://localhost/x', 'loc'],
      ['http://u@localhost:3000/x', 'loc'],
      ['http://10.0.0.1/x', 'loc'],
    ] as const) {
      expect([url, env, host(url, env)]).toEqual([url, env, false]);
    }
    expect(host('http://localhost:3000/x', 'loc')).toBe(true);
    expect(host('https://127.0.0.1:8443/x', 'loc')).toBe(true);
    // In loc the request stays on the scanned local origin, with its port.
    expect(sparkLnurlDirectRequest(checked(), 'http://localhost:3000/v1/lnurlp/pl_8sJ2Kd9fQ1', 'loc')).toBe(
      `http://localhost:3000/v1/lnurlp/cb/pl_8sJ2Kd9fQ1?amount=${SATS * 1000}&quote=${QUOTE_ID}`,
    );
    expect(mismatchOf(() => sparkLnurlDirectRequest(checked(), LINK, 'dev'))).toBe('lnurl-direct');
  });

  it('is required for every lookup (D1 for OpenCryptoPay, D2 for every other kind)', () => {
    for (const kind of ['openCryptoPay', 'lnurlPay', 'lightningAddress', 'somethingNew', '']) {
      expect(sparkLnurlDirectRequired({ shown: { ...checked().shown, kind } })).toBe(true);
    }
    const unreachable = new SparkLnurlUnreachableError();
    expect([unreachable.code, unreachable.message]).toEqual([
      'spark-lnurl-unreachable',
      'The device could not ask the server of the payment request itself',
    ]);
  });

  it('names the mismatch in its code and message', () => {
    const error = new SparkLnurlMismatchError('lnurl-amount');
    expect(error.code).toBe('spark-lnurl-mismatch');
    expect(error.message).toBe('The payment request does not pass the check of the device (lnurl-amount)');
    expect(taggedField(1, [])).toEqual([1, 0, 0]);
  });
});

describe('the direct check of a third-party server (D2)', () => {
  it('asks a third-party server only by public name over https on the default port', () => {
    const host = (url: string, env: 'prd' | 'loc' = 'prd') => sparkLnurlServerHost(new URL(url), env);
    for (const url of [
      'https://pay.example.com/x',
      'https://PAY.example.com./x',
      'https://xn--bcher-kva.example/x',
      'https://api.dfx.swiss/x',
      'https://pay.example.com:443/x',
    ]) {
      expect([url, host(url)]).toEqual([url, true]);
    }
    expect(host('http://localhost:3000/x', 'loc')).toBe(true);
    for (const url of [
      'http://pay.example.com/x',
      'https://pay.example.com:8443/x',
      'https://u@pay.example.com/x',
      'https://u:p@pay.example.com/x',
      'https://1.1.1.1/x',
      'https://[::1]/x',
      'https://localhost/x',
      'https://wallet/x',
      'https://printer.local/x',
      'https://a.localhost/x',
      'https://svc.internal/x',
      'https://x.intranet/x',
      'https://nas.lan/x',
      'https://pc.home/x',
      'https://mail.corp/x',
      'https://router.home.arpa/x',
      'https://a_b.example/x',
      'https://-a.example/x',
      'ftp://pay.example.com/x',
      'http://localhost:3000/x',
    ]) {
      expect([url, host(url)]).toEqual([url, false]);
    }
  });

  it('reads the pay request URL from every form of the scanned text, never from a server', () => {
    const payUrl = (scanned: string) => sparkLnurlPayRequestUrl(scanned)?.toString();
    const ADDRESS_URL = 'https://pay.example.com/.well-known/lnurlp/alice';
    for (const scanned of [
      'alice@pay.example.com',
      ' Lightning:ALICE@Pay.Example.Com ',
      'bitcoin:bc1qxyz?amount=1&lightning=alice%40pay.example.com',
      'https://shop.example/pay?lightning=alice@pay.example.com',
      encodeLnurl(ADDRESS_URL),
      `lightning:${encodeLnurl(ADDRESS_URL).toLowerCase()}`,
      `bitcoin:bc1qxyz?lightning=${encodeLnurl(ADDRESS_URL)}`,
      'lnurlp://pay.example.com/.well-known/lnurlp/alice',
      ADDRESS_URL,
    ]) {
      expect([scanned, payUrl(scanned)]).toEqual([scanned, ADDRESS_URL]);
    }
    for (const scanned of [
      'hello',
      'lnurlp://',
      'lnurl1broken',
      'bitcoin:bc1qxyz?lightning=nonsense',
      '@pay.example',
    ]) {
      expect([scanned, payUrl(scanned)]).toEqual([scanned, undefined]);
    }
  });
});
