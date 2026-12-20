import { parseFeature, ParseError } from '<trials>/b/gherkin-parse/reference/src/index.ts';

const word = gen.string({ min: 1, max: 6, chars: 'lower' });
const phrase = gen.map(gen.array(word, { min: 1, max: 4 }), (w) => w.join(' '));
const KW = ['Given', 'When', 'Then', 'And', 'But', '*'];
const kw = gen.of(...KW);
const tag = gen.map(word, (w) => '@' + w);

const stepG = gen.record({
  kw,
  text: phrase,
  doc: gen.optional(gen.record({ indent: gen.nat(4), lines: gen.array(gen.string({ max: 6, chars: 'alnum' }), { min: 0, max: 3 }), extra: gen.nat(3) })),
  table: gen.optional(gen.array(gen.array(word, { min: 1, max: 3 }), { min: 1, max: 3 })),
});
const stepsG = gen.array(stepG, { min: 0, max: 4 });
const scenG = gen.record({ name: phrase, tags: gen.array(tag, { min: 0, max: 2 }), steps: stepsG });
const modelG = gen.record({
  name: phrase,
  background: gen.optional(stepsG),
  scenarios: gen.array(scenG, { min: 0, max: 3 }),
  crlf: gen.bool(),
  trailingNewline: gen.bool(),
});

// Render a model to lines, remembering expected values.
function render(m) {
  const lines = [];
  const push = (l) => { lines.push(l); return lines.length; };
  const doStep = (s) => {
    const line = push(`  ${s.kw} ${s.text}`);
    let docString = null, table = null;
    if (s.doc) {
      const pad = ' '.repeat(s.doc.indent);
      push(`${pad}"""`);
      docString = [];
      for (const l of s.doc.lines) { push(pad + ' '.repeat(s.doc.extra) + l); docString.push(' '.repeat(s.doc.extra) + l); }
      push(`${pad}"""`);
    } else if (s.table) {
      table = [];
      for (const row of s.table) { push(`    | ${row.join(' | ')} |`); table.push(row.slice()); }
    }
    return { keyword: s.kw, text: s.text, line, docString, table };
  };
  const featureLine = push(`Feature: ${m.name}`);
  let background = null;
  if (m.background) { push('  Background:'); background = m.background.map(doStep); }
  const scenarios = m.scenarios.map((sc) => {
    for (const t of sc.tags) push(`  ${t}`);
    const line = push(`  Scenario: ${sc.name}`);
    return { name: sc.name, line, tags: sc.tags.slice(), steps: sc.steps.map(doStep) };
  });
  return { lines, featureLine, expected: { name: m.name, background, scenarios } };
}
const join = (lines, m) => lines.join(m.crlf ? '\r\n' : '\n') + (m.trailingNewline ? (m.crlf ? '\r\n' : '\n') : '');

const validG = gen.map(modelG, (m) => {
  const r = render(m);
  return { text: join(r.lines, m), expected: r.expected };
});

// Invalid files built from a valid model with one fault, with the line the fault is on.
const errG = gen.map(gen.tuple(modelG, gen.of('second', 'stepFirst', 'badLine', 'unclosed', 'outline', 'noFeature'), gen.nat(1000)), ([m, kind, n]) => {
  const r = render(m);
  const lines = r.lines.slice();
  const sc = m.scenarios.length;
  let err = null;
  if (kind === 'second') {
    const at = n % 2 ? 1 : lines.length; // after the Feature line, or at the end: never inside a doc string
    lines.splice(at, 0, 'Feature: again');
    err = { line: at + 1 };
  } else if (kind === 'stepFirst') {
    // a step right after the Feature line, before any Background/Scenario
    lines.splice(1, 0, '  Given early');
    err = { line: 2 };
  } else if (kind === 'badLine') {
    if (sc === 0) { lines.push('  Scenario: s'); }
    // append an unrecognised line at the end, inside the last scenario
    lines.push('  this is nonsense');
    err = { line: lines.length };
  } else if (kind === 'unclosed') {
    if (sc === 0) { lines.push('  Scenario: s'); }
    lines.push('  Given a doc');
    lines.push('  """');
    err = { line: lines.length };
    lines.push('  text');
  } else if (kind === 'outline') {
    lines.push('  Scenario Outline: out');
    err = { line: lines.length };
  } else {
    lines.shift();
    lines.unshift('  Scenario: before feature');
    err = { line: null, noFeature: true };
  }
  return { text: join(lines, m), err };
});

const input = gen.any(validG, errG);

contract('parseFeature', (c) => parseFeature(c.text), {
  file: 'src/index.ts',
  inputs: [input],
  pure: true,
  ensures: [
    { says: 'a valid file returns its feature name', when: (c) => !!c.expected,
      from: 'Feature doc: "the feature\'s name, its background and its scenarios in file order"',
      check: (r, c) => r.name === c.expected.name },
    { says: 'scenarios come back in file order with their names, lines and tags', when: (c) => !!c.expected,
      from: 'ticket: "Valid files return scenarios in order"; Scenario doc: "its name, its line, its tags"',
      check: (r, c) => JSON.stringify(r.scenarios.map((s) => [s.name, s.line, s.tags])) === JSON.stringify(c.expected.scenarios.map((s) => [s.name, s.line, s.tags])) },
    { says: 'each scenario\'s steps come back in order with keyword, text and line number', when: (c) => !!c.expected,
      from: 'Step doc: "its keyword as written, its text after the keyword and one space, and its line"',
      check: (r, c) => JSON.stringify(r.scenarios.map((s) => s.steps.map((t) => [t.keyword, t.text, t.line]))) === JSON.stringify(c.expected.scenarios.map((s) => s.steps.map((t) => [t.keyword, t.text, t.line]))) },
    { says: 'doc strings and tables are attached to their step (lines with the quotes\' indentation removed; rows trimmed)', when: (c) => !!c.expected,
      from: 'Step doc: "docString: The doc string\'s lines, with the indentation of the opening quotes removed from each; null if none"; "table: ...each row\'s cells trimmed; null if none"',
      check: (r, c) => JSON.stringify(r.scenarios.map((s) => s.steps.map((t) => [t.docString, t.table]))) === JSON.stringify(c.expected.scenarios.map((s) => s.steps.map((t) => [t.docString, t.table]))) },
    { says: 'the background steps are returned apart from the scenarios; null when there is no Background', when: (c) => !!c.expected,
      from: 'Feature doc: "The background\'s steps, not copied into the scenarios; null if there is no \\"Background:\\""',
      check: (r, c) => JSON.stringify(r.background && r.background.map((t) => [t.keyword, t.text, t.line, t.docString, t.table])) === JSON.stringify(c.expected.background && c.expected.background.map((t) => [t.keyword, t.text, t.line, t.docString, t.table])) },
  ],
  rejects: [
    { says: 'an invalid file throws a ParseError whose message includes "line <n>"', when: (c) => !!c.err,
      from: 'ParseError doc: "The message includes \\"line <n>\\""; parseFeature doc: "Throws a ParseError at the offending line"',
      check: (e, c) => e instanceof ParseError && /line \d+/.test(e.message) },
    { says: 'the error names the line where the file goes wrong', when: (c) => !!c.err && c.err.line != null,
      from: 'ticket: "Invalid files report the line of the error"; ParseError doc: "Line number where the file goes wrong, counting from 1"',
      check: (e, c) => e instanceof ParseError && e.line === c.err.line && e.message.includes(`line ${c.err.line}`) },
  ],
  unsaid: [
    { ask: 'Are blank lines and "#" comment lines allowed inside a scenario?', input: [{ text: 'Feature: f\n\n# c\n  Scenario: s\n\n  Given a\n' }] },
    { ask: 'Is an empty file, or a Feature with no scenarios, an error?', input: [{ text: '' }] },
    { ask: 'Is a scenario with no steps valid?', input: [{ text: 'Feature: f\n  Scenario: s\n' }] },
    { ask: 'Does a step\'s text keep trailing spaces?', input: [{ text: 'Feature: f\n  Scenario: s\n    Given a  \n' }] },
    { ask: 'Does a tag line with several tags on one line split into separate tags?', input: [{ text: 'Feature: f\n  @a @b\n  Scenario: s\n' }] },
    { ask: 'Are tags before the Feature line kept anywhere, or an error?', input: [{ text: '@top\nFeature: f\n' }] },
  ],
});
