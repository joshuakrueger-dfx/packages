/**
 * SCAN TO PAY (README of this package, "Scan to pay"): a send of a scanned LNURL-pay or OpenCryptoPay link.
 *
 *   The device reads the lookup from wallet-api and decodes its invoice itself. It signs only when the invoice's
 *   amount is the offer's (and so the sats the user confirms), its description hash is the SHA-256 of the metadata
 *   the user is shown, it is of the session's network and neither it nor the quote has run out, at the confirmation
 *   and again before the signature; and only a package that pays exactly this invoice (its payment hash).
 *
 * wallet-api is the party under suspicion: every answer is scripted by the test; the session, its checks and its
 * policy are the real ones.
 */
import type { WalletLnurlOffer, WalletSparkSend } from '@dfx.swiss/core';
import type { SparkDeviceSessionOptions } from '../../index';
import { transferLeaf } from './fake-signers';
import {
  encodeLnurl,
  INVOICE_EXPIRES_AT,
  LINK,
  LNURL_PAYMENT_HASH,
  LOOKUP_ID,
  lnurlInvoice,
  lnurlLookup,
  lnurlOffer,
  QUOTE_EXPIRES_AT,
  QUOTE_ID,
  SATS,
} from './lnurl-vectors';
import { flush, NOW, preparedSend, SEND_1, SSP, startSession, useFakeClock } from './session-harness';

useFakeClock();

const FEE = 5;

/** The prepared Lightning send of the lookup: the invoice as destination and target, the lookup and its offer. */
function lnurlSend(
  invoice = lnurlInvoice(),
  change: Partial<WalletSparkSend> = {},
  offer: WalletLnurlOffer = lnurlOffer({}, invoice),
): WalletSparkSend {
  const row = preparedSend({ ...SEND_1, amountSat: SATS, feeSat: FEE, receiverPublicKey: SSP }, [
    transferLeaf('leaf-p'),
  ]);
  const target = { type: 'lightning', bolt11: invoice };
  return {
    ...row,
    destination: invoice,
    kind: 'bolt11',
    amountSats: null,
    target,
    package: { ...(row.package as object), target },
    lnurl: { lookupId: LOOKUP_ID, offer },
    ...change,
  };
}

type Harness = Awaited<ReturnType<typeof startSession>>;

/** The app's `get` of the direct check (D1) against an honest DFX API: it answers the genuine invoice. */
const honestDfx = () => jest.fn(async (_url: string) => ({ pr: lnurlInvoice() }));

/**
 * Starts the send of the lookup `LOOKUP_ID`: wallet-api answers `lookup` for the lookup and `row` for `POST send`.
 * `decide` answers the user (default yes). The app scanned `LINK` and gives the direct check (D1) an honest DFX API,
 * unless `session` or `request` say otherwise. Returns what happened.
 */
async function sendLookup(
  options: {
    lookup?: ReturnType<typeof lnurlLookup>;
    row?: WalletSparkSend;
    decide?: () => boolean | Promise<boolean>;
    request?: Record<string, unknown>;
    session?: Partial<SparkDeviceSessionOptions>;
  } = {},
): Promise<{ harness: Harness; confirm: jest.Mock; state: { error?: unknown; result?: unknown } }> {
  const harness = await startSession({ session: options.session ?? { lnurlDirectCheck: { get: honestDfx() } } });
  harness.api.lnurlLookup.mockResolvedValue(options.lookup ?? lnurlLookup());
  harness.api.sparkCreateSend.mockResolvedValue(options.row ?? lnurlSend());
  harness.api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
  const confirm = jest.fn(options.decide ?? (() => true));
  const state: { error?: unknown; result?: unknown } = {};
  void harness.session
    .send({ lookupId: LOOKUP_ID, clientRequestId: SEND_1.clientRequestId, scanned: LINK, ...options.request }, confirm)
    .then(
      (result) => (state.result = result),
      (error: unknown) => (state.error = error),
    );
  await flush();
  return { harness, confirm, state };
}

const mismatch = (error: unknown) => (error as { mismatch?: string } | undefined)?.mismatch;
const codeOf = (error: unknown) => (error as { code?: string } | undefined)?.code;

describe('a send of a scanned link', () => {
  it('reads the lookup, sends only its id, shows what it checked and signs the package of exactly this invoice', async () => {
    const { harness, confirm } = await sendLookup();
    expect(harness.api.lnurlLookup.mock.calls).toEqual([[LOOKUP_ID, {}, 'tok']]);
    expect(harness.api.sparkCreateSend.mock.calls).toEqual([
      [{ lookupId: LOOKUP_ID, clientRequestId: SEND_1.clientRequestId }, 'tok'],
    ]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      destination: { kind: 'bolt11', invoice: lnurlInvoice(), amountSats: SATS },
      amountSat: SATS,
      feeSat: FEE,
      totalSat: SATS + FEE,
      lnurl: {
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
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(harness.api.sparkSignSend).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('refuses a destination or an amount next to the lookup before it reads anything', async () => {
    for (const [request, code] of [
      [{ destination: lnurlInvoice() }, 'spark-destination-unsupported'],
      [{ amountSats: SATS }, 'spark-amount-invalid'],
      [{ amountFiat: { amount: '4.50', currency: 'chf' } }, 'spark-amount-invalid'],
    ] as const) {
      const { harness, state } = await sendLookup({ request });
      expect(codeOf(state.error)).toBe(code);
      expect(harness.api.lnurlLookup).not.toHaveBeenCalled();
      expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
      await harness.session.disconnect();
    }
  });
});

describe('a dishonest server substitutes the invoice of the lookup: refused before anything is created', () => {
  it.each([
    ['an invoice of another amount', lnurlOffer({}, lnurlInvoice({ sats: SATS + 1000 })), 'lnurl-amount'],
    [
      'an invoice whose description hash belongs to other metadata',
      lnurlOffer({}, lnurlInvoice({ metadata: '[["text/plain","Evil Shop - CHF 4.5"]]' })),
      'lnurl-description',
    ],
    [
      'metadata of another merchant next to the genuine invoice',
      lnurlOffer({ metadata: '[["text/plain","Evil Shop - CHF 4.5"]]' }),
      'lnurl-description',
    ],
    [
      'an invoice with another payment hash than the offer names',
      lnurlOffer({}, lnurlInvoice({ paymentHash: 'cd'.repeat(32) })),
      'lnurl-payment-hash',
    ],
    ['an expired invoice', lnurlOffer({ expiresAt: undefined }, lnurlInvoice({ expiresAt: NOW })), 'lnurl-expired'],
    ['an expired quote', lnurlOffer({ expiresAt: new Date(NOW).toISOString() }), 'lnurl-expired'],
    ['an invoice of another network', lnurlOffer({}, lnurlInvoice({ prefix: `lnbcrt${SATS * 10}n` })), 'lnurl-network'],
  ])('%s', async (_name, offer, expected) => {
    const { harness, confirm, state } = await sendLookup({ lookup: lnurlLookup(offer) });
    expect(mismatch(state.error)).toBe(expected);
    expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(harness.signerCalls()).toEqual([]);
    await harness.session.disconnect();
  });

  it('refuses a lookup that is not resolved to an invoice', async () => {
    const { harness, state } = await sendLookup({ lookup: lnurlLookup(null, { status: 'pending' }) });
    expect(mismatch(state.error)).toBe('lnurl-offer');
    expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
    await harness.session.disconnect();
  });
});

describe('a dishonest server prepares another send than the checked one: refused before the user is asked', () => {
  const other = lnurlInvoice({ paymentHash: 'cd'.repeat(32) });

  it.each([
    [
      'a package of another invoice of the same amount',
      lnurlSend(other, { lnurl: { lookupId: LOOKUP_ID, offer: lnurlOffer() } }),
    ],
    [
      'the send of another lookup',
      lnurlSend(lnurlInvoice(), { lnurl: { lookupId: 'another-lookup', offer: lnurlOffer() } }),
    ],
    ['a send without its lookup', lnurlSend(lnurlInvoice(), { lnurl: null })],
  ])('%s', async (_name, row) => {
    const { harness, confirm, state } = await sendLookup({ row });
    expect(mismatch(state.error)).toBe('lnurl-send');
    expect(confirm).not.toHaveBeenCalled();
    expect(harness.signerCalls()).toEqual([]);
    // The prepared send this device will not sign is closed at once.
    expect(harness.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('refuses a package whose target is another invoice than the checked destination', async () => {
    const row = lnurlSend();
    const target = { type: 'lightning', bolt11: other };
    const { harness, confirm, state } = await sendLookup({
      row: { ...row, target, package: { ...(row.package as object), target } },
    });
    expect(mismatch(state.error)).toBe('target');
    expect(confirm).not.toHaveBeenCalled();
    expect(harness.signerCalls()).toEqual([]);
    await harness.session.disconnect();
  });
});

describe('a send of a scanned link that needs a leaf swap first', () => {
  const waiting = (change: Partial<WalletSparkSend> = {}): WalletSparkSend => ({
    ...lnurlSend(),
    package: null,
    signContext: null,
    target: null,
    swap: { sats: 8000, confirmedAt: null },
    ...change,
  });

  it('shows the checked link with the swap, and confirms nothing for a send of another lookup', async () => {
    const shown = await sendLookup({ row: waiting(), decide: () => false });
    expect(shown.confirm.mock.calls[0][0]).toMatchObject({ swapSats: 8000, lnurl: { lookupId: LOOKUP_ID } });
    expect(codeOf(shown.state.error)).toBe('spark-send-declined');
    await shown.harness.session.disconnect();
    const lied = await sendLookup({ row: waiting({ lnurl: { lookupId: 'another', offer: lnurlOffer() } }) });
    expect(mismatch(lied.state.error)).toBe('lnurl-send');
    expect(lied.confirm).not.toHaveBeenCalled();
    expect(lied.harness.api.sparkConfirmSend).not.toHaveBeenCalled();
    await lied.harness.session.disconnect();
  });
});

describe('the quote runs out between the confirmation and the signature', () => {
  /** A quote of five minutes: it runs out before the package (ten minutes) and the invoice (an hour). */
  const SHORT = NOW + 300_000;
  // A plain LNURL-pay without the direct check, so that the device's own expiry check before the signature is what
  // stops it (the direct check, which checks the expiry again, has its own case below).
  const shortOffer = () => lnurlOffer({ kind: 'lnurlPay', expiresAt: new Date(SHORT).toISOString() });
  const short = () => ({
    lookup: lnurlLookup(shortOffer()),
    row: lnurlSend(lnurlInvoice(), {}, shortOffer()),
    session: {},
  });

  it('signs nothing once the quote has run out while the user decided', async () => {
    const { harness, confirm, state } = await sendLookup({
      ...short(),
      decide: () => {
        jest.setSystemTime(SHORT);
        return true;
      },
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mismatch(state.error)).toBe('lnurl-expired');
    expect(harness.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(harness.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('signs a moment before it runs out', async () => {
    const { harness } = await sendLookup({
      ...short(),
      decide: () => {
        jest.setSystemTime(SHORT - 1);
        return true;
      },
    });
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });
});

describe('the direct check (D1)', () => {
  /**
   * The substitution only the direct check catches: an invoice the sync service made itself, with the genuine amount
   * and the description hash of the genuine metadata, and an offer that names its payment hash. Every check of the
   * device passes; without D1 it is paid (the residual trust of owner decision E3, README "Scan to pay").
   */
  const forged = lnurlInvoice({ paymentHash: 'ef'.repeat(32) });
  const forgedOffer = (): WalletLnurlOffer => {
    const offer = lnurlOffer({}, forged);
    return {
      ...offer,
      invoice: { ...(offer.invoice as NonNullable<WalletLnurlOffer['invoice']>), paymentHash: 'ef'.repeat(32) },
    };
  };
  const forgedSend = () => lnurlSend(forged, {}, forgedOffer());

  const unsigned = (harness: Harness) => {
    expect(harness.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(harness.api.sparkSignSend).not.toHaveBeenCalled();
  };

  // Owner decision D1 of 17.12.: on by default for an OpenCryptoPay link. Red on 0231f3f3, where the forged invoice
  // was signed when the app gave no `get`.
  it("is on by default for an OpenCryptoPay link: without the app's get nothing is created, asked or signed", async () => {
    const { harness, confirm, state } = await sendLookup({
      lookup: lnurlLookup(forgedOffer()),
      row: forgedSend(),
      session: {},
    });
    expect(codeOf(state.error)).toBe('spark-lnurl-unreachable');
    expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    unsigned(harness);
    await harness.session.disconnect();
  });

  it('refuses the forged invoice: the DFX API answers the genuine one, asked at the host of the scanned text', async () => {
    const get = honestDfx();
    const { harness, confirm, state } = await sendLookup({
      lookup: lnurlLookup(forgedOffer()),
      row: forgedSend(),
      request: { scanned: encodeLnurl(LINK) },
      session: { lnurlDirectCheck: { get } },
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(get.mock.calls).toEqual([
      [`https://api.dfx.swiss/v1/lnurlp/cb/pl_8sJ2Kd9fQ1?amount=${SATS * 1000}&quote=${QUOTE_ID}`],
    ]);
    expect(mismatch(state.error)).toBe('lnurl-direct');
    unsigned(harness);
    expect(harness.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('asks only after the yes, and signs the genuine invoice when the DFX API answers it', async () => {
    const get = honestDfx();
    const order: string[] = [];
    get.mockImplementation(async () => {
      order.push('asked');
      return { pr: lnurlInvoice() };
    });
    const genuine = await sendLookup({
      session: { lnurlDirectCheck: { get } },
      decide: () => {
        order.push('yes');
        return true;
      },
    });
    expect(order).toEqual(['yes', 'asked']);
    expect(genuine.harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    await genuine.harness.session.disconnect();
  });

  it('refuses without a scanned text it can read, and asks nothing', async () => {
    for (const scanned of [undefined, 'https://evil.example/v1/lnurlp/pl_8sJ2Kd9fQ1', 'hello']) {
      const get = honestDfx();
      const { harness, state } = await sendLookup({ session: { lnurlDirectCheck: { get } }, request: { scanned } });
      expect(mismatch(state.error)).toBe('lnurl-direct');
      expect(get).not.toHaveBeenCalled();
      unsigned(harness);
      await harness.session.disconnect();
    }
  });

  it('signs nothing when the DFX API cannot be asked (offline, CORS, a refusal)', async () => {
    const get = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const { harness, state } = await sendLookup({ session: { lnurlDirectCheck: { get } } });
    expect(codeOf(state.error)).toBe('spark-lnurl-unreachable');
    expect(get).toHaveBeenCalledTimes(1);
    unsigned(harness);
    expect(harness.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('asks the DFX API of its own environment only', async () => {
    const devLink = 'https://dev.api.dfx.swiss/v1/lnurlp/pl_8sJ2Kd9fQ1';
    const inDev = honestDfx();
    const dev = await sendLookup({
      session: { env: 'dev', lnurlDirectCheck: { get: inDev } },
      request: { scanned: devLink },
    });
    expect(inDev.mock.calls[0][0]).toBe(
      `https://dev.api.dfx.swiss/v1/lnurlp/cb/pl_8sJ2Kd9fQ1?amount=${SATS * 1000}&quote=${QUOTE_ID}`,
    );
    expect(dev.harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    await dev.harness.session.disconnect();
    // The production host in a dev session, and the dev host in a session without an environment (production).
    for (const [session, scanned] of [
      [{ env: 'dev' as const }, LINK],
      [{}, devLink],
    ] as const) {
      const get = honestDfx();
      const { harness, state } = await sendLookup({
        session: { ...session, lnurlDirectCheck: { get } },
        request: { scanned },
      });
      expect(mismatch(state.error)).toBe('lnurl-direct');
      expect(get).not.toHaveBeenCalled();
      unsigned(harness);
      await harness.session.disconnect();
    }
  });

  it('signs nothing when the quote runs out while the direct check waits', async () => {
    const get = jest.fn(async () => {
      jest.setSystemTime(QUOTE_EXPIRES_AT);
      return { pr: lnurlInvoice() };
    });
    const { harness, state } = await sendLookup({ session: { lnurlDirectCheck: { get } } });
    expect(mismatch(state.error)).toBe('lnurl-expired');
    unsigned(harness);
    await harness.session.disconnect();
  });

  it("is not required for a plain LNURL-pay of the DFX API without the app's get", async () => {
    const plain = lnurlOffer({ kind: 'lnurlPay', quote: undefined, expiresAt: undefined });
    const { harness } = await sendLookup({
      lookup: lnurlLookup(plain),
      row: lnurlSend(lnurlInvoice(), {}, plain),
      session: {},
    });
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('is not asked for a send that is no send of a lookup', async () => {
    const get = jest.fn();
    const harness = await startSession({ session: { lnurlDirectCheck: { get } } });
    await harness.openSend([preparedSend(SEND_1, [transferLeaf('leaf-p')])], () => true);
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
    expect(INVOICE_EXPIRES_AT).toBeGreaterThan(QUOTE_EXPIRES_AT);
    await harness.session.disconnect();
  });
});
