import { parseFeature, ParseError } from '<trials>/b/gherkin-parse/sonnet/src/index.ts';

const word = gen.string({ min: 1, max: 6, chars: 'lower' });
const words = gen.map(gen.array(word, { min: 1, max: 3 }), (a) => a.join(' '));
const sp = (n) => ' '.repeat(n);
const KW = ['Given', 'When', 'Then', 'And', 'But', '*'];

// one random step spec
function genStep(s) {
  const kw = gen.of(...KW)(s);
  const text = words(s);
  const indent = gen.nat(4)(s);
  const kind = gen.nat(3)(s); // 0,1 none; 2 doc string; 3 table
  let doc = null, table = null;
  if (kind === 2) {
    doc = { ind: indent + gen.nat(2)(s), lines: gen.array(gen.map(gen.tuple(gen.nat(3), word), ([n, w]) => sp(n) + w), { min: 1, max: 3 })(s) };
  } else if (kind === 3) {
    const cols = 1 + gen.nat(2)(s);
    const rows = gen.array(gen.array(gen.string({ min: 1, max: 4, chars: 'alnum' }), { min: cols, max: cols }), { min: 1, max: 3 })(s);
    table = { ind: indent + gen.nat(2)(s), rows, pad: gen.nat(2)(s) };
  }
  return { kw, text, indent, doc, table };
}

// render steps; pushes lines, returns Step objects (expected)
function renderSteps(steps, lines) {
  return steps.map((st) => {
    lines.push(sp(st.indent) + st.kw + ' ' + st.text);
    const step = { keyword: st.kw, text: st.text, line: lines.length, docString: null, table: null };
    if (st.doc) {
      lines.push(sp(st.doc.ind) + '"""');
      for (const l of st.doc.lines) lines.push(sp(st.doc.ind) + l);
      lines.push(sp(st.doc.ind) + '"""');
      step.docString = st.doc.lines;
    }
    if (st.table) {
      for (const r of st.table.rows) lines.push(sp(st.table.ind) + '|' + r.map((c) => sp(st.table.pad) + c + sp(st.table.pad)).join('|') + '|');
      step.table = st.table.rows;
    }
    return step;
  });
}

const genScenario = (s) => ({
  tagLines: gen.array(gen.array(gen.map(word, (w) => '@' + w), { min: 1, max: 3 }), { max: 2 })(s),
  name: words(s),
  steps: gen.array(genStep, { min: 0, max: 4 })(s),
});

const genFile = (s) => ({
  fname: words(s),
  bg: gen.optional(gen.array(genStep, { min: 0, max: 3 }))(s) ?? null,
  scenarios: gen.array(genScenario, { max: 4 })(s),
  eol: gen.of('\n', '\r\n')(s),
  junk: gen.of(0, 0, 0, 1, 2, 3, 4, 5, 6)(s),
  junkWord: words(s),
});

function build(f) {
  const lines = ['Feature: ' + f.fname];
  const exp = { name: f.fname, background: null, scenarios: [] };
  if (f.bg) { lines.push('Background:'); exp.background = renderSteps(f.bg, lines); }
  for (const sc of f.scenarios) {
    const tags = [];
    for (const tl of sc.tagLines) { lines.push(tl.join(' ')); tags.push(...tl); }
    lines.push('Scenario: ' + sc.name);
    const line = lines.length;
    exp.scenarios.push({ name: sc.name, line, tags, steps: renderSteps(sc.steps, lines) });
  }
  return { lines, exp };
}

function scenario(f) {
  if (f.raw !== undefined) {
    let got = null, err = null;
    try { got = parseFeature(f.raw); } catch (e) { err = e; }
    return { raw: true, expectErr: null, got, err, kind: -1 };
  }
  const { lines, exp } = build(f);
  let errLine = null, msgPart = null;
  const L = lines.length;
  switch (f.junk) {
    case 1: lines.length = 0; lines.push('Scenario: ' + f.junkWord); errLine = 1; break;
    case 2: lines.push('Feature: ' + f.junkWord); errLine = L + 1; break;
    case 3: lines.length = 0; lines.push('Feature: ' + f.fname, 'Given ' + f.junkWord); errLine = 2; break;
    case 4: lines.length = 0; lines.push('Feature: ' + f.fname, 'Scenario: ' + f.fname, 'Given ' + f.junkWord, '!! ' + f.junkWord); errLine = 4; break;
    case 5: lines.push('Scenario: ' + f.junkWord, 'Given ' + f.junkWord, '"""', f.junkWord); errLine = L + 3; break;
    case 6: lines.push('Scenario Outline: ' + f.junkWord); errLine = L + 1; msgPart = 'not supported'; break;
  }
  const text = lines.join(f.eol) + f.eol;
  let got = null, err = null;
  try { got = parseFeature(text); } catch (e) { err = e; }
  return { expectErr: errLine, msgPart, exp, got, err, kind: f.junk };
}

const same_ = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const valid = (f) => f.junk === 0 && f.raw === undefined;
const hasRich = (f) => f.scenarios.some((x) => x.steps.some((t) => t.doc || t.table)) || (f.bg || []).some((t) => t.doc || t.table);

contract('parseFeature', scenario, {
  file: 'src/index.ts',
  inputs: [genFile],
  throws: 'any',
  pick: (r) => ({ got: r.got && { name: r.got.name, scenarios: r.got.scenarios.length, bg: r.got.background && r.got.background.length }, err: r.err && { line: r.err.line, msg: r.err.message } }),
  ensures: [
    { says: 'a valid file comes back as its feature name, background and scenarios (names, lines, tags, steps) in file order',
      from: 'ticket: "Valid files return scenarios in order"; Feature and Scenario doc comments',
      when: valid,
      check: (r) => r.err === null && same_(r.got, r.exp) },
    { says: 'doc strings (indentation of the opening quotes removed) and table rows (cells trimmed) are returned on their step',
      from: 'Step doc: "The doc string\'s lines, with the indentation of the opening quotes removed from each"; "The rows of lines starting with \\"|\\", each row\'s cells trimmed"',
      when: (f) => valid(f) && hasRich(f),
      check: (r) => r.err === null && same_(r.got, r.exp) },
    { says: 'background steps are kept apart from scenarios (null when there is no Background)',
      from: 'Feature doc: "The background\'s steps, not copied into the scenarios; null if there is no \\"Background:\\""',
      when: valid,
      check: (r, f) => r.err === null && same_(r.got.background, r.exp.background) && r.got.scenarios.every((x, i) => x.steps.length === f.scenarios[i].steps.length) },
    { says: 'tags from the tag lines before a scenario are returned as written',
      from: 'Scenario doc: "Tags from the tag lines before this scenario, each as written (for example \\"@happy\\")"',
      when: (f) => valid(f) && f.scenarios.some((x) => x.tagLines.length),
      check: (r) => r.err === null && same_(r.got.scenarios.map((x) => x.tags), r.exp.scenarios.map((x) => x.tags)) },
    { says: 'CRLF line endings give the same result',
      from: 'parseFeature doc: "whose lines end with \\"\\\\n\\" or \\"\\\\r\\\\n\\""',
      when: (f) => valid(f) && f.eol === '\r\n',
      check: (r) => r.err === null && same_(r.got, r.exp) },
    { says: 'an invalid file throws a ParseError naming the offending line (no Feature first, second Feature, step before any Background/Scenario, unrecognised line in a scenario, unclosed doc string at its opening line, Scenario Outline)',
      from: 'parseFeature doc: "Throws a ParseError at the offending line when the file has no \\"Feature:\\" line ..."; ticket: "Invalid files report the line of the error"',
      when: (f) => f.raw === undefined && f.junk > 0,
      check: (r) => r.err instanceof ParseError && r.err.line === r.expectErr },
    { says: 'the error message includes "line <n>"',
      from: 'ParseError doc: "The message includes \\"line <n>\\""',
      when: (f) => f.raw === undefined && f.junk > 0,
      check: (r) => r.err instanceof ParseError && r.err.message.includes('line ' + r.err.line) },
    { says: 'a Scenario Outline error says it is not supported',
      from: 'parseFeature doc: "or uses \\"Scenario Outline:\\" (saying it is not supported)"',
      when: (f) => f.raw === undefined && f.junk === 6,
      check: (r) => r.err instanceof ParseError && /not supported/i.test(r.err.message) },
  ],
  unsaid: [
    { ask: 'Are blank lines and "#" comment lines allowed (before Feature:, between steps)?', input: [{ raw: 'Feature: a\n\n# c\nScenario: b\n\nGiven x\n' }] },
    { ask: 'What does an empty file do?', input: [{ raw: '' }] },
    { ask: 'Is a missing newline at the end of the last line allowed?', input: [{ raw: 'Feature: a\nScenario: b\nGiven x' }] },
    { ask: 'Can one step have both a doc string and a table?', input: [{ raw: 'Feature: a\nScenario: b\nGiven x\n  """\n  t\n  """\n  | a |\n' }] },
    { ask: 'What does a table row with an empty cell give?', input: [{ raw: 'Feature: a\nScenario: b\nGiven x\n  | a | |\n' }] },
  ],
});
