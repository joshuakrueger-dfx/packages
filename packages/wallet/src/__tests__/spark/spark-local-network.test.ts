/**
 * A local Spark network (a full-stack test with operators and an SSP of its own): wallet-api of a local run names the
 * SSP of that network, and only a local build on regtest takes it. Everywhere else the pinned SSP stands and a server
 * that names one is refused. Everything an app needs is imported through the package root.
 */
import type { WalletConfig, WalletSparkSignRequest } from '@dfx.swiss/core';
import {
  checkSparkLocalSsp,
  SPARK_LOCAL_SSP_ENV,
  SPARK_NETWORKS,
  SparkDeviceSession,
  sparkLocalSspOf,
  WALLET_ENVS,
} from '../../index';
import type { SparkNetwork, WalletEnv } from '../../index';
import { hexToBytes } from '../../util/bytes';
import {
  FAKE_ACCOUNT_ID,
  fakeLoader,
  fakeModule,
  fakeSigners,
  fakeWalletApi,
  katKeys,
  OTHER_IDENTITY,
  OPERATOR_RECIPIENTS,
} from './fake-signers';
import { PAYMENT_CONFIRMATION_DISABLED } from '../../session/payment-confirmation';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
/** The SSP of the local network: any valid key that is none of the pinned ones. */
const LOCAL_SSP = OTHER_IDENTITY;
const DEPLOYED = WALLET_ENVS.filter((env) => env !== 'loc');

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe('the SSP of a local Spark network', () => {
  it('is taken in the local environment only', () => {
    expect(SPARK_LOCAL_SSP_ENV).toBe('loc');
    expect(LOCAL_SSP).not.toBe(SPARK_NETWORKS.regtest.sspIdentityPublicKey);
    expect(LOCAL_SSP).not.toBe(SPARK_NETWORKS.mainnet.sspIdentityPublicKey);
  });

  it('is absent without a key, in every environment and on both networks', () => {
    for (const env of [...WALLET_ENVS, undefined]) {
      for (const network of ['mainnet', 'regtest'] as SparkNetwork[]) {
        expect(checkSparkLocalSsp(undefined, network, { env })).toBeUndefined();
        expect(sparkLocalSspOf({ sparkNetwork: network }, { env })).toBeUndefined();
      }
      expect(sparkLocalSspOf(undefined, { env })).toBeUndefined();
      expect(sparkLocalSspOf({}, { env })).toBeUndefined();
    }
  });

  it('is accepted on regtest in a local build', () => {
    expect(checkSparkLocalSsp(LOCAL_SSP, 'regtest', { env: 'loc' })).toBe(LOCAL_SSP);
    const config: WalletConfig = {
      families: { bitcoin: true, spark: true, evm: false },
      sparkNetwork: 'regtest',
      sparkLocalSsp: { identityPublicKey: LOCAL_SSP },
    };
    expect(sparkLocalSspOf(config, { env: 'loc' })).toBe(LOCAL_SSP);
  });

  it.each(DEPLOYED)('is refused in a %s build, whatever the server answers', (env: WalletEnv) => {
    for (const network of ['mainnet', 'regtest'] as SparkNetwork[]) {
      expect(codeOf(() => checkSparkLocalSsp(LOCAL_SSP, network, { env }))).toBe('network-not-allowed');
    }
    const config = {
      sparkNetwork: env === 'prd' ? 'mainnet' : 'regtest',
      sparkLocalSsp: { identityPublicKey: LOCAL_SSP },
    };
    expect(codeOf(() => sparkLocalSspOf(config, { env }))).toBe('network-not-allowed');
    // Also the pinned key itself is not taken from a server there: the field alone is refused.
    const pinned = { ...config, sparkLocalSsp: { identityPublicKey: SPARK_NETWORKS.regtest.sspIdentityPublicKey } };
    expect(codeOf(() => sparkLocalSspOf(pinned, { env }))).toBe('network-not-allowed');
  });

  it('is refused on mainnet, without an environment, and where the build does not allow regtest', () => {
    expect(codeOf(() => checkSparkLocalSsp(LOCAL_SSP, 'mainnet', { env: 'loc' }))).toBe('network-not-allowed');
    expect(codeOf(() => checkSparkLocalSsp(LOCAL_SSP, 'regtest'))).toBe('network-not-allowed');
    expect(codeOf(() => checkSparkLocalSsp(LOCAL_SSP, 'regtest', {}))).toBe('network-not-allowed');
    const config = { sparkLocalSsp: { identityPublicKey: LOCAL_SSP } };
    expect(codeOf(() => sparkLocalSspOf(config, { env: 'loc' }))).toBe('network-not-allowed'); // no network: mainnet
    const regtest = { ...config, sparkNetwork: 'regtest' };
    expect(codeOf(() => sparkLocalSspOf(regtest, { env: 'loc', regtestEnvs: ['dev'] }))).toBe('network-not-allowed');
    expect(codeOf(() => sparkLocalSspOf({ ...config, sparkNetwork: 'signet' }, { env: 'loc' }))).toBe(
      'invalid-network',
    );
  });

  it.each([
    ['null', null],
    ['a number', 7],
    ['an uncompressed key', `04${'ab'.repeat(64)}`],
    ['a key in upper case', LOCAL_SSP.toUpperCase()],
    ['a key that is too short', LOCAL_SSP.slice(2)],
    ['text that is no key', 'ssp'],
  ])('refuses %s as the key', (_label, key) => {
    expect(codeOf(() => checkSparkLocalSsp(key, 'regtest', { env: 'loc' }))).toBe('invalid-network');
  });

  it.each([
    ['no object', 'ssp'],
    ['null', null],
    ['an object without the key', {}],
    ['an object with a malformed key', { identityPublicKey: 'ssp' }],
  ])('refuses a config field that is %s', (_label, field) => {
    const config = { sparkNetwork: 'regtest', sparkLocalSsp: field };
    expect(codeOf(() => sparkLocalSspOf(config, { env: 'loc' }))).toBe('invalid-network');
  });
});

describe('SparkDeviceSession on a local Spark network', () => {
  let nextId = 0;

  function swap(receiver: string): WalletSparkSignRequest {
    nextId++;
    return {
      id: `0193002d-0000-7000-8000-${String(nextId).padStart(12, '0')}`,
      job: 'claim',
      jobRef: null,
      signer: 'spark',
      method: 'prepareTransfer',
      request: {
        args: [
          {
            transferId: 't',
            receiverPublicKey: Array.from(hexToBytes(receiver)),
            operatorRecipients: OPERATOR_RECIPIENTS,
            threshold: 2,
          },
        ],
      },
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + 60_000).toISOString(),
    };
  }

  async function flush(): Promise<void> {
    for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
  }

  async function run(localSspIdentityPublicKey: string | undefined, requests: WalletSparkSignRequest[]) {
    const api = fakeWalletApi();
    const signers = fakeSigners();
    const queue = [requests];
    api.sparkSignRequests.mockImplementation(() => {
      const next = queue.shift();
      return next ? Promise.resolve({ requests: next }) : new Promise(() => undefined);
    });
    const session = new SparkDeviceSession({
      paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
      enabled: true,
      api,
      loader: fakeLoader(fakeModule(signers)),
      environment: { visible: () => true, online: () => true, subscribe: () => () => undefined },
      token: 'tok',
      accountId: FAKE_ACCOUNT_ID,
      random: () => 0.5,
      network: 'regtest',
      env: 'loc',
      localSspIdentityPublicKey,
    });
    await session.connect(katKeys());
    await flush();
    await session.disconnect();
    return {
      signed: api.sparkAnswerSignRequest.mock.calls.map(([id]) => id as string),
      refused: api.sparkRefuseSignRequest.mock.calls.map(([id, body]) => [id, (body as { code: string }).code]),
    };
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('signs a leaf swap only to the SSP of the local network, no longer to the pinned one', async () => {
    const toLocal = swap(LOCAL_SSP);
    const toPinned = swap(SPARK_NETWORKS.regtest.sspIdentityPublicKey);
    const toMainnet = swap(SPARK_NETWORKS.mainnet.sspIdentityPublicKey);
    const outcome = await run(LOCAL_SSP, [toLocal, toPinned, toMainnet]);
    expect(outcome.signed).toEqual([toLocal.id]);
    expect(outcome.refused).toEqual([
      [toPinned.id, 'policy'],
      [toMainnet.id, 'policy'],
    ]);
  });

  it('keeps the pinned SSP of regtest without a local one', async () => {
    const toLocal = swap(LOCAL_SSP);
    const toPinned = swap(SPARK_NETWORKS.regtest.sspIdentityPublicKey);
    const outcome = await run(undefined, [toLocal, toPinned]);
    expect(outcome.signed).toEqual([toPinned.id]);
    expect(outcome.refused).toEqual([[toLocal.id, 'policy']]);
  });

  it.each([
    ['in a DEV build', { network: 'regtest', env: 'dev' }, 'network-not-allowed'],
    ['in a STG build', { network: 'regtest', env: 'stg' }, 'network-not-allowed'],
    ['in a PRD build', { network: 'mainnet', env: 'prd' }, 'network-not-allowed'],
    ['on mainnet in a local build', { network: 'mainnet', env: 'loc' }, 'network-not-allowed'],
    ['without a network in a local build', { env: 'loc' }, 'network-not-allowed'],
  ] as const)('does not start with a local SSP %s', (_label, options, code) => {
    const construct = (localSspIdentityPublicKey: unknown) =>
      new SparkDeviceSession({
        paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
        enabled: true,
        api: fakeWalletApi(),
        loader: fakeLoader(),
        accountId: FAKE_ACCOUNT_ID,
        ...options,
        localSspIdentityPublicKey: localSspIdentityPublicKey as string,
      });
    expect(codeOf(() => construct(LOCAL_SSP))).toBe(code);
    expect(codeOf(() => construct(undefined))).toBeUndefined();
  });

  it('does not start with a malformed local SSP', () => {
    const construct = () =>
      new SparkDeviceSession({
        paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
        enabled: true,
        api: fakeWalletApi(),
        loader: fakeLoader(),
        accountId: FAKE_ACCOUNT_ID,
        network: 'regtest',
        env: 'loc',
        localSspIdentityPublicKey: 'ssp',
      });
    expect(codeOf(construct)).toBe('invalid-network');
  });
});
