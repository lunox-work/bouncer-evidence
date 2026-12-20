#!/usr/bin/env python3
"""rattle.py: shakes a function against its contract with generated inputs.

One file, standard library only. Not a proof: it tries inputs, not all inputs.

    python3 rattle.py <name_contract.py>... [--runs 10000] [--seed N] [--ms 15000] [--json out.json]

A contract file calls `contract(...)` and `gen.*`, which are already defined
when it runs (no import needed). Import the code under test as usual; the
contract file's own folder and the current folder are on sys.path.

    from pricing import apply_discount

    contract("apply_discount", apply_discount,
        file="pricing.py",
        inputs=[gen.int(0, 10_000_00), gen.int(0, 100)],      # one generator per argument
        requires=[{"says": "percent is 0 to 100", "check": lambda cents, percent: 0 <= percent <= 100}],
        ensures=[{"says": "never more than the price, never negative",
                  "from": 'docstring: "returns the discounted price in cents"',
                  # "when": lambda cents, percent: ...,   optional: the inputs this promise is about
                  "check": lambda result, cents, percent: 0 <= result <= cents}],
        rejects=[{"says": "raises ValueError for a negative price",
                  "from": 'docstring: "Raises ValueError if cents < 0"',
                  "when": lambda cents, percent: cents < 0,
                  "check": lambda error, cents, percent: isinstance(error, ValueError)}],
        raises="never",      # default; "any": the contract says nothing about raising
        pure=True,           # same input gives the same output, arguments are left alone
        mutates=False,       # True: checks get the arguments as the call left them, then `old` last
        unsaid=[{"ask": "What does a 100% discount on 0 cents return?", "input": [0, 100]}],
        # an unsaid entry may add "pick": lambda result, *args: <the part of the result that answers it>
        # pick=lambda result, *args: ...   the same, for every result this contract shows on the card
    )

Generators: gen.int(lo, hi), gen.nat(max), gen.float(min, max, finite=False),
gen.bool(), gen.string(min=0, max=24, chars="any"|"ascii"|"alnum"|"lower"|"digits"|your own),
gen.of(*values), gen.any(*gens), gen.list(g, min=0, max=12), gen.tuple(*gens),
gen.dict({"key": g}), gen.optional(g), gen.const(v), gen.map(g, f),
gen.filter(g, keep), gen.date(), gen.json(depth). A generator is a function
`(source) -> value`, so you can write your own by calling others.

Exit 0: nothing broke. 1: something broke. 2: the contract could not be run.
"""
import asyncio
import copy
import datetime
import inspect
import json
import math
import os
import random as _random
import runpy
import sys
import time


class _Overrun(Exception):
    pass


class _Skip(Exception):
    pass


class Source:
    """Every generator draws integers from one recorded stream, so a failing
    input is shrunk by shrinking the stream (after minithesis)."""

    def __init__(self, rng, prefix=()):
        self.rng = rng
        self.prefix = prefix
        self.choices = []

    def draw(self, n):
        """An integer in [0, n]. 0 is always the simplest choice."""
        n = int(n) if n > 0 else 0
        i = len(self.choices)
        if i >= 8192:
            raise _Overrun()
        if i < len(self.prefix):
            v = min(self.prefix[i], n)
        elif self.rng is None:
            v = 0
        else:
            v = _pick(self.rng, n)
        self.choices.append(v)
        return v


def _pick(rng, n):
    if n == 0:
        return 0
    r = rng.random()
    if r < 0.12:
        return 0
    if r < 0.2:
        return n
    if r < 0.4:
        return rng.randint(0, min(n, 8))
    return rng.randint(0, n)


_LOWER = list("abcdefghijklmnopqrstuvwxyz")
_ALNUM = _LOWER + list("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
_ASCII = _ALNUM + list(" -_.,:;/\\|'\"`!?@#$%^&*()[]{}<>+=~")
_ALPHABETS = {
    "digits": list("0123456789"),
    "lower": _LOWER,
    "alnum": _ALNUM,
    "ascii": _ASCII,
    "any": _ASCII + ["\n", "\t", "\r", "\0", "é", "ß", "İ", "ñ", "漢", "ع", "😀", "👨\u200d👩\u200d👧", "\u200b", "\u0301", "ﬀ", "\u00a0"],
}


def _as_gen(g):
    return g if callable(g) else (lambda s: g)


def _int_from(k, lo, hi):
    if lo > 0:
        return lo + k
    if hi < 0:
        return hi - k
    m = min(hi, -lo)
    if k <= 2 * m:
        return (k + 1) // 2 if k % 2 else -(k // 2)
    return k - m if hi > -lo else -(k - m)


class gen:
    @staticmethod
    def int(lo=-1000, hi=1000):
        if lo > hi:
            raise TypeError(f"gen.int({lo}, {hi}): need lo <= hi")
        edges = sorted({v for v in (lo, hi, lo + 1, hi - 1) if lo <= v <= hi})
        return lambda s: edges[s.draw(len(edges) - 1)] if s.draw(9) == 9 else _int_from(s.draw(hi - lo), lo, hi)

    @staticmethod
    def nat(max=1000):
        return gen.int(0, max)

    @staticmethod
    def float(min=-1e9, max=1e9, finite=False):
        lo, hi = math.ceil(builtins_max(min, -1e9)), math.floor(builtins_min(max, 1e9))
        whole = gen.int(lo, hi) if lo <= hi else (lambda s: min)
        fractions = [0, 0.5, 0.25, 0.1, 0.01, 0.001, 0.99, 1 / 3]
        odd = [-0.0, 0.1 + 0.2, 5e-324, float(2**53), 2.220446049250313e-16, 1e21, min, max]
        if not finite:
            odd += [math.nan, math.inf, -math.inf]

        def draw(s):
            kind = s.draw(9)
            if kind <= 5:
                v = whole(s) + fractions[0 if kind == 0 else s.draw(len(fractions) - 1)]
            elif kind <= 7:
                v = min + (s.draw(4294967295) / 4294967295) * (max - min)
            else:
                v = odd[s.draw(len(odd) - 1)]
            if math.isnan(v) or math.isinf(v):
                return v if not finite else 0.0
            return v if min <= v <= max else builtins_min(max, builtins_max(min, v))

        return draw

    @staticmethod
    def bool():
        return lambda s: s.draw(1) == 1

    @staticmethod
    def string(min=0, max=24, chars="any"):
        alphabet = chars if isinstance(chars, list) else _ALPHABETS.get(chars) or list(chars)

        def draw(s):
            out = []
            while len(out) < max and (len(out) < min or s.draw(6) > 0):
                out.append(alphabet[s.draw(len(alphabet) - 1)])
            return "".join(out)

        return draw

    @staticmethod
    def of(*values):
        return lambda s: values[s.draw(len(values) - 1)]

    @staticmethod
    def any(*gens):
        return lambda s: _as_gen(gens[s.draw(len(gens) - 1)])(s)

    @staticmethod
    def list(g, min=0, max=12):
        g = _as_gen(g)

        def draw(s):
            out = []
            while len(out) < max and (len(out) < min or s.draw(6) > 0):
                out.append(g(s))
            return out

        return draw

    @staticmethod
    def tuple(*gens):
        return lambda s: tuple(_as_gen(g)(s) for g in gens)

    @staticmethod
    def dict(shape):
        return lambda s: {k: _as_gen(g)(s) for k, g in shape.items()}

    @staticmethod
    def optional(g):
        return lambda s: None if s.draw(4) == 4 else _as_gen(g)(s)

    @staticmethod
    def const(v):
        return lambda s: v

    @staticmethod
    def map(g, f):
        return lambda s: f(_as_gen(g)(s))

    @staticmethod
    def filter(g, keep):
        def draw(s):
            for _ in range(25):
                v = _as_gen(g)(s)
                if keep(v):
                    return v
            raise _Skip()

        return draw

    @staticmethod
    def date(min="1970-01-01", max="2100-01-01"):
        lo = datetime.date.fromisoformat(min).toordinal()
        hi = datetime.date.fromisoformat(max).toordinal()
        days = gen.int(lo, hi)
        return lambda s: datetime.date.fromordinal(days(s))

    @staticmethod
    def json(depth=2):
        leaf = gen.any(None, gen.bool(), gen.int(), gen.string(max=8), gen.float(finite=True))
        if depth <= 0:
            return leaf

        def draw(s):
            kind = s.draw(5)
            if kind <= 3:
                return leaf(s)
            if kind == 4:
                return gen.list(gen.json(depth - 1), max=4)(s)
            keys = gen.list(gen.string(max=6, chars="alnum"), max=4)(s)
            return {k: gen.json(depth - 1)(s) for k in keys}

        return draw


builtins_min, builtins_max = min, max
_contracts = []


def contract(name, fn, *, inputs, requires=(), ensures=(), rejects=(), raises="never", pure=False, mutates=False, unsaid=(), pick=None, file=None, runs=None):
    if not callable(fn):
        raise TypeError(f'contract("{name}"): the second argument must be the function under test')
    _contracts.append(dict(name=name, fn=fn, inputs=list(inputs), requires=list(requires), ensures=list(ensures), rejects=list(rejects), raises=raises, pure=pure, mutates=mutates, unsaid=list(unsaid), pick=pick, file=file, runs=runs))


def _clone(v):
    try:
        return copy.deepcopy(v)
    except Exception:
        return v


def show(v, cap=1200):
    if isinstance(v, BaseException):
        return f"{type(v).__name__}: {v}"[:240]
    if isinstance(v, str):
        text = json.dumps(v, ensure_ascii=False)
        text = "".join(c if c.isprintable() or c == " " else f"\\u{ord(c):04x}" for c in text)
        return text if len(text) <= cap else f"{text[:cap]}… ({len(v)} chars)"
    text = repr(v)
    return text if len(text) <= cap else text[:cap] + "…"


def _same(a, b):
    if isinstance(a, float) and isinstance(b, float) and math.isnan(a) and math.isnan(b):
        return True
    return type(a) is type(b) and a == b


def _call(fn, args):
    v = fn(*args)
    if inspect.isawaitable(v):
        v = asyncio.run(_await(v))
    return v


async def _await(v):
    return await v


def _clauses(c):
    out = []
    for i, e in enumerate(c["ensures"]):
        out.append(dict(id=f"ensures-{i + 1}", kind="ensures", says=e["says"], frm=e.get("from"), d=e))
    for i, e in enumerate(c["rejects"]):
        out.append(dict(id=f"rejects-{i + 1}", kind="rejects", says=e["says"], frm=e.get("from"), d=e))
    if c["raises"] != "any":
        out.append(dict(id="raises", kind="raises", says="does not raise on an input the contract allows", frm=None))
    if c["pure"]:
        out.append(dict(id="pure-same", kind="pure", says="same input gives the same output", frm=None))
        out.append(dict(id="pure-args", kind="pure", says="leaves its arguments as given", frm=None))
    return out


def _evaluate(c, clauses, args):
    given = _clone(args)
    for r in c["requires"]:
        try:
            ok = r["check"](*given)
        except Exception:
            ok = False
        if not ok:
            return None
    failed = {}
    reached = set()  # clauses this input really put to the test
    threw, error, result = False, None, None
    try:
        result = _call(c["fn"], args)
    except Exception as e:  # noqa: BLE001
        threw, error = True, e
    seen = [*args, given] if c["mutates"] else given
    for cl in clauses:
        try:
            if cl["kind"] == "rejects":
                if not cl["d"]["when"](*given):
                    continue
                reached.add(cl["id"])
                if not threw:
                    failed[cl["id"]] = "returned instead of raising"
                elif cl["d"].get("check") and not cl["d"]["check"](error, *given):
                    failed[cl["id"]] = "raised, but not the promised error"
            elif cl["kind"] == "ensures":
                if threw or (cl["d"].get("when") and not cl["d"]["when"](*given)):
                    continue
                reached.add(cl["id"])
                if not cl["d"]["check"](result, *seen):
                    failed[cl["id"]] = ""
            elif cl["id"] == "raises":
                covered = False
                for r in c["rejects"]:
                    try:
                        covered = covered or bool(r["when"](*given))
                    except Exception:
                        pass
                reached.add(cl["id"])
                if threw and not covered:
                    failed[cl["id"]] = ""
            elif not threw:
                reached.add(cl["id"])
                if cl["id"] == "pure-args" and not all(_same(a, g) for a, g in zip(args, given)):
                    failed[cl["id"]] = f"arguments after the call: {show(list(args))}"
        except Exception as e:  # noqa: BLE001
            failed[cl["id"]] = f"the check itself raised {show(e)}"
    if c["pure"] and not threw:
        try:
            second = _call(c["fn"], _clone(given))
            if not _same(result, second):
                failed["pure-same"] = f"second call returned {show(second)}"
        except Exception as e:  # noqa: BLE001
            failed["pure-same"] = f"second call raised {show(e)}"
    return dict(failed=failed, given=given, reached=reached, outcome=("raised", error) if threw else ("returned", result))


def _generate(c, source):
    try:
        return [_as_gen(g)(source) for g in c["inputs"]]
    except (_Skip, _Overrun):
        return None


def _smaller(a, b):
    return (len(a), a) < (len(b), b)


def _shrink(c, clauses, cid, best):
    budget = [1500]

    def still(candidate):
        nonlocal best
        if budget[0] <= 0 or not _smaller(candidate, best["choices"]):
            return False
        budget[0] -= 1
        source = Source(None, candidate)
        args = _generate(c, source)
        if args is None:
            return False
        r = _evaluate(c, clauses, args)
        if r is None or cid not in r["failed"] or not _smaller(source.choices, best["choices"]):
            return False
        best = dict(choices=source.choices, **r)
        return True

    improved = True
    while improved and budget[0] > 0:
        improved = False
        k = 8
        while k >= 1:
            i = len(best["choices"]) - k
            while i >= 0:
                if i + k <= len(best["choices"]):
                    cut = best["choices"][:i] + best["choices"][i + k :]
                    if still(cut):
                        improved = True
                    elif i > 0 and cut[i - 1] > 0:
                        cut = cut[: i - 1] + [cut[i - 1] - 1] + cut[i:]
                        if still(cut):
                            improved = True
                i -= 1
            k //= 2
        i = len(best["choices"]) - 1
        while i >= 0:
            if i < len(best["choices"]) and best["choices"][i] != 0:
                def with_value(v, i=i):
                    return best["choices"][:i] + [v] + best["choices"][i + 1 :]

                if still(with_value(0)):
                    improved = True
                else:
                    lo, hi = 0, best["choices"][i]
                    while lo + 1 < hi and budget[0] > 0:
                        mid = lo + (hi - lo) // 2
                        if i < len(best["choices"]) and still(with_value(mid)):
                            hi = mid
                            improved = True
                        else:
                            lo = mid
            i -= 1
    return best


def _shake(c, runs, seed, ms):
    clauses = _clauses(c)
    rng = _random.Random(seed)
    broke = {}
    reach = {}
    cut = False
    started = time.time()
    tried = skipped = attempts = 0
    while clauses and tried < runs and attempts < runs * 20 and len(broke) < len(clauses):
        if attempts % 64 == 0 and (time.time() - started) * 1000 > ms:
            cut = True
            break
        attempts += 1
        source = Source(rng)
        args = _generate(c, source)
        r = _evaluate(c, clauses, args) if args is not None else None
        if r is None:
            skipped += 1
            continue
        tried += 1
        for cid in r["reached"]:
            reach[cid] = reach.get(cid, 0) + 1
        for cid in r["failed"]:
            if cid in broke:
                continue
            least = _shrink(c, clauses, cid, dict(choices=source.choices, **r))
            broke[cid] = dict(after=tried, given=least["given"], outcome=least["outcome"], note=least["failed"].get(cid))
    unsaid = []
    for u in c["unsaid"]:
        entry = dict(ask=u["ask"], instead=u.get("instead"))
        if isinstance(u.get("input"), (list, tuple)):
            entry["call"] = f"{c['name']}({', '.join(show(a, 160) for a in u['input'])})"
            try:
                v = _call(c["fn"], _clone(list(u["input"])))
                pick = u.get("pick") or c["pick"]
                if pick:
                    v = pick(v, *u["input"])
                entry["today"] = f"{'gives' if pick else 'returns'} {show(v, 200)}"
            except Exception as e:  # noqa: BLE001
                entry["today"] = f"raises {show(e)}"
        unsaid.append(entry)
    out = []
    for cl in clauses:
        b = broke.get(cl["id"])
        row = dict(id=cl["id"], kind=cl["kind"], says=cl["says"], **({"from": cl["frm"]} if cl["frm"] else {}))
        if b is None:
            row.update(status="held" if reach.get(cl["id"]) else "untried", inputs=reach.get(cl["id"], 0))
        else:
            call = f"{c['name']}({', '.join(show(a) for a in b['given'])})"
            verb, value = b["outcome"]
            if verb == "returned" and c["pick"]:
                try:
                    verb, value = "gave", c["pick"](value, *b["given"])
                except Exception:  # noqa: BLE001
                    pass
            row.update(status="broke", after=b["after"], counterexample=f"{call} {verb} {show(value)}", args=[show(a) for a in b["given"]])
            if b["note"]:
                row["note"] = b["note"]
        out.append(row)
    return dict(name=c["name"], file=c["file"], requires=[r["says"] for r in c["requires"]], clauses=out, unsaid=unsaid, inputs=tried, skipped=skipped, seconds=time.time() - started, cut=cut, questions_only=not clauses, seed=seed)


def _line(text):
    """Labels stay on one line, whatever a contract put in them."""
    return str(text or "").replace("\r", "\\r").replace("\n", "\\n").replace("\t", "\\t")


def card(report, color=False):
    paint = (lambda code, text: f"\x1b[{code}m{text}\x1b[0m") if color else (lambda code, text: text)
    lines = [f"rattle-anything · {report['name']}" + (f" · {report['file']}" if report["file"] else "")]
    for r in report["requires"]:
        lines.append(f"  requires  {_line(r)}")
    for cl in report["clauses"]:
        if cl["status"] == "held":
            lines.append(f"  {paint(32, '✓ held  ')}  {_line(cl['says'])}   ({cl['inputs']:,} inputs)")
        elif cl["status"] == "untried":
            lines.append(f"  {paint(33, '– untried')} {_line(cl['says'])}   (no generated input put this to the test)")
        else:
            lines.append(f"  {paint(31, '✗ broke ')}  {_line(cl['says'])}   (input {cl['after']:,})")
            lines.append(f"            {cl['counterexample']}")
            if cl.get("note"):
                lines.append(f"            {cl['note']}")
            if cl.get("from"):
                lines.append(f"            said: {_line(cl['from'])}")
    for u in report["unsaid"]:
        lines.append(f"  {paint(33, '? unsaid')}  {_line(u['ask'])}")
        if u.get("today"):
            lines.append(f"            today: {u['call']} {u['today']}")
    count = lambda s: sum(1 for cl in report["clauses"] if cl["status"] == s)  # noqa: E731
    untried = f"{count('untried')} untried · " if count("untried") else ""
    lines.append(f"  {count('broke')} broke · {count('held')} held · {untried}{len(report['unsaid'])} unsaid · {report['inputs']:,} inputs · {report['seconds']:.1f} s · seed {report['seed']}")
    if report["cut"]:
        lines.append(f"  stopped at the time limit after {report['inputs']:,} inputs: --ms 60000 gives it a minute.")
    if count("untried"):
        lines.append("  untried is not held: make the generators build inputs that reach those clauses.")
    if report["questions_only"]:
        lines.append("  no clauses here, only questions.")
    elif report["inputs"] == 0:
        lines.append("  nothing was tried: every generated input failed `requires` or a filter. Fix the generators.")
    elif report["skipped"] > report["inputs"] * 9:
        lines.append(f"  {report['skipped']:,} generated inputs failed `requires`: build valid inputs with gen.map instead of filtering.")
    return "\n".join(lines)


def main(argv):
    files, opt, i = [], {}, 0
    while i < len(argv):
        a = argv[i]
        if a in ("--runs", "--seed", "--ms"):
            i += 1
            opt[a[2:]] = int(argv[i])
        elif a in ("--only", "--json"):
            i += 1
            opt[a[2:]] = argv[i]
        elif a in ("-h", "--help"):
            print(__doc__)
            return 0
        else:
            files.append(a)
        i += 1
    if not files:
        print("usage: python3 rattle.py <name_contract.py>... [--runs 10000] [--seed N] [--ms 15000] [--only name] [--json out.json]", file=sys.stderr)
        return 2
    sys.path.insert(0, os.getcwd())
    for f in files:
        sys.path.insert(0, os.path.dirname(os.path.abspath(f)))
        try:
            runpy.run_path(f, init_globals={"contract": contract, "gen": gen, "show": show})
        except Exception:  # noqa: BLE001
            import traceback

            print(f"rattle: could not load {f}", file=sys.stderr)
            traceback.print_exc()
            return 2
    if not _contracts:
        print("rattle: no contract(...) call ran in those files", file=sys.stderr)
        return 2
    seed = opt.get("seed", int(time.time() * 1000) % 4294967296)
    reports = [_shake(c, c["runs"] or opt.get("runs", 10000), seed, opt.get("ms", 15000)) for c in _contracts if not opt.get("only") or c["name"] == opt["only"]]
    color = sys.stdout.isatty() and not os.environ.get("NO_COLOR")
    print("\n\n".join(card(r, color) for r in reports))
    if len(reports) > 1:
        every = [cl for r in reports for cl in r["clauses"]]
        count = lambda st: sum(1 for cl in every if cl["status"] == st)  # noqa: E731
        untried = f"{count('untried')} untried · " if count("untried") else ""
        print(f"\nAll {len(reports)}: {count('broke')} broke · {count('held')} held · {untried}{sum(len(r['unsaid']) for r in reports)} unsaid")
    print(f"\nNot a proof: {max(r['inputs'] for r in reports):,} inputs tried, not all inputs.")
    if opt.get("json"):
        with open(opt["json"], "w") as out:
            json.dump(reports, out, indent=2, ensure_ascii=False)
            out.write("\n")
    if any(r["inputs"] == 0 and not r["questions_only"] for r in reports):
        return 2
    return 1 if any(cl["status"] == "broke" for r in reports for cl in r["clauses"]) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
