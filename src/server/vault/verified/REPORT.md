# VerifyScript on NoteMesh: experiment report

Branch `claude/verifyscript-experiment`, 1 January 2027. VerifyScript 0.0.24, pinned. Part of the correctness work in #76.

## Verdict

VerifyScript proved the core of NoteMesh's write guard, the code that stops an edit from damaging a note. It proved both directions: every edit the guard accepts stays inside its target, and the guard never refuses a correct edit. Those proofs found a real gap that the test suite misses. Setup took minutes, and a full check takes about 8 seconds.

It is not ready to join `main`. The package is two days old, and it cannot yet cover much of this codebase. It works on small, pure functions: no I/O, no throwing. This experiment moved the guard's logic into such functions to make it checkable.

## What was done

1. Installed `verifyscript` and `@verifyscript/core` 0.0.24 as exact-pinned dev dependencies, on this branch only. No install scripts ran. Z3 arrives as the `z3-solver` npm package (WebAssembly).
2. Moved the guard's pure logic out of `guard.ts` into `src/server/vault/verified/insertion.ts`: four functions, each with JSDoc contracts.
3. Made `guard.ts` take its verdicts from those functions, so the verified code is the code that runs. `guard.ts` itself still logs, throws and words the refusal; none of that can change a verdict.
4. Added `verify.config.ts` and a `pnpm verify` script. `vsc check` now runs over the whole project.
5. Tested the tool: ten deliberate bugs, the Stryker survivors, `--review`, `--clause-coverage`, `suggest --loops` and `--gen-tests`.

**Not done:** the setup page suggests saving the project's AI "skill" file into the repository's agent instructions. I read it (it is benign and sensible), but I did not save it, because that changes how assistants behave in this repository. That is your decision.

## What is proved

All 23 proof clauses are proved, in about 6 seconds for the file and 8 seconds for the whole project.

| Function | Guarantee, in plain words | Review |
| --- | --- | --- |
| `commonPrefix` | Returns how many leading lines match, and that count is maximal. | exact |
| `commonSuffix` | The same for trailing lines. | exact |
| `outsideUnchanged` | Returns `true` **exactly** when every line outside the target is present and unchanged. | exact |
| `insertionPoint` | **Sound:** a returned position means `after` is `before` with one block inserted there, inside the allowed range. **Complete:** it refuses only when no position in range explains the change. | loose, in the refusal code only |

The remaining looseness in `insertionPoint` is whether a refusal reads "existing text would change" or "outside its target". Both are refusals; only the wording differs.

The preconditions, and who guarantees them:
- `before.length <= after.length` for the prefix and suffix functions: guaranteed by `insertionPoint`, the only caller.
- `0 <= lo <= hi <= before.length` for `insertionPoint`: every caller passes a section end, a block end or the line under a heading. `guard.ts` also checks it at run time, and falls back to the tested path if it does not hold.
- `0 <= start <= end <= before.length` for `outsideUnchanged`: true by construction at the one call site.

## Did it catch bugs?

**Ten deliberate bugs, all caught.** Each came with a concrete input.

| Bug injected | How it was caught |
| --- | --- |
| `commonPrefix` returns one too many | postcondition `shared` |
| `commonPrefix` reads one past the end | array index out of bounds |
| `commonSuffix` compares the wrong line | array index out of bounds |
| `insertionPoint`: `kMin` off by one | postcondition `complete` |
| `insertionPoint`: upper bound not checked | postcondition `placed` |
| `insertionPoint`: picks the wrong end of the window | postcondition `placed` |
| `insertionPoint`: refuses an exact fit | postcondition `complete` |
| `outsideUnchanged`: bottom check starts one late | loop invariant fails on entry |
| `outsideUnchanged`: offset off by one | array index out of bounds |
| `outsideUnchanged`: length check dropped | array index out of bounds |

**The contract matters as much as the checker.** My first contracts stated soundness only. With those, the bug "refuses an exact fit" **passed as fully verified**, even though the guard would then refuse a correct edit. `--review` flagged those contracts as "loose"; for `outsideUnchanged` it reported that "return false is allowed". Adding the completeness clauses closed the gap.

**Proof against tests, on the same code.** Stryker scores the existing test suite at 89.6% on this module, with 8 surviving mutants. I ran five of those survivors through VerifyScript:
- 4 were caught. The important one, "`k` always equals `lo`", would let the guard **accept an insertion that lands outside its target**: for example, appended text placed past the end of the section it was meant for. The tests miss it; the proof rejects it.
- 1 (`lo >= kMin`) is a true equivalent mutant: it returns the same value in every case, and the proof correctly accepts it.
- The other three survivors are further one-past-the-end loop bounds. JavaScript returns `undefined` there, so the tests see no difference; VerifyScript treats any out-of-bounds read as an error.

## Friction and limits

- **Writing loop invariants is the real work.** Without them, nothing with a loop verified. Its first errors ("unsafe integer arithmetic" at `i = -2^53`) meant only that the invariants did not bound `i`. `vsc suggest --loops` could not infer the quantified invariants; after 37 seconds it reported "Could not verify the proposed loop annotations together".
- **Counterexamples can look strange.** They are marked "may be abstract" and contain values such as `after.length = 4294956845` or the string `"\uffff"`. They point at the right problem, but need interpretation.
- **`--gen-tests` wrote nothing, and said nothing**, for these array counterexamples, in either output location. The cause is unknown.
- **It cannot speak about throwing.** A contract describes normal returns only. The guard therefore had to be split into a pure core, which is verified, and a shell that throws and logs, which is not.
- **Whole-note text is not covered.** Appending to a whole note compares characters, not lines. Reusing the proof would mean splitting a note of up to 10 MB into one-character strings, so that path keeps its tested implementation.
- **The trust boundary is reported honestly.** The tool warns that code without contracts, here `guard.ts`, calls functions that have preconditions, "where nothing checks it".
- **Maturity.** Version 0.0.24; the first npm release was on 29 December 2026, with eight releases in two days. The skill advises pinning the CLI "for reproducible builds", but its own GitHub Action example uses `version: latest`.
- **Cost.** About 69 MB of development dependencies: Z3 as WebAssembly (40 MB) and a second TypeScript (6.0, 24 MB, beside the project's 5.9). Nothing reaches the production image.

## Recommendations

1. **Now, on `main`:** add a unit test for the gap the proof found, an insertion that is valid overall but lands outside its target. Today's `guard.ts` on `main` has the same logic and the same untested case.
2. **Keep this branch** as the reference implementation.
3. **Revisit in 2 to 4 weeks**, once the release pace settles. If it still looks good, merge the pure core and its contracts, pin the version, and run `vsc check --require-core` in CI as step 6 of #76.
4. **Next candidates for proof:** the blank-line tidy, the section and block extents in `sections.ts`, and the task-toggle check. All are pure array logic.

## For a video

**Angle.** "I asked an AI to prove my code correct. The proof found a bug my tests missed, and then showed that my own contract was lying." It is honest, concrete and surprising, and it works without a maths background.

**Possible titles:**
- "Proving TypeScript correct with Z3, no new language"
- "My tests scored 90%. The proof found what they missed."
- "Formal verification for normal TypeScript: VerifyScript, hands on"

**Outline, about 12 to 15 minutes:**
1. **Hook (30 s).** NoteMesh edits real Obsidian vaults through AI assistants, so "don't wreck my notes" is the requirement. Show the write guard.
2. **The idea (1 min).** Tests try examples; property tests try thousands; a proof covers every input. Dafny would need a new language. VerifyScript uses JSDoc comments in normal TypeScript.
3. **Setup (1 min).** `npm install`, config, the first check on the `pageCount` example: one verified, one counterexample.
4. **First real run (2 min).** 0 verified. "Unsafe integer arithmetic at `i = -2^53`". Explain loop invariants with a whiteboard, add the range bounds, and get 4 verified.
5. **The twist (2 min).** `--review` says "loose": a function that refuses everything would pass. Show the soundness-only contract blessing the "refuses an exact fit" bug. Add the completeness clauses; now the checker proves a nested quantifier.
6. **Breaking it on purpose (2 min).** Ten injected bugs, ten catches. Show two counterexamples and read them.
7. **Proof against tests (2 min).** Stryker at 89.6%; four survivors caught by the proof, including "insertion outside the target". The equivalent mutant is correctly left alone.
8. **Limits (1.5 min).** No throwing, the invariants are on you, the text path, abstract counterexamples, a two-day-old package.
9. **Takeaways (1 min).** Pure core and thin shell; contracts state what callers need; review for looseness; keep the property tests for what a contract cannot say.

**Visuals:** the before-and-after contract, the terminal output for the 10/10 run, and a diagram of the pure core inside the guard shell.

**Caveats to say on camera:** "verified" means within the tool's model, not "bug-free", in the skill's own words. The package is brand new. Say which code is proved and which is only tested.
