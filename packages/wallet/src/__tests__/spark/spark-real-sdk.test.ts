/**
 * Proof with the REAL Breez SDK Spark 0.28.3 (its Node build, the same Rust signer code as the web build the app
 * loads): the device signer only computes and opens no connection. Every way out of the process (fetch, WebSocket,
 * XMLHttpRequest, EventSource and sockets, which TLS and HTTPS use too) is replaced by a failing spy BEFORE the SDK is
 * loaded; the signers are created for a known-answer mnemonic and sign fixed inputs; no spy may have been called.
 *
 * The wallet's SDK types are structural copies and the build cannot see a change of the SDK's API, so the tests here
 * also compare the method lists of the device signer with the signers of the installed SDK.
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import * as net from 'net';
import { SPARK_NETWORK_NAMES, SPARK_NETWORKS } from '../../config/spark-network';
import { encodeSparkAddress } from '../../derivation/spark-keys';
import { encodeSparkJson } from '../../spark/device/spark-codec';
import { BREEZ_SIGNER_METHODS, SPARK_SIGNER_METHODS, SparkDeviceSigner } from '../../spark/device/spark-device-signer';
import { decideSignRequest } from '../../spark/device/spark-sign-policy';
import { SPARK_SSP_IDENTITY_PUBLIC_KEY } from '../../spark/device/spark-ssp';
import { SparkSdkLoader } from '../../spark/loader';
import { bytesToHex, hexToBytes, utf8ToBytes } from '../../util/bytes';
import {
  proveSparkIdentity,
  signSparkIdentityProof,
  sparkIdentitySignatureHex,
} from '../../spark/device/spark-identity-proof';
import {
  FAKE_ACCOUNT_ID,
  FAKE_CHALLENGE,
  identityChallenges,
  KAT,
  katKeys,
  katSignMessage,
  KAT_MNEMONIC,
  serverProofMessage,
} from './fake-signers';

/**
 * Known answer: the signature of the KAT vector `prf-00-1f` for the identity proof message of purpose `session`,
 * account {@link FAKE_ACCOUNT_ID} and challenge {@link FAKE_CHALLENGE}, as SDK 0.28.3 `signMessage` answers it.
 */
const KNOWN_PROOF_SIGNATURE =
  'd4e43faa09802b5ea8c18515d0a320b8aca35d7672f02ad37f275c5b7812bd7e779d48154e580409fd42c70bd55c4b1be25d8724d008e2005c4841b21fd18b25';

const GLOBALS = ['fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource'] as const;
const calls: string[] = [];
const saved: Record<string, unknown> = {};
let socketConnect: jest.SpyInstance;

/** 32 bytes of 0x07: the fixed challenge and message. */
const INPUT = new Uint8Array(32).fill(7);
/**
 * Known answer of the KAT vector `prf-00-1f` for {@link INPUT}: the compact ECDSA signature of its account-1 identity
 * key, produced by the SDK 0.28.3 (`signAuthenticationChallenge` and `signMessage` give the same signature; SDK 0.27.2
 * gave the same value).
 */
const KNOWN_SIGNATURE =
  'e8bebd75678f75308dbd43c9070f1b4bc336094616217488a29e154518a51b8347dde699f4cf7ec19ae997b1b4fc678a1b8ef01860f65a1ce0ee6dbe84a0c2e3';

/**
 * The synchronous questions of the SDK's `ExternalSparkSigner` that are no sign requests: the proxy signer of
 * wallet-api's sync service answers them itself (`supportsAdaptorV2` is new in SDK 0.28.3).
 */
const LOCAL_SPARK_METHODS = ['isRemote', 'supportsAdaptorV2'];
/** Members every handle of the SDK's bindings has; they are no signer methods. */
const BINDING_MEMBERS = ['constructor', 'free', '__destroy_into_raw'];

type SignerHandle = Record<string, (...args: unknown[]) => unknown>;
type NodeSdk = {
  defaultConfig(network: string): { sparkConfig: { sspConfig: { identityPublicKey: string } } };
  defaultExternalSigners(
    mnemonic: string,
    passphrase: null,
    network: string,
    accountNumber: number,
  ): { sparkSigner: SignerHandle; breezSigner: SignerHandle; free(): void };
};

let sdk: NodeSdk;

function methodsOf(handle: object): string[] {
  return Object.getOwnPropertyNames(Object.getPrototypeOf(handle))
    .filter((name) => !BINDING_MEMBERS.includes(name))
    .sort();
}

function noConnection(): void {
  expect(calls).toEqual([]);
  expect(socketConnect).not.toHaveBeenCalled();
}

beforeAll(async () => {
  for (const name of GLOBALS) {
    saved[name] = (globalThis as Record<string, unknown>)[name];
    (globalThis as Record<string, unknown>)[name] = () => {
      calls.push(name);
      throw new Error(`${name} must not be used by the device signer`);
    };
  }
  socketConnect = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
    calls.push('net.Socket.connect');
    throw new Error('sockets must not be used by the device signer');
  });
  jest.spyOn(console, 'log').mockImplementation(() => undefined); // the SDK announces its storage on load
  sdk = (await import('@breeztech/breez-sdk-spark/nodejs')) as unknown as NodeSdk;
});

afterAll(() => {
  for (const name of GLOBALS) (globalThis as Record<string, unknown>)[name] = saved[name];
  jest.restoreAllMocks();
});

describe('device signer with the real Breez SDK Spark', () => {
  it('pins the SSP identity of the SDK mainnet configuration', () => {
    expect(sdk.defaultConfig('mainnet').sparkConfig.sspConfig.identityPublicKey).toBe(SPARK_SSP_IDENTITY_PUBLIC_KEY);
  });

  it.each(SPARK_NETWORK_NAMES)('pins the SSP identity of the SDK %s configuration in SPARK_NETWORKS', (network) => {
    const { sdkNetwork, sspIdentityPublicKey } = SPARK_NETWORKS[network];
    expect(sdkNetwork).toBe(network);
    expect(sdk.defaultConfig(sdkNetwork).sparkConfig.sspConfig.identityPublicKey).toBe(sspIdentityPublicKey);
    noConnection();
  });

  it('derives the same account-1 identity on regtest, signs the same and opens no connection', async () => {
    const loader = new SparkSdkLoader(async () => sdk);
    const options = { enabled: true, keys: katKeys(), loader, network: 'regtest' as const, env: 'stg' as const };
    const signer = await SparkDeviceSigner.open(options);
    expect(signer.network).toBe('regtest');
    expect(signer.identityPublicKey).toBe(KAT.spark.identityPublicKey);
    // The known-answer regtest address of the fixture is the address of the identity the SDK derives on regtest.
    const identity = (await signer.call('spark', 'getIdentityPublicKey', [])) as { bytes: number[] };
    expect(encodeSparkAddress(Uint8Array.from(identity.bytes), 'regtest')).toBe(KAT.spark.regtest.address);

    const auth = await signer.call('spark', 'signAuthenticationChallenge', [INPUT]);
    expect(bytesToHex(Uint8Array.from((auth as { bytes: number[] }).bytes))).toBe(KNOWN_SIGNATURE);

    signer.close();
    noConnection();
  });

  it('opens no regtest signer in a production build: the SDK is not asked for it', async () => {
    const load = jest.fn(async () => sdk);
    const options = { enabled: true, keys: katKeys(), loader: new SparkSdkLoader(load), network: 'regtest' as const };
    await expect(SparkDeviceSigner.open({ ...options, env: 'prd' })).rejects.toMatchObject({
      code: 'network-not-allowed',
    });
    expect(load).not.toHaveBeenCalled();
    noConnection();
  });

  it('derives the account-1 identity, signs fixed inputs and opens no connection', async () => {
    const loader = new SparkSdkLoader(async () => sdk);
    const signer = await SparkDeviceSigner.open({ enabled: true, keys: katKeys(), loader });
    expect(signer.identityPublicKey).toBe(KAT.spark.identityPublicKey);

    const identity = (await signer.call('spark', 'getIdentityPublicKey', [])) as { bytes: number[] };
    expect(bytesToHex(Uint8Array.from(identity.bytes))).toBe(KAT.spark.identityPublicKey);

    const auth = await signer.call('spark', 'signAuthenticationChallenge', [INPUT]);
    const message = await signer.call('spark', 'signMessage', [INPUT]);
    expect(bytesToHex(Uint8Array.from((auth as { bytes: number[] }).bytes))).toBe(KNOWN_SIGNATURE);
    expect(bytesToHex(Uint8Array.from((message as { bytes: number[] }).bytes))).toBe(KNOWN_SIGNATURE);
    // The answer travels as plain JSON: the SDK's byte wrappers are number[] fields.
    expect(encodeSparkJson(auth)).toEqual(auth);

    signer.close();
    noConnection();
  });

  it('signs an identity proof as wallet-api verifies it: 64 bytes r || s over SHA-256, by the identity key', async () => {
    const loader = new SparkSdkLoader(async () => sdk);
    const signer = await SparkDeviceSigner.open({ enabled: true, keys: katKeys(), loader });
    const message = serverProofMessage('session', FAKE_ACCOUNT_ID, KAT.spark.identityPublicKey, FAKE_CHALLENGE);
    const bytes = utf8ToBytes(message);

    // What the real SDK 0.28.3 answers: `{ bytes: number[] }` of exactly 64 bytes, no DER, no recovery byte.
    const answer = (await signer.call('spark', 'signMessage', [bytes])) as { bytes: number[] };
    expect(Object.keys(answer)).toEqual(['bytes']);
    expect(Array.isArray(answer.bytes)).toBe(true);
    expect(answer.bytes).toHaveLength(64);

    // Known answer, verified by an implementation independent of the SDK (@noble/curves): the signature is valid
    // for SHA-256 of the UTF-8 text under the identity key, has a low s, and is the RFC 6979 signature of that key.
    const hex = sparkIdentitySignatureHex(answer, bytes, KAT.spark.identityPublicKey);
    expect(hex).toBe(KNOWN_PROOF_SIGNATURE);
    const identity = hexToBytes(KAT.spark.identityPublicKey);
    expect(secp256k1.verify(hexToBytes(hex), sha256(bytes), identity, { lowS: true })).toBe(true);
    expect(secp256k1.verify(hexToBytes(hex), sha256(utf8ToBytes(`${message}\n`)), identity)).toBe(false);
    expect(katSignMessage(bytes)).toEqual(answer);
    // What login and the session sign with, the key ring alone, are the very bytes of the real SDK signer.
    expect(Array.from(signSparkIdentityProof(katKeys(), bytes))).toEqual(answer.bytes);
    const viaKeyRing = await proveSparkIdentity({
      api: { sparkIdentityChallenge: identityChallenges() },
      accountId: FAKE_ACCOUNT_ID,
      identityPublicKey: KAT.spark.identityPublicKey,
      purpose: 'session',
      sign: (text) => signSparkIdentityProof(katKeys(), text),
    });
    expect(viaKeyRing).toEqual({ challenge: FAKE_CHALLENGE, signature: KNOWN_PROOF_SIGNATURE });

    // The whole foreground flow with the real signer gives the same proof.
    const proof = await proveSparkIdentity({
      api: { sparkIdentityChallenge: identityChallenges() },
      accountId: FAKE_ACCOUNT_ID,
      identityPublicKey: signer.identityPublicKey,
      purpose: 'session',
      sign: (text) => signer.call('spark', 'signMessage', [text]),
    });
    expect(proof).toEqual({ challenge: FAKE_CHALLENGE, signature: KNOWN_PROOF_SIGNATURE });

    signer.close();
    noConnection();
  });

  it('lists exactly the signer methods of the installed SDK', () => {
    const signers = sdk.defaultExternalSigners(KAT_MNEMONIC, null, 'mainnet', 1);
    try {
      expect(methodsOf(signers.sparkSigner)).toEqual([...SPARK_SIGNER_METHODS, ...LOCAL_SPARK_METHODS].sort());
      expect(methodsOf(signers.breezSigner)).toEqual([...BREEZ_SIGNER_METHODS].sort());
      // The SDK's own signer computes locally and knows version 2 adaptor signing.
      expect(signers.sparkSigner.isRemote()).toBe(false);
      expect(signers.sparkSigner.supportsAdaptorV2()).toBe(true);
    } finally {
      signers.free();
    }
    noConnection();
  });

  it('does not run the synchronous questions of the SDK signer as sign requests', async () => {
    const loader = new SparkSdkLoader(async () => sdk);
    const signer = await SparkDeviceSigner.open({ enabled: true, keys: katKeys(), loader });
    for (const method of LOCAL_SPARK_METHODS) {
      await expect(signer.call('spark', method, [])).rejects.toMatchObject({ code: 'spark-unknown-method' });
      expect(decideSignRequest({ job: 'session', jobRef: null, signer: 'spark', method, args: [] }, context)).toEqual({
        allow: false,
        code: 'unknown-method',
        reason: 'unknown-method',
      });
    }
    signer.close();
    noConnection();
  });

  it.each([
    ['without an adaptor', {}],
    ['with a version 1 adaptor', { adaptor: true, adaptorV2: false }],
    ['with a version 2 adaptor', { adaptor: true, adaptorV2: true }],
  ])('signs a FROST job in the form of SDK 0.28.3 %s and opens no connection', async (_label, options) => {
    const loader = new SparkSdkLoader(async () => sdk);
    const signer = await SparkDeviceSigner.open({ enabled: true, keys: katKeys(), loader });
    const identity = Array.from(hexToBytes(KAT.spark.identityPublicKey));
    const job = {
      derivation: { type: 'signingLeaf', leafId: { id: 'leaf' } },
      sighash: Array.from(INPUT),
      verifyingKey: identity,
      operatorCommitments: [],
      // Any valid public key serves as the adaptor point of this check.
      ...('adaptor' in options ? { adaptorPublicKey: identity } : {}),
      adaptorV2: 'adaptorV2' in options ? options.adaptorV2 : false,
    };
    // The same arguments pass the device's policy (`adaptorV2` is the field SDK 0.28.3 requires in every job), except
    // a version 2 adaptor signature: the real signer can make one, the policy refuses it (no flow of this stage does).
    expect(
      decideSignRequest({ job: 'claim', jobRef: null, signer: 'spark', method: 'signFrost', args: [[job]] }, context),
    ).toEqual(job.adaptorV2 ? { allow: false, code: 'policy', reason: 'adaptor-v2' } : { allow: true });

    const shares = (await signer.call('spark', 'signFrost', [[job]])) as Record<string, unknown>[];
    expect(shares).toHaveLength(1);
    expect(Object.keys(shares[0]).sort()).toEqual(['commitment', 'signatureShare']);
    expect(encodeSparkJson(shares)).toEqual(shares);

    signer.close();
    noConnection();
  });
});

const context = { receives: new Map(), sends: new Set<string>() };
