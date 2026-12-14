/**
 * `paymentConfirmation` is a required option of `BitcoinSend` and `SparkDeviceSession`: leaving it out is a type
 * error, and an app whose feature is off passes `PAYMENT_CONFIRMATION_DISABLED`.
 *
 * The tests of this package are only transpiled, so a `@ts-expect-error` in a test file would check nothing. This
 * test runs the TypeScript compiler of the package, with the options of its build (`tsconfig.build.json`), on a
 * snippet that imports the package root as an app does, and reads which lines the compiler refuses.
 */
import * as path from 'node:path';
import * as ts from 'typescript';

const PACKAGE = path.resolve(__dirname, '../..');
/** A file that does not exist on disk, next to this test, so that `../index` is the package root. */
const SNIPPET = path.join(__dirname, '__required-option-snippet__.ts');

const LINES = [
  `import type { WalletApi } from '@dfx.swiss/core';`,
  `import { BitcoinSend, PAYMENT_CONFIRMATION_DISABLED, PaymentConfirmation, SparkDeviceSession } from '../index';`,
  `import type { KeyRing, PasskeyCeremonies } from '../index';`,
  `declare const api: WalletApi;`,
  `declare const keys: KeyRing;`,
  `declare const ceremonies: PasskeyCeremonies;`,
  `const confirmation = new PaymentConfirmation({ api, ceremonies });`,
  /* 8 */ `new BitcoinSend({ api, keys });`,
  /* 9 */ `new BitcoinSend({ api, keys, paymentConfirmation: undefined });`,
  /* 10 */ `new BitcoinSend({ api, keys, paymentConfirmation: { required: async () => false } });`,
  /* 11 */ `new SparkDeviceSession({ api, enabled: true });`,
  /* 12 */ `new SparkDeviceSession({ api, enabled: true, paymentConfirmation: undefined });`,
  /* 13 */ `new SparkDeviceSession({ api, enabled: true, paymentConfirmation: null });`,
  /* 14 */ `new BitcoinSend({ api, keys, paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED });`,
  /* 15 */ `new BitcoinSend({ api, keys, paymentConfirmation: confirmation });`,
  /* 16 */ `new SparkDeviceSession({ api, enabled: true, paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED });`,
  /* 17 */ `new SparkDeviceSession({ api, enabled: true, paymentConfirmation: confirmation });`,
];

/** The lines of the snippet the compiler refuses, each with the text of its error. */
function refusedLines(): Map<number, string> {
  const configFile = path.join(PACKAGE, 'tsconfig.build.json');
  const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configFile, ts.sys.readFile).config, ts.sys, PACKAGE);
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: true,
    composite: false,
    incremental: false,
    declaration: false,
    rootDir: undefined,
    outDir: undefined,
    // As the tests resolve it: the sources of core, whether or not it is built.
    baseUrl: PACKAGE,
    paths: { '@dfx.swiss/core': ['../core/src/index.ts'] },
  };
  const host = ts.createCompilerHost(options);
  const source = LINES.join('\n');
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (file) => path.resolve(file) === SNIPPET || fileExists(file);
  host.readFile = (file) => (path.resolve(file) === SNIPPET ? source : readFile(file));
  host.getSourceFile = (file, languageVersion, ...rest) =>
    path.resolve(file) === SNIPPET
      ? ts.createSourceFile(file, source, languageVersion, true)
      : getSourceFile(file, languageVersion, ...rest);

  const program = ts.createProgram({ rootNames: [SNIPPET], options, host });
  const snippet = program.getSourceFile(SNIPPET) as ts.SourceFile;
  const refused = new Map<number, string>();
  for (const diagnostic of [...program.getSyntacticDiagnostics(snippet), ...program.getSemanticDiagnostics(snippet)]) {
    const line = snippet.getLineAndCharacterOfPosition(diagnostic.start as number).line + 1;
    refused.set(line, ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  }
  return refused;
}

describe('paymentConfirmation is required by the types of BitcoinSend and SparkDeviceSession', () => {
  let refused: Map<number, string>;

  beforeAll(() => {
    refused = refusedLines();
  }, 120_000);

  it('builds with the options of the package build, strict', () => {
    const config = ts.readConfigFile(path.join(PACKAGE, 'tsconfig.build.json'), ts.sys.readFile).config;
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, PACKAGE);
    expect(parsed.options.strict).toBe(true);
  });

  it.each([
    [8, 'BitcoinSend without the option'],
    [9, 'BitcoinSend with undefined'],
    [10, 'BitcoinSend with an object that is no payment confirmation'],
    [11, 'SparkDeviceSession without the option'],
    [12, 'SparkDeviceSession with undefined'],
    [13, 'SparkDeviceSession with null'],
  ])('refuses line %i: %s', (line) => {
    expect(refused.get(line)).toBeDefined();
    expect(LINES[line - 1]).toMatch(/^new (BitcoinSend|SparkDeviceSession)\(/);
  });

  it('names the missing option in the error', () => {
    expect(refused.get(8)).toContain('paymentConfirmation');
    expect(refused.get(11)).toContain('paymentConfirmation');
  });

  it('accepts a PaymentConfirmation and the explicit disabled instance, and nothing else is refused', () => {
    expect([...refused.keys()].sort((a, b) => a - b)).toEqual([8, 9, 10, 11, 12, 13]);
  });
});
