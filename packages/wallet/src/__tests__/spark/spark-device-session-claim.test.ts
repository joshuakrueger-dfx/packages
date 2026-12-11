import type { WalletSparkSignRequest } from '@dfx.swiss/core';
import { sparkClaimSigningPayload } from '../../spark/device/spark-claim-payload';
import { SparkDeviceSession } from '../../spark/device/spark-device-session';
import { bytesToHex } from '../../util/bytes';
import { FAKE_ACCOUNT_ID, fakeLoader, fakeModule, fakeSigners, fakeWalletApi, katKeys } from './fake-signers';

/**
 * SDK 0.28.3 ends every claim with `signMessage` over the claim package's signing payload. The session signs that one
 * message, built from its own `prepareClaim` answer, once, and no other.
 */
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const TRANSFER_ID = '01a26576-a3f9-7f03-8dc2-a1264c16aaad';
const CLAIM_REQUEST = { transferId: TRANSFER_ID, leaves: [], operatorRecipients: [], threshold: 2 };
const PREPARED = {
  operatorPackages: [1, 2, 3].map((last) => ({
    operatorIdentifier: { bytes: [...new Array<number>(31).fill(0), last] },
    encryptedPackage: [last, last, last],
  })),
};
const PAYLOAD = bytesToHex(sparkClaimSigningPayload(CLAIM_REQUEST, PREPARED) as Uint8Array);

let nextId = 0;

function signRequest(change: Partial<WalletSparkSignRequest>): WalletSparkSignRequest {
  nextId++;
  return {
    id: `0193002d-0000-7000-8000-${String(nextId).padStart(12, '0')}`,
    job: 'claim',
    jobRef: null,
    signer: 'spark',
    method: 'prepareClaim',
    request: { args: [CLAIM_REQUEST] },
    createdAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...change,
  };
}

const message = (hex: string): Partial<WalletSparkSignRequest> => ({
  method: 'signMessage',
  request: { args: [{ $bytes: hex }] },
});

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
}

/** A running session whose long poll answers the batches of `rounds`, one per poll, then waits. */
async function start(rounds: WalletSparkSignRequest[][], prepared: unknown = PREPARED) {
  const api = fakeWalletApi();
  const signers = fakeSigners();
  signers.sparkSigner.prepareClaim.mockResolvedValue(prepared);
  const queue = [...rounds];
  api.sparkSignRequests.mockImplementation(() => {
    const next = queue.shift();
    return next ? Promise.resolve({ requests: next }) : new Promise(() => undefined);
  });
  const session = new SparkDeviceSession({
    enabled: true,
    api,
    loader: fakeLoader(fakeModule(signers)),
    environment: { visible: () => true, online: () => true, subscribe: () => () => undefined },
    token: 'tok',
    accountId: FAKE_ACCOUNT_ID,
    random: () => 0.5,
  });
  await session.connect(katKeys());
  await flush();
  // The identity proof of the session start is signed by the key ring, not by the SDK signer.
  const signed = () => signers.sparkSigner.signMessage.mock.calls.map(([bytes]) => bytesToHex(bytes as Uint8Array));
  const refusals = () =>
    api.sparkRefuseSignRequest.mock.calls.map(([id, body]) => [id, (body as { code: string }).code]);
  return { api, signers, session, signed, refusals };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('SparkDeviceSession: the signature of a claim package', () => {
  it('signs the signing payload of a claim it prepared, in the claim job', async () => {
    const claim = signRequest({});
    const sign = signRequest(message(PAYLOAD));
    const { api, signed, refusals, session } = await start([[claim], [sign]]);
    expect(signed()).toEqual([PAYLOAD]);
    expect(refusals()).toEqual([]);
    expect(api.sparkAnswerSignRequest.mock.calls.map(([id]) => id)).toEqual([claim.id, sign.id]);
    await session.disconnect();
  });

  it('signs a payload once: the same message again is refused', async () => {
    const again = signRequest(message(PAYLOAD));
    const { signed, refusals, session } = await start([[signRequest({})], [signRequest(message(PAYLOAD))], [again]]);
    expect(signed()).toEqual([PAYLOAD]);
    expect(refusals()).toEqual([[again.id, 'policy']]);
    await session.disconnect();
  });

  it('refuses a message before any claim, and any message that is not the payload of its own answer', async () => {
    const early = signRequest(message(PAYLOAD));
    const other = signRequest(message(`${PAYLOAD.slice(0, -2)}00`));
    const text = signRequest(message(Buffer.from('I agree to pay').toString('hex')));
    const { signed, refusals, session } = await start([[early], [signRequest({})], [other, text]]);
    expect(signed()).toEqual([]);
    expect(refusals()).toEqual([
      [early.id, 'policy'],
      [other.id, 'policy'],
      [text.id, 'policy'],
    ]);
    await session.disconnect();
  });

  it('allows nothing for an answer that is no prepared claim', async () => {
    const sign = signRequest(message(PAYLOAD));
    const { signed, refusals, session } = await start([[signRequest({})], [sign]], { operatorPackages: [] });
    expect(signed()).toEqual([]);
    expect(refusals()).toEqual([[sign.id, 'policy']]);
    await session.disconnect();
  });

  it('keeps the payloads of two claims apart', async () => {
    const otherRequest = { ...CLAIM_REQUEST, transferId: TRANSFER_ID.replace(/d$/, 'e') };
    const otherPayload = bytesToHex(sparkClaimSigningPayload(otherRequest, PREPARED) as Uint8Array);
    const first = signRequest({});
    const second = signRequest({ request: { args: [otherRequest] } });
    const { signed, refusals, session } = await start([
      [first, second],
      [signRequest(message(otherPayload)), signRequest(message(PAYLOAD))],
    ]);
    expect(signed()).toEqual([otherPayload, PAYLOAD]);
    expect(refusals()).toEqual([]);
    await session.disconnect();
  });
});
