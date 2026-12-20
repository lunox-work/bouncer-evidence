// bytes.contract.mjs: `contract`, `gen` and `same` are globals.
// Promises come from node_modules/bytes/Readme.md and the surface (names, doc comments). Bodies not read.
import bytes from '<trials>/wild/node_modules/bytes/index.js';

const POWER = { b: 0, kb: 1, mb: 2, gb: 3, tb: 4, pb: 5 };
const UNIT_TEXT = gen.of('b', 'B', 'kb', 'KB', 'Kb', 'mb', 'MB', 'gb', 'GB', 'tb', 'TB', 'pb', 'PB');
const VALID = /^\d+(b|kb|mb|gb|tb|pb)$/i;
const DIGITS = /^\d+$/;
const BAD = new Set(['', 'KB', 'xyz', '1XB', 'kb1', 'MB MB']);

const validText = gen.map(gen.tuple(gen.nat(1000000), UNIT_TEXT), ([n, u]) => `${n}${u}`);
const digitsText = gen.map(gen.nat(10 ** 12), (n) => String(n));
const badText = gen.of('', 'KB', 'xyz', '1XB', 'kb1', 'MB MB');
const bigNat = gen.nat(10 ** 12);

const formatOpts = gen.of(
  undefined,
  { decimalPlaces: 0 },
  { decimalPlaces: 4 },
  { unitSeparator: ' ' },
  { thousandsSeparator: ',' },
  { unit: 'KB' },
  { fixedDecimals: true },
);
const formatValue = gen.any(gen.int(-(10 ** 12), 10 ** 12), gen.float({ min: 0, max: 10 ** 12, finite: true }));

contract('bytes.parse', bytes.parse, {
  file: 'node_modules/bytes/index.js',
  inputs: [gen.any(validText, digitsText, badText, bigNat)],
  ensures: [
    {
      says: 'a plain number is already bytes, so it comes back as the same number',
      from: 'Readme.md, bytes.parse: "If no unit is given, or `value` is a number, it is assumed the value is in bytes."',
      when: (v) => typeof v === 'number',
      check: (result, v) => result === v,
    },
    {
      says: 'digits with no unit are a count of bytes',
      from: 'Readme.md, bytes.parse: "If no unit is given, or `value` is a number, it is assumed the value is in bytes." and the example bytes.parse(\'1024\') // 1024',
      when: (v) => typeof v === 'string' && DIGITS.test(v),
      check: (result, v) => result === Number(v),
    },
    {
      says: 'a number followed by a unit is that many units of 1024, and the unit name ignores case',
      from: 'Readme.md, bytes.parse: "The units are in powers of two, not ten. This means 1kb = 1024b according to this parser." and "case-insensitive"',
      when: (v) => typeof v === 'string' && VALID.test(v),
      check: (result, v) => {
        const [, digits, unit] = /^(\d+)([a-z]+)$/i.exec(v);
        return result === Number(digits) * 1024 ** POWER[unit.toLowerCase()];
      },
    },
    {
      says: 'text that is not a size gives null, it does not throw',
      from: 'Readme.md, bytes.parse: "Return null upon error."',
      when: (v) => typeof v === 'string' && BAD.has(v),
      check: (result) => result === null,
    },
  ],
  pure: true,
  unsaid: [
    { ask: 'Does parse accept a space between the number and the unit, the way format writes it with unitSeparator (\'1 KB\')?', input: ['1 KB'] },
    { ask: 'What does a fraction like 1.5KB give: 1536, or something else?', input: ['1.5KB'] },
    { ask: 'Is a negative size like -1KB a valid input?', input: ['-1KB'] },
    { ask: 'Is a byte count above 2^53 (about 8 PB) exact, or does parse round it?', input: ['9007199254740993'] },
  ],
});

contract('bytes.format', bytes.format, {
  file: 'node_modules/bytes/index.js',
  inputs: [formatValue, formatOpts],
  ensures: [
    {
      says: 'a negative value keeps its minus sign',
      from: 'Readme.md, bytes.format: "If the value is negative, it is kept as such."',
      when: (v) => v < 0,
      check: (result) => typeof result === 'string' && result.startsWith('-'),
    },
    {
      says: 'a fraction of a byte is rounded, so formatting it gives what formatting the rounded whole number gives',
      from: 'Readme.md, bytes.format: "If it is a float, it is rounded."',
      when: (v) => typeof v === 'number' && !Number.isInteger(v),
      check: (result, v, opts) => result === bytes.format(Math.round(v), opts),
    },
    {
      says: 'the number has at most decimalPlaces digits after the point (2 by default)',
      from: 'Readme.md, bytes.format option decimalPlaces: "Maximum number of decimal places to include in output. Default value to `2`."',
      check: (result, v, opts) => {
        const dp = opts?.decimalPlaces ?? 2;
        const m = /\.(\d+)/.exec(result);
        return !m || m[1].length <= dp;
      },
    },
    {
      says: 'with fixedDecimals on, a value in the KB range shows exactly 2 decimals',
      from: 'Readme.md, bytes.format option fixedDecimals: "Whether to always display the maximum number of decimal places. Default value to `false`"',
      when: (v, opts) => opts?.fixedDecimals === true && !opts.unit && v >= 1024 && v < 1048576,
      check: (result) => /\.\d{2}KB$/.test(result),
    },
    {
      says: 'with unit KB, the number is the value in KB, to 2 decimals',
      from: 'Readme.md, bytes.format option unit: "The unit in which the result will be returned (B/KB/MB/GB/TB)." and decimalPlaces default 2',
      when: (v, opts) => opts?.unit === 'KB',
      check: (result, v) => result.endsWith('KB') && Math.abs(Number.parseFloat(result) - v / 1024) <= 0.005 + 1e-9,
    },
    {
      says: 'unitSeparator sits between the number and the unit, and nothing else changes',
      from: 'Readme.md, bytes.format option unitSeparator: "Separator to use between number and unit." and example bytes.format(1024, {unitSeparator: \' \'}) // \'1 KB\'',
      when: (v, opts) => opts?.unitSeparator !== undefined,
      check: (result, v, opts) => result.split(opts.unitSeparator).join('') === bytes.format(v),
    },
    {
      says: 'thousandsSeparator only adds separators, and nothing else changes',
      from: 'Readme.md, bytes.format option thousandsSeparator: "Example of values: \' \', \',\' and \'.\'..." and example bytes.format(1000, {thousandsSeparator: \' \'}) // \'1 000B\'',
      when: (v, opts) => opts?.thousandsSeparator !== undefined,
      check: (result, v, opts) => result.split(opts.thousandsSeparator).join('') === bytes.format(v),
    },
  ],
  pure: true,
  unsaid: [
    { ask: 'What does format give for NaN, or for Infinity?', input: [NaN] },
    { ask: 'Does format then parse give the same number back (format(1500), then parse)?', input: [1500] },
    { ask: 'The unit list says B to TB: what does unit "PB" give?', input: [2 ** 50, { unit: 'PB' }] },
    { ask: 'With fixedDecimals on, does a plain byte count show decimals too (1000.00B), or only KB and up?', input: [1000, { fixedDecimals: true }] },
  ],
});

contract('bytes', bytes, {
  file: 'node_modules/bytes/index.js',
  inputs: [gen.any(bigNat, validText, badText)],
  ensures: [
    {
      says: 'a number gives what format gives, and text gives what parse gives',
      from: 'Readme.md, bytes: "Default export function. Delegates to either `bytes.format` or `bytes.parse` based on the type of `value`."',
      check: (result, v) => (typeof v === 'number' ? result === bytes.format(v) : result === bytes.parse(v)),
    },
  ],
  pure: true,
  unsaid: [
    { ask: 'What does bytes give for a value that is neither a number nor text, like null?', input: [null] },
  ],
});
