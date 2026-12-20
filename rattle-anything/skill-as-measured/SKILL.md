---
name: rattle-anything
description: >-
  Use when the person says "rattle this", "rattle <file or function>", "shake
  this", asks for Rattle-style contracts (requires / ensures) on code that is
  not Rattle (TypeScript, JavaScript, Python, Go, Rust, any language), wants an
  independent check of a function an agent just wrote, or asks "does this do
  what it says?". Writes a requires / ensures contract for each function from
  what was promised about it, without reading its body, then runs thousands of
  generated inputs against the real code and reports what held, what broke
  (with the smallest input that breaks it) and what nobody ever said. It tries
  inputs; it proves nothing. Not for .rt files or AnTT proofs: those use
  Rattle's own skills.
license: MIT
compatibility: >-
  Node 22.18+ runs the bundled runner on JavaScript and TypeScript (older Node
  goes through npx tsx). Python 3.9+ runs the Python one. Nothing is installed
  into the person's project.
---

# rattle-anything

Rattle proves a function meets its contract for every input. This does the
part that works on code people already have: write the contract, then shake
the function with thousands of generated inputs until something falls out.

Say it that way. Never say verified, proved or correct. Say "held on 10,000
inputs" and "broke on this input".

The person says one thing ("rattle this") and gets one card back. Do every
step below without asking, up to the card.

## 1. Pick what to rattle

- What they named: a function, a file, a folder.
- Nothing named: the functions this session changed (`git diff`), else ask.
- Take exported functions whose inputs you can build: parsers, formatters,
  validators, calculations, state transitions, data transforms. Five at most
  per run, the ones callers reach most.
- Skip what needs a network, a database, a clock you can't pass in, or a
  screen. Name what you skipped in one line under the card.

## 2. Write the contract without reading the body

A contract copied from the code only says the code does what it does. So the
contract comes from what was **promised**, and the body stays closed.

Promises, and nothing else, come from:

- the function's name, signature and types
- its doc comment, the README, the docs
- the person's request or ticket for this code, in their words
- the names of existing tests, and how callers use the result

**If you can start a subagent**, start one. Give it those sources (paste
them; signatures only, never the body), the contract format below, and this
section. It writes the contract file and hands back its path. **If you
can't**, write the contract yourself from those sources. If the body is
already in your context (you wrote it, or read it), say so on the card's last
line: `contract: written in the same session as the code`.

Each clause has `says` (plain words a non-programmer can read) and `from`
(the promise, quoted, and where it is; the card prints it as `said:` under a
clause that broke). No quote, no clause. Then read the quote once more: does it say what your check
checks? "Status is one of four values" does not say how a status is printed.

- A promise somebody made becomes `ensures` or `rejects`.
- A limit on valid input that somebody stated becomes `requires`.
- **A question nobody answered becomes `unsaid`**, with the input that asks
  it. Empty, zero, negative, duplicate, huge, unicode, wrong order, wrong
  type, both options at once: if the sources are silent, it is `unsaid`,
  never `ensures`. Six `unsaid` at most, the ones a caller will meet first.
- The name counts as a promise only for what the word means to everyone:
  `sortByDate` returns the same items in date order.

Don't guess what the person meant. A contract with two true clauses beats one
with ten guesses: every wrong clause is a false alarm they have to read.

## 3. Shake it

`scripts/` is in this skill's folder. The contract file is scratch work: put
it in a temp folder (`mktemp -d`), outside the person's project, and import
the code by absolute path. It moves into the project only on apply (step 6).

**JavaScript, TypeScript**

```sh
node <skill>/scripts/rattle.mjs /tmp/…/name.contract.mjs
```

```js
// name.contract.mjs: `contract`, `gen` and `same` are globals.
import { parseDuration, formatDuration } from '/abs/path/src/duration.ts';

const valid = gen.map(gen.tuple(gen.nat(100000), gen.of('s', 'ms', 'm', 'h')), ([n, u]) => `${n}${u}`);
const isValid = (t) => /^\d+(ms|s|m|h)$/.test(t);

contract('parseDuration', parseDuration, {
  file: 'src/duration.ts',
  inputs: [gen.any(valid, gen.string({ max: 8 }))], // one generator per argument
  requires: [], // { says, check: (...args) => boolean }: inputs that fail are not tried
  ensures: [
    { says: 'the result is whole milliseconds, never negative',
      from: 'doc comment: "Returns a whole number of milliseconds, never negative"',
      check: (result, text) => Number.isSafeInteger(result) && result >= 0 },
    { says: 'formatting the result gives the text back',
      from: 'formatDuration doc: "formatDuration(parseDuration(x)) reads back as x"',
      check: (result, text) => !isValid(text) || formatDuration(result) === text },
  ],
  rejects: [ // inputs that must throw; check gets (error, ...args) and may be left out
    { says: 'throws RangeError unless it is digits then a unit',
      from: 'doc comment: "Throws a RangeError for anything that is not digits followed by a unit"',
      when: (text) => !isValid(text), check: (error) => error instanceof RangeError },
  ],
  pure: true, // same input gives the same output, and the arguments are left alone
  // the runner calls the code with `input` and prints what it does today;
  // add pick: (result, ...args) => the part that answers the question, when the result is long
  // (`ask` is the whole question: the card shows no other field of yours)
  unsaid: [{ ask: 'Is whitespace around the text allowed?', input: [' 5m '] }],
});
```

**Python**: the same contract as `name_contract.py`, run with
`python3 <skill>/scripts/rattle.py /tmp/…/name_contract.py`. Its format and
generators are at the top of `scripts/rattle.py`.

**Go, Rust and others**: [references/other-languages.md](references/other-languages.md).

Rules for a contract that finds things:

- **Every clause needs inputs that could break it.** If the promise is "one
  space after the keyword is dropped", generate two spaces. If it is "expires
  after 14 days", generate 14 days exactly and a millisecond either side. A
  clause no input reached prints as `untried`, which is not `held`: fix the
  generators until nothing is untried. An `ensures` clause about some inputs
  only takes `when: (...args) => boolean`, so the card counts those inputs.
- **Build valid inputs, don't filter for them.** `gen.map` over parts beats
  `gen.string()` plus `requires`: random strings almost never parse. Mix both
  with `gen.any(valid, anything)` so `rejects` gets inputs too.
- **Never restate the body in a check.** Check a property instead: a round
  trip (`parse(format(x))` equals `x`), an invariant (the total is unchanged,
  the output is sorted, lengths match), a bound (never negative, never longer
  than the input), running it twice changes nothing, or agreement with a
  slower obvious version you write in the contract. Saying **which inputs are
  bad**, from the docs, is fine and needed for `rejects`.
- **A class, a handler, anything with state or a store:** rattle a scenario.
  Write a small function in the contract file that builds a fresh object
  (with an in-memory store or a fixed clock if it needs one), runs a
  generated list of steps against it and returns what happened. That function
  is what `contract()` gets, and the list of steps is its input. Async is
  fine: the runner awaits. Catch a promised rejection inside the scenario and
  return it, so `ensures` can check what else did or did not change. Give the
  contract `pick: (result) => …` so the card shows the part that matters. The
  same trick carries expected values: generate `{ text, expected }`, and
  rattle `(c) => parse(c.text)`.
- Where the output's format is itself unsaid (quoting, date format, casing),
  generate inputs that stay clear of it (plain titles, one fixed date) for
  the clauses that are said, and ask about the format in `unsaid`.
- Two sources that disagree (the ticket says one thing, the doc comment
  another) are an `unsaid` question, not a clause.
- The runner adds clauses of its own: "does not throw on an input the
  contract allows" always, and with `pure: true` "same input gives the same
  output" and "leaves its arguments as given". So a throw that no `rejects`
  clause covers breaks the contract. If the sources say nothing about
  failure, set `throws: 'any'` and put the question in `unsaid`. An `ensures`
  check only runs when the call returned.
- `mutates: true` when the function is meant to change its argument: checks
  then get the arguments as the call left them, and `old` (as given) last.
- Generators: `gen.int(lo, hi)`, `gen.nat(max)`, `gen.float({ min, max, finite })`,
  `gen.bool()`, `gen.string({ min, max, chars })` (`chars`: `'any'` with
  unicode and control characters, `'ascii'`, `'alnum'`, `'lower'`, `'digits'`
  or your own), `gen.of(...values)`, `gen.any(...gens)`, `gen.array(g, { min, max })`,
  `gen.tuple(...gens)`, `gen.record({ key: g })`, `gen.optional(g)`,
  `gen.nullable(g)`, `gen.date()`, `gen.json(depth)`, `gen.map(g, f)`,
  `gen.filter(g, keep)`. A generator is a function `(source) => value`, so
  write your own by calling others: `(s) => { const n = gen.nat(5)(s); … }`.
- Write the contract file with your file tool, not a shell heredoc: a
  heredoc turns `\n` inside your strings into real line breaks.
- The runner prints the card. Exit 1 means something broke, which is a
  result, not an error. Exit 2 means the contract could not run: fix it and
  run again. `--seed N` replays a run, `--runs N` changes the 10,000,
  `--ms N` changes the 15 seconds each function gets (slow async scenarios
  need more), `--json file` also saves the report.

## 4. Check every `broke` before you show it

For each one, read the input and the promise again, then decide:

- **The code breaks a promise somebody made.** It stays `broke`.
- **The contract was wrong**: the promise was never made, the generator built
  an input the sources rule out, or the check had a bug. Fix the contract.
  Move a promise nobody made to `unsaid`. Run again.

Never loosen a clause that the sources do state, and never edit the code, to
get a clean card. If the code and its own documentation disagree, that is the
finding: say which one you think is wrong and why, and let the person pick.

## 5. Show the card

Print the runner's card unchanged, in a code block. Under it, in your own
words and one line each: what broke and what it means for a caller, then the
`unsaid` questions as questions. The runner's last line (`Not a proof: …`)
stays in. Then ask once what they want:

- **fix**: change the code (or the doc, if they say the doc is wrong) until
  the card is clean. The clauses stay as they are.
- **apply**: keep the contract with the code (step 6).
- answer an `unsaid`: their answer becomes an `ensures` or `rejects` clause,
  with `from: 'the owner, <date>'`. Run again.

## 6. Apply

Only when the person says apply (or asked for contracts "on" or "in" the
code). Rattle keeps the contract between the signature and the body; here it
goes in a comment right above the function, in the language's comment style:

```ts
// requires: nothing
// ensures:  the result is whole milliseconds, never negative       held, 10,000 inputs
// ensures:  formatting the result gives the text back              BROKE: parseDuration("0s")
// rejects:  throws RangeError unless it is digits then a unit      BROKE: parseDuration("0")
// unsaid:   is whitespace around the text allowed? today " 5m " returns 300000
// rattle:   contracts/duration.contract.mjs · 2026-12-22 · inputs tried, not a proof
export function parseDuration(text: string): number {
```

Then copy the contract file and the runner into `contracts/` in their
repository (the import becomes a relative path), and tell them the one line
that runs it again: `node contracts/rattle.mjs contracts/*.contract.mjs`. It
exits 1 when a clause breaks, so it works in CI as it is. Don't commit; they
do.

## What Rattle's words mean here

| Rattle                         | Here                                                        |
| ------------------------------ | ----------------------------------------------------------- |
| `requires { P }`               | `requires`: inputs outside it are not tried                 |
| `ensures { Q }`                | `ensures`: checked on every input tried                     |
| `#[never_panics]`              | the default: a throw nobody promised breaks the contract    |
| `#[total]`, no IO              | `pure: true`                                                |
| `x.old`, `x.new`               | `mutates: true`                                             |
| proved for every input         | **not here**: held on the inputs tried                      |
| "you still review the contract" | the same, which is why each clause quotes where it was said |
