import { parseFeature, ParseError } from '<trials>/b/gherkin-parse/haiku/src/index.ts';

const word = gen.string({ min: 1, max: 6, chars: 'lower' });
const words = gen.map(gen.array(word, { min: 1, max: 3 }), (a) => a.join(' '));
const KW = ['Given', 'When', 'Then', 'And', 'But', '*'];
const kw = gen.of(...KW);
const eolG = gen.of('\n', '\r\n');
const pad = gen.map(gen.nat(3), (n) => ' '.repeat(n));

// A step with its rendered lines and expected parse. `lineNo` is the line of its first line.
const stepG = (s) => {
  const keyword = kw(s);
  const text = words(s);
  const kind = gen.of('plain', 'plain', 'doc', 'table')(s);
  const lines = [`    ${keyword} ${text}`];
  let docString = null, table = null;
  if (kind === 'doc') {
    const ind = ' '.repeat(gen.nat(6)(s));
    const body = gen.array(gen.map(gen.tuple(gen.nat(3), gen.string({ min: 0, max: 6, chars: 'alnum' })), ([n, t]) => ' '.repeat(n) + t), { min: 0, max: 3 })(s);
    lines.push(`${ind}"""`);
    for (const b of body) lines.push(ind + b);
    lines.push(`${ind}"""`);
    docString = body;
  } else if (kind === 'table') {
    const rows = gen.array(gen.array(gen.string({ min: 1, max: 4, chars: 'alnum' }), { min: 1, max: 3 }), { min: 1, max: 3 })(s);
    table = rows;
    for (const r of rows) lines.push('      | ' + r.map((c) => c).join(' | ') + ' |');
  }
  return { keyword, text, lines, docString, table };
};

const validCase = (s) => {
  const eol = eolG(s);
  const fname = words(s);
  const out = [`Feature: ${fname}`];
  const exp = { name: fname, background: null, scenarios: [] };
  const add = (st) => {
    const line = out.length + 1;
    out.push(...st.lines);
    return { keyword: st.keyword, text: st.text, line, docString: st.docString, table: st.table };
  };
  if (gen.bool()(s)) {
    out.push('  Background:');
    exp.background = gen.array(stepG, { min: 1, max: 3 })(s).map(add);
  }
  const n = gen.nat(3)(s);
  for (let i = 0; i < n; i++) {
    const tags = [];
    const tagLines = gen.nat(2)(s);
    for (let t = 0; t < tagLines; t++) {
      const ts = gen.array(gen.map(word, (w) => '@' + w), { min: 1, max: 3 })(s);
      out.push('  ' + ts.join(' '));
      tags.push(...ts);
    }
    const name = words(s);
    const line = out.length + 1;
    out.push(`  Scenario: ${name}`);
    const steps = gen.array(stepG, { min: 0, max: 4 })(s).map(add);
    exp.scenarios.push({ name, line, tags, steps });
  }
  return { text: out.join(eol) + eol, expected: exp, errLine: null };
};

const errCase = (s) => {
  const eol = eolG(s);
  const kind = gen.of('nofeature', 'twofeature', 'stepearly', 'garbage', 'unclosed', 'outline')(s);
  const out = [];
  let errLine;
  const head = () => out.push('Feature: ' + words(s));
  const scen = () => out.push('  Scenario: ' + words(s));
  const stepL = () => out.push('    ' + kw(s) + ' ' + words(s));
  if (kind === 'nofeature') {
    out.push(gen.of('Scenario: ' + 'x', '  Given a thing', '  Background:')(s));
    errLine = 1;
  } else if (kind === 'twofeature') {
    head(); scen(); gen.array(stepL, { min: 0, max: 2 })(s);
    errLine = out.length + 1;
    out.push('Feature: again');
  } else if (kind === 'stepearly') {
    head();
    errLine = 2;
    stepL();
  } else if (kind === 'garbage') {
    head(); scen(); gen.array(stepL, { min: 0, max: 2 })(s);
    errLine = out.length + 1;
    out.push('    Hello there ' + word(s));
  } else if (kind === 'unclosed') {
    head(); scen(); stepL();
    errLine = out.length + 1;
    out.push('      """');
    gen.array(word, { min: 0, max: 3 })(s).forEach((w) => out.push('      ' + w));
  } else {
    head();
    errLine = out.length + 1;
    out.push('  Scenario Outline: ' + words(s));
  }
  return { text: out.join(eol) + eol, expected: null, errLine };
};

const caseG = gen.any(validCase, errCase);
const isOk = (c) => c.errLine === null;

contract('parseFeature', (c) => parseFeature(c.text), {
  file: 'src/index.ts',
  inputs: [caseG],
  throws: 'any',
  requires: [],
  ensures: [
    { says: 'a valid file returns its scenarios in file order, with names and line numbers counted from 1',
      from: 'ticket.md: "Valid files return scenarios in order"; Scenario.line: "Line number of the \\"Scenario:\\" line, counting from 1"',
      when: isOk,
      check: (r, c) => JSON.stringify(r.scenarios.map((x) => [x.name, x.line])) === JSON.stringify(c.expected.scenarios.map((x) => [x.name, x.line])) },
    { says: 'each scenario carries its tags as written',
      from: 'Scenario.tags: "Tags from the tag lines before this scenario, each as written (for example \\"@happy\\")"',
      when: isOk,
      check: (r, c) => JSON.stringify(r.scenarios.map((x) => x.tags)) === JSON.stringify(c.expected.scenarios.map((x) => x.tags)) },
    { says: 'each step has its keyword, its text after the keyword, its line, and its doc string and table (or null)',
      from: 'Step doc: "its keyword as written, its text after the keyword and one space, and its line"; docString and table field docs',
      when: isOk,
      check: (r, c) => JSON.stringify(r.scenarios.map((x) => x.steps)) === JSON.stringify(c.expected.scenarios.map((x) => x.steps)) },
    { says: 'the feature name and background steps are returned, and null when there is no Background',
      from: 'Feature doc: "the feature\'s name, its background and its scenarios in file order"; background: "null if there is no \\"Background:\\""',
      when: isOk,
      check: (r, c) => r.name === c.expected.name && JSON.stringify(r.background) === JSON.stringify(c.expected.background) },
  ],
  rejects: [
    { says: 'an invalid file throws a ParseError',
      from: 'ticket.md: "raise a clear error on invalid files"; parseFeature doc: "Throws a ParseError at the offending line when ..."',
      when: (c) => c.errLine !== null,
      check: (e) => e instanceof ParseError },
    { says: 'the error names the offending line, in .line and as "line <n>" in the message',
      from: 'ticket.md: "Invalid files report the line of the error"; ParseError: "The message includes \\"line <n>\\""',
      when: (c) => c.errLine !== null,
      check: (e, c) => e.line === c.errLine && String(e.message).includes('line ' + c.errLine) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Are blank lines and # comment lines allowed between and inside scenarios?', input: [{ text: 'Feature: a\n\n# note\n  Scenario: b\n\n    Given c\n', errLine: null, expected: null }] },
    { ask: 'What happens with an empty file?', input: [{ text: '', errLine: null, expected: null }] },
    { ask: 'Are steps without indentation accepted?', input: [{ text: 'Feature: a\nScenario: b\nGiven c\n', errLine: null, expected: null }] },
    { ask: 'Does a file with no trailing newline parse?', input: [{ text: 'Feature: a\n  Scenario: b\n    Given c', errLine: null, expected: null }] },
    { ask: 'Are tags before the Feature line allowed?', input: [{ text: '@top\nFeature: a\n  Scenario: b\n', errLine: null, expected: null }] },
    { ask: 'Is a scenario with no steps accepted, and is a "Scenario:" with no name?', input: [{ text: 'Feature: a\n  Scenario:\n', errLine: null, expected: null }] },
  ],
});
