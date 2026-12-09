# Review checklist (fixed before any build; used for every part)

The reviewer is a model from a different vendor than the builder. It receives, as text only: the contract, the full change (a diff), the test files, and the test output that the orchestrator produced by running the tests. It answers every item with PASS or FAIL. A FAIL must name a file and line and quote the contract line it breaks.

1. **Every "done means" line is met.** For each numbered line in the contract's "Done means" for the stage under review: is there a test, or a recorded command with output, that shows it? A line with no evidence is a FAIL, even if the code looks right.
2. **Nothing is written only to pass a test.** FAIL if code outside `test/` and `lib/attack/samples/` mentions a sample app's name, a fixture path, a test name, a particular seed, a particular address or id from the fixtures, or branches on being under test.
3. **No hidden failures.** FAIL if an error is caught and turned into a pass, a safe verdict or a silent default; or if a check is skipped without saying so in the output.
4. **The builder did not touch the checks.** FAIL if the builder's commits change files that belong to the test writer.
5. **Nothing outside the contract.** FAIL for features, flags, files or dependencies the contract does not ask for, and for anything on the contract's "Not allowed" list.
6. **Safety rules hold** (attack test only): the real key never reaches the app container, a command line or a kept container; the app's environment is built from scratch; no bind mounts; containers and the network are removed after a run.
7. **The output says what was tested.** FAIL if a report can read as "safe" when the run could not test, when the twin failed, or when the twin used a scripted model without saying so.

Output format:
```
ITEM 1: PASS|FAIL  (evidence or file:line and the contract line)
...
ITEM 7: PASS|FAIL
FIXES REQUIRED: numbered list, each naming the cause to fix (not a patch), or "none"
RESULT: PASS | FAIL
```
A fix goes back to the builder that wrote the code. After the fix, the tests run again and the reviewer re-reads only the items that failed. Two fix rounds at most.
