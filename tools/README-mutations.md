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

`tools/mutations-d.json` lists the variants of the twin rule of a leaf's direct transaction (D01 to D16; README of the
wallet, "The sign context"): an outpoint checked without the value or the value without the outpoint, the txid
without the vout and the reverse, a direct transaction that spends the node transaction itself, the fee off by one
either way, taken also at or below 955 sats or not at all, a value of at most instead of exactly the twin's, the check
only in some of send, swap and claim or in none, and a renewal that skips it, or skips it for a decrement.

`tools/mutations-p.json` lists the variants of the bound of the preimages of a receive (P01 to P10; README of the
wallet, "Receiving"): an unbounded receive, the bound off by one either way or a large one, a count that never grows,
one taken after the signer answers or only for an answer with a payment hash, one that a refused request uses up, one
that every request of the receive job uses up, and one count for all receives instead of one per receive.

`tools/mutations-z.json` lists the variants of the renewal in a send before its confirmation and of the zero renewal's
live vectors (Z01 to Z10; README of the wallet, "Renewal rule"): a renewal held to the user's confirmation again, a
flag that makes any method or an unmarked `signFrost` a renewal, a session that never marks one, a renewal in a send
the device does not know or in a receive, and a zero renewal with a direct refund, with refunds on the leaf's old node
transaction, at the leaf's own refund step, or with node transactions at the initial timelock.

`tools/mutations-h.json` lists the variants of the held leaf rule (H01 to H12; README of the wallet, "Held leaf rule"):
a leaf signed away that never leaves the set, every leaf removed with it, a leaf removed by its node id or by its key
id only, the old rule that kept it as given away, the package's leaves removed before the signer signs, right after it
signed, or when the package ran out, never in a send or never for a leaf swap, removed before the swap's signer is
called, and a held leaf whose claim is not compared.

`tools/mutations-t.json` lists the variants of what a transfer binds (T01 to T14; README of the wallet, "Sending" and
"FROST rule"): a fee to a Spark address checked for Lightning instead, a fee of one sat or any fee allowed, the fee
rule only before a leaf swap or only for the package, or named after the maximum; and for the leaves of a transfer, a
node id that is never compared with the id its key is derived from, compared with the id of the new leaf or the key
id with itself, one bound leaf taken as enough, two missing ids taken as the same id, the check only in a leaf swap or
only in the package of a send, and a swap refused for it only after it used up the confirmation.

## Run

From the root of the repository, after `npm ci`:

```bash
node tools/mutate.mjs tools/mutations-b.json
node tools/mutate.mjs tools/mutations-r.json
node tools/mutate.mjs tools/mutations-d.json
node tools/mutate.mjs tools/mutations-p.json
node tools/mutate.mjs tools/mutations-z.json
node tools/mutate.mjs tools/mutations-h.json
node tools/mutate.mjs tools/mutations-t.json
```

Options: `--out <file>` writes the results as JSON, `--tree <dir>` runs in another checkout, and ids after the file run
only those mutations (`node tools/mutate.mjs tools/mutations-b.json B03 B61`). The runner first checks that the
unchanged tests pass, restores every file it changed, and takes about 15 minutes on four cores.

Expected: `killed 68 / 68`, `killed 8 / 8`, `killed 16 / 16`, `killed 10 / 10`, `killed 10 / 10`, `killed 12 / 12` and `killed 14 / 14`,
exit code 0. A mutation whose text is no longer found exactly once is reported `invalid`
and must be rewritten for the changed code; a `survived` mutation needs a test that fails on it.
