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
    super(`${message} (line ${line})`);
    this.name = "ParseError";
    Object.defineProperty(this, "line", { value: line, enumerable: true });
  }
}

const KEYWORDS: readonly StepKeyword[] = ["Given", "When", "Then", "And", "But", "*"];

function matchStep(trimmed: string): { keyword: StepKeyword; text: string } | null {
  for (const keyword of KEYWORDS) {
    if (trimmed === keyword) return { keyword, text: "" };
    if (trimmed.startsWith(keyword + " ")) {
      return { keyword, text: trimmed.slice(keyword.length + 1).trim() };
    }
  }
  return null;
}

function splitRow(trimmed: string): string[] {
  let body = trimmed.slice(1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\" && i + 1 < body.length) {
      const n = body[i + 1];
      if (n === "|") cur += "|";
      else if (n === "n") cur += "\n";
      else if (n === "\\") cur += "\\";
      else cur += c + n;
      i++;
    } else if (c === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += c;
    }
  }
  // Text after the last pipe (no closing pipe) counts as a cell only if non-empty.
  if (cur.trim() !== "") cells.push(cur.trim());
  return cells;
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
  const lines = text.split(/\r?\n/);
  let feature: Feature | null = null;
  let current: Step[] | null = null; // steps of the open background/scenario
  let lastStep: Step | null = null;
  let pendingTags: string[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const lineNo = idx + 1;
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("@")) {
      const tags: string[] = [];
      for (const tok of trimmed.split(/\s+/)) {
        if (tok.startsWith("#")) break;
        if (!tok.startsWith("@") || tok.length < 2) {
          throw new ParseError(`Invalid tag "${tok}"`, lineNo);
        }
        tags.push(tok);
      }
      pendingTags.push(...tags);
      continue;
    }

    if (trimmed.startsWith("Feature:")) {
      if (feature) throw new ParseError("Second \"Feature:\" line", lineNo);
      feature = { name: trimmed.slice("Feature:".length).trim(), background: null, scenarios: [] };
      pendingTags = [];
      continue;
    }
    if (!feature) {
      throw new ParseError('Expected "Feature:" before any other content', lineNo);
    }

    if (/^Scenario\s+(Outline|Template)\s*:/.test(trimmed)) {
      throw new ParseError('"Scenario Outline:" is not supported', lineNo);
    }
    if (trimmed.startsWith("Scenario:")) {
      const sc: Scenario = {
        name: trimmed.slice("Scenario:".length).trim(),
        line: lineNo,
        tags: pendingTags,
        steps: [],
      };
      pendingTags = [];
      feature.scenarios.push(sc);
      current = sc.steps;
      lastStep = null;
      continue;
    }
    if (trimmed.startsWith("Background:")) {
      if (feature.background !== null || feature.scenarios.length > 0) {
        throw new ParseError('Unexpected "Background:"', lineNo);
      }
      feature.background = [];
      pendingTags = [];
      current = feature.background;
      lastStep = null;
      continue;
    }

    const step = matchStep(trimmed);
    if (step) {
      if (!current) throw new ParseError("Step before any \"Background:\" or \"Scenario:\"", lineNo);
      lastStep = { keyword: step.keyword, text: step.text, line: lineNo, docString: null, table: null };
      current.push(lastStep);
      continue;
    }

    if (!current) {
      // Free-text feature description between "Feature:" and the first section.
      continue;
    }

    if (trimmed.startsWith('"""') || trimmed.startsWith("```")) {
      if (!lastStep || lastStep.docString !== null || lastStep.table !== null) {
        throw new ParseError("Doc string without a step to attach to", lineNo);
      }
      const fence = trimmed.slice(0, 3);
      const indent = raw.length - raw.trimStart().length;
      const content: string[] = [];
      let closed = false;
      let j = idx + 1;
      for (; j < lines.length; j++) {
        if (lines[j].trim() === fence) {
          closed = true;
          break;
        }
        const l = lines[j];
        let k = 0;
        while (k < indent && k < l.length && (l[k] === " " || l[k] === "\t")) k++;
        content.push(l.slice(k));
      }
      if (!closed) throw new ParseError("Doc string is never closed", lineNo);
      lastStep.docString = content;
      idx = j;
      continue;
    }

    if (trimmed.startsWith("|")) {
      if (!lastStep || lastStep.docString !== null) {
        throw new ParseError("Table without a step to attach to", lineNo);
      }
      (lastStep.table ??= []).push(splitRow(trimmed));
      continue;
    }

    throw new ParseError(`Unrecognised line: ${trimmed}`, lineNo);
  }

  if (!feature) throw new ParseError('Missing "Feature:" line', 1);
  return feature;
}
