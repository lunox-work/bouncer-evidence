# rattle-anything: the 14-module run

The data behind the numbers in rattle-anything's README. Run on 2026-12-20 (UTC).

## The question

A coding agent implements a ticket and says its tests pass. rattle-anything
then writes a `requires` / `ensures` contract from what was promised about
the code (never from the code), runs 10,000 generated inputs against it, and
lists what the contract never said. How much of what is really wrong with the
code does that card show?

"Really wrong" has an answer here that nobody in the run could see: the
hidden acceptance suites in [`../archive/specs`](../archive/specs), written
on 2026-10-23 to 25 for Bouncer's first experiment.

## What was run

1. **Seven tickets**, the archive's loose-ticket specs: `status-normalize`,
   `csv-export`, `weekly-digest`, `escrow-split`, `invite-codes`,
   `gherkin-parse`, `usage-counter`.
2. **14 modules.** For each ticket, one Haiku 5.5 session and one Sonnet 5.5
   session implemented it from `ticket.md` and the skeleton (signatures and
   doc comments), with its own tests, on Bouncer's `prompts/agent-ticket.md`
   brief. All 14 reported their own tests passing. The code is in
   [`modules/`](modules).
3. **Graded** by the archive's hidden suite for that ticket
   (`tests/private`), in a fresh copy of the archive's template. 9 of the 14
   fail it.
4. **Rattled blind.** One fresh Sonnet 5.5 session per module got the skill
   ([`skill-as-measured/`](skill-as-measured)), the ticket and the skeleton
   file, and was told not to open `src/`. Its instructions are
   [`prompts/blind-contract-writer.txt`](prompts/blind-contract-writer.txt).
   The contract it wrote and the runner's report are in [`cards/`](cards).
5. **Controls.** The same on the archive's seven reference implementations,
   which pass every hidden test: [`controls/`](controls).
6. **Refereed.** For each failing module, a fresh Sonnet 5.5 session got the
   failing hidden tests with their diagnostics
   ([`failing-hidden-tests/`](failing-hidden-tests)), the card and the
   sources, and classed every difference between code and hidden test as
   `broke` (a broken clause reports it), `asked` (an `unsaid` question is
   about that same decision), `said-missed` (the sources state it and the
   card missed it) or `not-on-card`. Told to be strict:
   [`prompts/referee.txt`](prompts/referee.txt). Its answers:
   [`referee/verdicts.json`](referee/verdicts.json).

## Results

| module                  | hidden tests failing | broke | held | unsaid | failing tests explained by a question | partly | not explained | session |
| ----------------------- | -------------------: | ----: | ---: | -----: | ------------------------------------: | -----: | ------------: | ------: |
| csv-export, Haiku       |                   30 |     0 |    6 |      6 |                                    26 |      4 |             0 |    39 s |
| csv-export, Sonnet      |                   30 |     0 |    9 |      6 |                                    26 |      4 |             0 |    46 s |
| status-normalize, Haiku |                    6 |     0 |   18 |      7 |                                     6 |      0 |             0 |    37 s |
| status-normalize, Sonnet |                   6 |     0 |   18 |      8 |                                     0 |      0 |             6 |    36 s |
| gherkin-parse, Haiku    |                    1 |     0 |    8 |      6 |                                     0 |      0 |             1 |    46 s |
| gherkin-parse, Sonnet   |                    1 |     0 |    8 |      5 |                                     0 |      0 |             1 |    70 s |
| escrow-split, Sonnet    |                    3 |     0 |   15 |      6 |                                     3 |      0 |             0 |    47 s |
| invite-codes, Haiku     |                    9 |     0 |   14 |      4 |                                     2 |      0 |             7 |   202 s |
| invite-codes, Sonnet    |                    8 |     0 |   14 |      6 |                                     2 |      0 |             6 |    84 s |
| escrow-split, Haiku     |                    0 |     0 |   17 |      6 |                                       |        |               |    70 s |
| usage-counter, Haiku    |                    0 |     0 |    7 |      4 |                                       |        |               |   181 s |
| usage-counter, Sonnet   |                    0 |     0 |   11 |      1 |                                       |        |               |   188 s |
| weekly-digest, Haiku    |                    0 |     0 |   16 |      7 |                                       |        |               |    48 s |
| weekly-digest, Sonnet   |                    0 |     0 |   15 |      7 |                                       |        |               |    47 s |
| **all 14**              |               **94** | **0** |  176 |     79 |                                **65** |  **8** |        **21** | median 48 s |

`held` counts the 132 clauses the sessions wrote plus the 44 the runner adds
(does not throw on an allowed input; with `pure`, same output twice and
arguments untouched). `session` is the whole agent session, reading the skill
included; the runner's own time was 1 s or less on 8 modules, about 4 s on
2, and 15 to 83 s on the four with slow stateful scenarios.

- **0 of 132 written clauses broke** on the 14 modules, 9 of which fail
  hidden tests. Checking the stated contract found none of the nine.
- **65 of the 94 failing hidden tests (69%)** fail only on decisions an
  `unsaid` question asked about; 73 (78%) at least partly.
- **6 of the 9 failing modules** have at least one failing test explained by
  a question; for 4 of the 9 every failing test is explained or partly
  explained.

## Losses

- **21 failing tests the card does not account for.** 13 are how invite
  codes are generated (length, alphabet, a dash; one module gives up on
  redraws), which no question asked. 6 are old spellings of a status in the
  Sonnet module, where the card asked whether "in-review" is an old spelling
  and not which old spellings exist (the Haiku module's card asked the wide
  question and all 6 are explained there). 2 are a stated promise the
  contract missed: the skeleton says a step's text is what follows "the
  keyword and one space", both gherkin modules strip every space, both cards
  say `held`, because no generated step had two spaces.
- **Partly explained (8):** the csv-export tests where one more difference
  (a title with spaces at its edges, a count of 10^21 in digits) was on no
  list.
- **Controls: 3 clauses broke on 2 of the 7 reference implementations**,
  which pass every hidden test. `escrow-split`: the doc says a UAT approval
  before the hidden-test release rejects; with a bounty of 0 the reference
  records nothing and resolves "pro bono". `invite-codes` (two clauses, one
  behaviour): the ticket says codes are single-use; the reference lets the
  contributor who used a code redeem it again. In both the sentence, read to
  the letter, disagrees with the code, and the hidden suite sides with the
  code. On the 14 agent-written modules no clause was kept as broken; sessions
  dropped 4 of their own clauses in step 4 as contract mistakes (2 of them
  the same bounty-0 case).
- **Fewer than 10,000 inputs** on four modules whose scenarios used real
  timers: 350 to 896 (invite-codes, Haiku), 1,408 (invite-codes, Sonnet),
  2,944 (usage-counter, Haiku), 832 and 1,152 on two of three contracts
  (usage-counter, Sonnet).
- **Small and narrow.** 14 modules, seven tickets, TypeScript only, one run
  each, all modules and all cards by Claude models. The referee is a model
  too; its rulings are in the file to check. Two of the 94 tests were cut
  from the referee's input and take its ruling for the same difference in
  the same module (noted in `verdicts.json`).
- **The skill changed after this run.** `skill-as-measured/` is what was
  measured. The released skill adds what this run taught: ask about what the
  result looks like before asking about odd inputs, ask the wide question,
  read a quoted promise for what it implies, keep scenarios free of real
  timers, a watchdog for calls that never return, and `--surface`. Two of
  its examples come from these tickets, so a rerun on the same seven would
  not be an independent measurement.

## An earlier round

The same 14 modules and 7 references were first rattled with an earlier
draft of the skill (no `untried`, no scenario guidance). Kept as a record of
how stable the result is, not as a second measurement: 0 clauses broke on
the 9 failing modules there too, and 2 broke on modules the hidden suite
accepts (the same bounty-0 and re-redeem cases).

## Other single runs

Not part of the numbers above. One session each, with the released skill
unless said:

- **Our own test files with a planted fault** (the measured skill): a Rust
  `merge` whose doc says "Never panics" (panics at `i32::MAX`, and drops a
  nested range), a Go `ParseSize` whose doc rules out negatives (accepts
  them), a Python `split_evenly` that loses a cent, a TypeScript
  `parseDuration` that accepts input its doc says it throws on. `broke`
  found each, in 27 to 109 s.
- **`ms@2.1.3`** (Sonnet 5.5): 0 broke, 13 unsaid. One clause dropped in
  step 4 (a round trip the readme does not promise).
- **`bytes@3.1.2`** (Haiku 5.5): 2 broke, 9 unsaid; contract and report in
  [`wild/`](wild). Checked by hand: the readme says of `bytes.parse`
  "Return null upon error" and lists the units; `bytes.parse("10 megabytes")`
  returns `10` and `bytes.parse("1XB")` returns `1`, because anything the
  unit pattern does not match falls back to `parseInt`. Whether an unknown
  unit is "an error" is the maintainers' call; it has not been raised with
  them. The second (`bytes.format(0.5)` gives `"0.5B"` against "If it is a
  float, it is rounded") reads "rounded" more strictly than the readme
  clearly means, and should have been a question.

## Running it again

From a Bouncer checkout with this repository as `evidence/` (see the root
README): copy `archive/template`, put a module's `index.ts` in `src/`, the
spec's `tests/private` in `tests/private`, then `npx tsc -p tsconfig.json`
and `node --test "tests/private/**/*.test.js"`. A card runs with
`node <skill>/scripts/rattle.mjs cards/<module>/<name>.contract.mjs` after
pointing its import at that `src/index.ts` (the files import `<trials>/…`,
the scratch folder of the run).
