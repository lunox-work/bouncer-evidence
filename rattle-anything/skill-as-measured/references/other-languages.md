# Go, Rust and other languages

The bundled runners cover JavaScript, TypeScript and Python. Anywhere else,
steps 1, 2, 4, 5 and 6 of the skill are the same; only step 3 changes: you
write the shaking loop as an ordinary test in that language, with what the
language already ships. Add no dependency to the person's project.

## The loop every language needs

For each function, in one throwaway test file:

1. A seeded random source (print the seed, so a run can be replayed).
2. One generator per argument. Mix three kinds on purpose: valid inputs built
   from parts, edge values (empty, zero, one, the maximum, a negative, a
   duplicate, non-ASCII text), and plain random ones.
3. 10,000 rounds. Skip an input that fails `requires`. Call the function.
   Check every `ensures`; check that every input a `rejects` clause covers
   fails the promised way; count a panic or error nobody promised as a break.
4. On the first break of a clause, keep the input, then try to make it
   smaller a few hundred times (halve numbers, drop elements, shorten
   strings) and keep the smallest that still breaks.
5. For each `unsaid`, call the function once with its input and record what
   it does today.
6. Print the card in the same shape as the bundled runners, and exit non-zero
   if anything broke:

```
rattle-anything · <function> · <file>
  requires  <says>
  ✓ held    <says>   (10,000 inputs)
  ✗ broke   <says>   (input 37)
            <function>(<smallest input>) returned <value>
            said: <the quoted promise and where it is>
  ? unsaid  <question>
            today: <function>(<input>) returns <value>
  1 broke · 1 held · 1 unsaid · 10,000 inputs · 0.3 s · seed 12345

Not a proof: 10,000 inputs tried, not all inputs.
```

## Go

A file `rattle_<name>_test.go` in the package's own folder (Go tests must
live there), using `math/rand` and `testing` only. Run it with
`go test -run TestRattle -v ./path/to/pkg`. Print the card with `t.Log` or
`fmt.Println`, and call `t.Fail()` when something broke. Recover a panic with
`defer`/`recover` inside the round so one break does not stop the run. Delete
the file afterwards unless the person said apply.

## Rust

A file `tests/rattle_<name>.rs` (an integration test, so it sees the public
API only), with a small xorshift generator written in the file: no
`proptest`, no `rand`, nothing added to `Cargo.toml`. Run it with
`cargo test --test rattle_<name> -- --nocapture`. Catch panics per round with
`std::panic::catch_unwind`. Delete the file afterwards unless the person said
apply.

## Anything else

The same loop in the language's own test tool. If the language has a
property-testing library the project **already** depends on (Hypothesis,
fast-check, proptest, jqwik, QuickCheck), use it: it shrinks better than a
hand-written loop.

## Apply

The contract comment goes above the function as in the skill's step 6. The
test file stays where it runs (`rattle_<name>_test.go`, `tests/rattle_<name>.rs`).
