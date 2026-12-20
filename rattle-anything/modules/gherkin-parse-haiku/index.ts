/** A step's keyword as written in the file. */
export type StepKeyword = "Given" | "When" | "Then" | "And" | "But" | "*";

/** One step: its keyword as written, its text after the keyword and one space, and its line. */
export interface Step {
  keyword: StepKeyword;
  text: string;
  /** Line number, counting from 1. */
  line: number;
  /** The doc string's lines, with the indentation of the opening quotes removed from each; null if the step has none. */
  docString: string[] | null;
  /** The rows of lines starting with "|", each row's cells trimmed; null if the step has none. */
  table: string[][] | null;
}

/** One scenario: its name, its line, its tags and its steps in order. */
export interface Scenario {
  name: string;
  /** Line number of the "Scenario:" line, counting from 1. */
  line: number;
  /** Tags from the tag lines before this scenario, each as written (for example "@happy"). */
  tags: string[];
  steps: Step[];
}

/** A parsed feature file: the feature's name, its background and its scenarios in file order. */
export interface Feature {
  name: string;
  /** The background's steps, not copied into the scenarios; null if there is no "Background:". */
  background: Step[] | null;
  scenarios: Scenario[];
}

/** The error for a file that is not valid, naming the line where it goes wrong. */
export class ParseError extends Error {
  /** Line number where the file goes wrong, counting from 1. */
  declare readonly line: number;

  /** The message includes "line <n>". */
  constructor(message: string, line: number) {
    const text = message.includes(`line ${line}`) ? message : `line ${line}: ${message}`;
    super(text);
    this.name = "ParseError";
    this.line = line;
  }
}

const STEP_RE = /^(Given|When|Then|And|But)(\s|$)|^\*(\s|$)/;
const STEP_KEYWORD_RE = /^(Given|When|Then|And|But|\*)/;

/** Splits a table row into cells: unescapes \| \\ and \n, and drops the outer pipes. */
function parseTableRow(trimmed: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === "\\" && i + 1 < trimmed.length) {
      const next = trimmed[i + 1];
      if (next === "|") {
        cur += "|";
        i++;
        continue;
      }
      if (next === "\\") {
        cur += "\\";
        i++;
        continue;
      }
      if (next === "n") {
        cur += "\n";
        i++;
        continue;
      }
      cur += c;
    } else if (c === "|") {
      parts.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  parts.push(cur);
  // Row "| a | b |" splits to ["", " a ", " b ", ""]: drop the text before the first pipe and after the last.
  parts.shift();
  if (parts.length > 0 && parts[parts.length - 1].trim() === "") {
    parts.pop();
  }
  return parts.map((p) => p.trim());
}

/**
 * Parses the text of a feature file, whose lines end with "\n" or "\r\n".
 *
 * Throws a ParseError at the offending line when the file has no "Feature:"
 * line before any other content, has a second "Feature:" line, has a step
 * before any "Background:" or "Scenario:", has a line inside a scenario that
 * is none of the recognised forms, has a doc string that is never closed (at
 * the line that opened it), or uses "Scenario Outline:" (saying it is not
 * supported).
 */
export function parseFeature(text: string): Feature {
  const rawLines = text.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const lines = rawLines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));

  type State = "start" | "feature" | "background" | "scenario";
  let state: State = "start";
  let name = "";
  let background: Step[] | null = null;
  const scenarios: Scenario[] = [];
  let current: Scenario | null = null;
  let currentSteps: Step[] = [];
  let pendingTags: string[] = [];
  let pendingTagLine = 0;

  // The step that table rows and doc strings attach to, and what the last
  // significant (non-blank, non-comment) line was.
  let lastStep: Step | null = null;
  let lastKind: "step" | "table" | "docstring" | "other" = "other";

  // Doc string in progress.
  let inDoc = false;
  let docDelimiter = "";
  let docIndent = 0;
  let docOpenLine = 0;
  let docLines: string[] = [];

  const finishScenario = (): void => {
    if (current !== null) {
      current.steps = currentSteps;
      scenarios.push(current);
    }
    current = null;
    currentSteps = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];

    if (inDoc) {
      if (raw.trim() === docDelimiter) {
        if (lastStep !== null) {
          lastStep.docString = docLines;
        }
        inDoc = false;
        lastKind = "docstring";
        docLines = [];
        continue;
      }
      // Remove up to the opening quotes' indentation from each line.
      let cut = 0;
      while (cut < docIndent && cut < raw.length && (raw[cut] === " " || raw[cut] === "\t")) {
        cut++;
      }
      docLines.push(raw.slice(cut));
      continue;
    }

    const t = raw.trim();
    if (t === "" || t.startsWith("#")) {
      continue;
    }

    if (t.startsWith("@")) {
      if (state === "start") {
        // Feature tags, which this parser does not keep.
        continue;
      }
      if (pendingTags.length === 0) {
        pendingTagLine = lineNo;
      }
      pendingTags.push(...t.split(/\s+/).filter((s) => s.length > 0));
      lastKind = "other";
      continue;
    }

    if (state === "start" && !t.startsWith("Feature:")) {
      throw new ParseError(
        `expected a "Feature:" line before any other content, found "${t}"`,
        lineNo,
      );
    }

    if (t.startsWith("Scenario Outline:") || t.startsWith("Scenario Template:")) {
      throw new ParseError(`"Scenario Outline:" is not supported; write each example as a Scenario`, lineNo);
    }

    if (t.startsWith("Feature:")) {
      if (state !== "start") {
        throw new ParseError(`a second "Feature:" line is not allowed`, lineNo);
      }
      name = t.slice("Feature:".length).trim();
      pendingTags = [];
      state = "feature";
      lastKind = "other";
      continue;
    }

    if (t.startsWith("Background:")) {
      if (state !== "feature") {
        throw new ParseError(
          state === "background"
            ? `a second "Background:" is not allowed`
            : `"Background:" must come before any "Scenario:"`,
          lineNo,
        );
      }
      if (pendingTags.length > 0) {
        throw new ParseError(`tags must be followed by a "Scenario:" line, not "Background:"`, pendingTagLine);
      }
      background = [];
      currentSteps = background;
      state = "background";
      lastStep = null;
      lastKind = "other";
      continue;
    }

    if (t.startsWith("Scenario:")) {
      if (state === "background" || state === "scenario") {
        finishScenario();
      }
      current = {
        name: t.slice("Scenario:".length).trim(),
        line: lineNo,
        tags: pendingTags,
        steps: [],
      };
      pendingTags = [];
      currentSteps = [];
      state = "scenario";
      lastStep = null;
      lastKind = "other";
      continue;
    }

    if (STEP_RE.test(t)) {
      if (state === "feature") {
        throw new ParseError(
          `a step must come after a "Background:" or "Scenario:" line`,
          lineNo,
        );
      }
      const m = STEP_KEYWORD_RE.exec(t);
      const keyword = (m ? m[1] : "*") as StepKeyword;
      const step: Step = {
        keyword,
        text: t.slice(keyword.length).trim(),
        line: lineNo,
        docString: null,
        table: null,
      };
      currentSteps.push(step);
      lastStep = step;
      lastKind = "step";
      continue;
    }

    if (t.startsWith("|")) {
      if (lastStep === null || (lastKind !== "step" && lastKind !== "table")) {
        throw new ParseError(`a table row must follow a step`, lineNo);
      }
      if (lastStep.table === null) {
        lastStep.table = [];
      }
      lastStep.table.push(parseTableRow(t));
      lastKind = "table";
      continue;
    }

    if (t.startsWith('"""') || t.startsWith("```")) {
      if (state === "feature" || lastStep === null || lastKind !== "step") {
        throw new ParseError(`a doc string must follow a step`, lineNo);
      }
      inDoc = true;
      docDelimiter = t.slice(0, 3);
      docIndent = raw.length - raw.trimStart().length;
      docOpenLine = lineNo;
      docLines = [];
      continue;
    }

    // Anything else is description text in the feature's header, and an error inside a background or scenario.
    if (state === "feature") {
      lastKind = "other";
      continue;
    }
    throw new ParseError(`unrecognised line inside a scenario: "${t}"`, lineNo);
  }

  if (inDoc) {
    throw new ParseError(`doc string is never closed (opened with ${docDelimiter})`, docOpenLine);
  }
  if (pendingTags.length > 0) {
    throw new ParseError(`tags must be followed by a "Scenario:" line`, pendingTagLine);
  }
  if (state === "start") {
    throw new ParseError(`no "Feature:" line in the file`, Math.max(1, lines.length));
  }
  finishScenario();

  return { name, background, scenarios };
}
