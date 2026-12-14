import { WalletError } from '../util/errors';
import type { SparkNetwork, WalletEnv } from './environment';
import { isRegtestAllowed } from './environment';

/**
 * What the device pins per Spark network. The network itself is not compiled in: it follows wallet-api
 * (`sparkNetwork` of `GET /v1/wallet/config`), which runs the Breez SDK in its sync service. Everything that depends
 * on the network reads it from this one table.
 */
export interface SparkNetworkParams {
  /** `Network` of the Breez SDK, for `defaultExternalSigners`. */
  readonly sdkNetwork: SparkNetwork;
  /**
   * Identity public key of the Spark service provider (SSP), pinned in the client: Lightning payments and leaf swaps
   * are transfers to the SSP, so the device signs such a transfer only when its receiver is exactly this key
   * (wallet-api docs/spark-spike.md, 6.1 and 6.2). Source: Breez SDK Spark 0.28.3,
   * `defaultConfig(network).sparkConfig.sspConfig.identityPublicKey` (read by running the SDK;
   * `spark-real-sdk.test.ts` compares both keys with the SDK installed in the test environment).
   */
  readonly sspIdentityPublicKey: string;
  /** Human-readable part of a plain Spark address (`spark1…`, `sparkrt1…`). */
  readonly addressHrp: string;
  /** Human-readable part of a BOLT11 invoice without its amount (`lnbc…`, `lnbcrt…`). */
  readonly bolt11Hrp: string;
}

export const SPARK_NETWORKS: Readonly<Record<SparkNetwork, SparkNetworkParams>> = Object.freeze({
  mainnet: Object.freeze({
    sdkNetwork: 'mainnet',
    sspIdentityPublicKey: '023e33e2920326f64ea31058d44777442d97d7d5cbfcf54e3060bc1695e5261c93',
    addressHrp: 'spark',
    bolt11Hrp: 'lnbc',
  }),
  regtest: Object.freeze({
    sdkNetwork: 'regtest',
    sspIdentityPublicKey: '022bf283544b16c0622daecb79422007d167eca6ce9f0c98c0c49833b1f7170bfe',
    addressHrp: 'sparkrt',
    bolt11Hrp: 'lnbcrt',
  }),
});

/** The network of a wallet-api that names none (a server before `sparkNetwork`), and of every option left out. */
export const DEFAULT_SPARK_NETWORK: SparkNetwork = 'mainnet';

export const SPARK_NETWORK_NAMES: readonly SparkNetwork[] = Object.freeze(['mainnet', 'regtest'] as const);

export function isSparkNetwork(value: unknown): value is SparkNetwork {
  return typeof value === 'string' && (SPARK_NETWORK_NAMES as readonly string[]).includes(value);
}

/** The environment of the app build, which decides whether Spark regtest is allowed (as for Bitcoin regtest). */
export interface SparkNetworkGate {
  /** Environment of the app build; required for `regtest`, which PRD never gets (see `isRegtestAllowed`). */
  env?: WalletEnv;
  /** Environments the app build enables regtest for; default `DEFAULT_REGTEST_ENVS` (DEV, STG, LOC). */
  regtestEnvs?: readonly WalletEnv[];
}

/**
 * A known Spark network: `undefined` is {@link DEFAULT_SPARK_NETWORK}, any other unknown value (also `null`, another
 * spelling or a network the device has no pins for) throws `invalid-network`. Says nothing about the environment.
 */
export function knownSparkNetwork(network: unknown): SparkNetwork {
  if (network === undefined) return DEFAULT_SPARK_NETWORK;
  if (!isSparkNetwork(network)) throw new WalletError('invalid-network', `Unknown Spark network: ${String(network)}`);
  return network;
}

/**
 * A known Spark network that the gate allows: `regtest` only in an enabled non-PRD environment, exactly as Bitcoin
 * regtest (`network-not-allowed` otherwise, also without an environment). A production build therefore never signs
 * for, derives an address of or pins the SSP of a test network, whatever a server answers.
 */
export function checkSparkNetwork(network: unknown, gate?: SparkNetworkGate): SparkNetwork {
  const known = knownSparkNetwork(network);
  if (known === 'regtest' && !isRegtestAllowed(gate?.env, gate?.regtestEnvs)) {
    throw new WalletError('network-not-allowed', `Spark regtest is not enabled in environment ${String(gate?.env)}`);
  }
  return known;
}

/**
 * The Spark network of wallet-api's `GET /v1/wallet/config`, checked for this build: pass the answer and the
 * environment, and give the result to `SparkDeviceSession` as `network`. A config without `sparkNetwork` (a
 * wallet-api that does not send it yet) is mainnet; an unknown value throws `invalid-network`, `regtest` where the
 * environment does not allow it `network-not-allowed`.
 */
export function sparkNetworkOf(config: { sparkNetwork?: unknown } | undefined, gate?: SparkNetworkGate): SparkNetwork {
  return checkSparkNetwork(config?.sparkNetwork, gate);
}

/** The network a plain Spark address names by its prefix (`spark1` mainnet, `sparkrt1` regtest); else `undefined`. */
export function sparkNetworkOfAddress(address: unknown): SparkNetwork | undefined {
  if (typeof address !== 'string') return undefined;
  const lower = address.toLowerCase();
  return SPARK_NETWORK_NAMES.find((network) => lower.startsWith(`${SPARK_NETWORKS[network].addressHrp}1`));
}

/**
 * The only environment in which a build takes the SSP of a Spark network from wallet-api: a local run (`loc`), where
 * a full-stack test runs operators and an SSP of its own. Everywhere else the pin of {@link SPARK_NETWORKS} stands and
 * a server that names an SSP is refused.
 */
export const SPARK_LOCAL_SSP_ENV: WalletEnv = 'loc';

const COMPRESSED_PUBLIC_KEY = /^0[23][0-9a-f]{64}$/;

/**
 * The SSP identity of a local Spark network, checked for this build: `undefined` without one (the pin of the network
 * applies). A key is accepted only when the build's environment is `loc` and the network is `regtest`; in every other
 * environment, on mainnet, and without an environment it throws `network-not-allowed`, and anything but a compressed
 * public key in lower-case hex throws `invalid-network`. So no server can move the SSP a DEV, STG or PRD build signs
 * Lightning transfers to.
 */
export function checkSparkLocalSsp(
  identityPublicKey: unknown,
  network: SparkNetwork,
  gate?: SparkNetworkGate,
): string | undefined {
  if (identityPublicKey === undefined) return undefined;
  if (gate?.env !== SPARK_LOCAL_SSP_ENV || network !== 'regtest') {
    throw new WalletError(
      'network-not-allowed',
      `An SSP named by the server is accepted only on regtest in environment ${SPARK_LOCAL_SSP_ENV}`,
    );
  }
  if (typeof identityPublicKey !== 'string' || !COMPRESSED_PUBLIC_KEY.test(identityPublicKey)) {
    throw new WalletError('invalid-network', 'The SSP identity is no compressed public key in lower-case hex');
  }
  return identityPublicKey;
}

/**
 * The SSP of the local Spark network of wallet-api's `GET /v1/wallet/config` (`sparkLocalSsp`), checked for this
 * build: pass the answer and the environment, and give the result to `SparkDeviceSession` as
 * `localSspIdentityPublicKey`. A config without the field (every deployed wallet-api) answers `undefined`; a config
 * with it throws `network-not-allowed` unless the build is a local one on regtest (see {@link checkSparkLocalSsp}),
 * and `invalid-network` for a malformed field.
 */
export function sparkLocalSspOf(
  config: { sparkNetwork?: unknown; sparkLocalSsp?: unknown } | undefined,
  gate?: SparkNetworkGate,
): string | undefined {
  const named = config?.sparkLocalSsp;
  if (named === undefined) return undefined;
  const network = checkSparkNetwork(config?.sparkNetwork, gate);
  const key =
    typeof named === 'object' && named !== null ? (named as { identityPublicKey?: unknown }).identityPublicKey : null;
  return checkSparkLocalSsp(key === undefined ? null : key, network, gate);
}
