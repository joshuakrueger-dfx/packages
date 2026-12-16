# Mutation runs of the Spark renewal rule

`tools/mutate.mjs` checks that the tests of `@dfx.swiss/wallet` and `@dfx.swiss/core` hold each rule of the leaf
renewal (README of the wallet, section "Renewal rule"): it applies one plausible wrong variant of a rule at a time,
runs the Spark tests, and reports whether a test fails.

`tools/mutations-b.json` lists the variants (B01 to B68), each with the rule it breaks:

- `spark-renewal.ts`: the leaf and parent checks, the kind for the timelocks, the sequences and transactions each kind
  builds, the expected hashes (B01 to B37);
- `spark-refund-tx.ts`: the initial and zero sequences, the timelock reading, the node transactions and the fee (B38 to
  B46);
- `spark-sign-context.ts` of core: the strict reading of the renew context (B47 to B56);
- `spark-device-session.ts`: which requests are renewals, the own key, the hash match, the memory of signed hashes and
  its bound (B57 to B68).

`tools/mutations-r.json` lists the variants of the bounded repeat of a renewal (R01 to R08): an unbounded repeat, the
bound off by one, a count taken after the signer answers, a count that never grows or is kept for a short memory
only, a bound read from the first hash of a request only, and a repeat of jobs signed before without rebuilding them.
B63, B64 and B66 name the same rules as before in the code of the repeat.

## Run

From the root of the repository, after `npm ci`:

```bash
node tools/mutate.mjs tools/mutations-b.json
node tools/mutate.mjs tools/mutations-r.json
```

Options: `--out <file>` writes the results as JSON, `--tree <dir>` runs in another checkout, and ids after the file run
only those mutations (`node tools/mutate.mjs tools/mutations-b.json B03 B61`). The runner first checks that the
unchanged tests pass, restores every file it changed, and takes about 15 minutes on four cores.

Expected: `killed 68 / 68` and `killed 8 / 8`, exit code 0. A mutation whose text is no longer found exactly once is reported `invalid`
and must be rewritten for the changed code; a `survived` mutation needs a test that fails on it.
