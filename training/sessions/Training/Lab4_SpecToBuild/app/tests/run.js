'use strict';
// Scenario runner (SPEC §14). Usage:
//   node tests/run.js            all scenarios in the suite
//   node tests/run.js T-7 T-6    selected scenarios (by id or file-name prefix)
//   node tests/run.js --list     list scenarios
// Each scenario prints a table "check | measured | expected | PASS/FAIL". Exit code 1 on any FAIL.

const fs = require('fs');
const path = require('path');
const { Plc } = require('../lib/plc');

const dir = path.join(__dirname, 'scenarios');

class Context {
  constructor(plc, flags) {
    this.plc = plc;
    this.flags = flags;
    this.rows = [];
    this.notes = [];
  }

  /** Records one check. */
  check(check, measured, expected, pass) {
    this.rows.push({ check, measured: String(measured), expected: String(expected), pass: !!pass });
    return !!pass;
  }

  note(text) { this.notes.push(text); }

  get failed() { return this.rows.some((r) => !r.pass); }
}

function printTable(title, rows) {
  const head = ['check', 'measured', 'expected', 'result'];
  const data = rows.map((r) => [r.check, r.measured, r.expected, r.pass ? 'PASS' : 'FAIL']);
  const widths = head.map((h, i) => Math.max(h.length, ...data.map((d) => d[i].length)));
  const line = (cells) => '| ' + cells.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
  console.log(`\n${title}`);
  console.log(line(head));
  console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
  data.forEach((d) => console.log(line(d)));
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const wanted = args.filter((a) => !a.startsWith('--')).map((a) => a.toLowerCase());

  const scenarios = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()
    .map((f) => ({ file: f, ...require(path.join(dir, f)) }));

  if (flags.has('--list')) {
    scenarios.forEach((s) => console.log(`${s.id.padEnd(8)} ${s.file.padEnd(28)} ${s.title}${s.inSuite === false ? '  (not in suite)' : ''}`));
    return 0;
  }

  const selected = wanted.length === 0
    ? scenarios.filter((s) => s.inSuite !== false && !(s.needsFlag && !flags.has(s.needsFlag)))
    : scenarios.filter((s) => wanted.some((w) => s.id.toLowerCase() === w || s.file.toLowerCase().startsWith(w)));
  if (selected.length === 0) {
    console.error(`No scenario matches ${wanted.join(', ')}. Use --list.`);
    return 2;
  }

  const plc = new Plc({ autoReconnect: true });
  await plc.connect();
  const summary = [];
  try {
    for (const s of selected) {
      const ctx = new Context(plc, flags);
      const t0 = Date.now();
      try {
        await s.run(ctx);
      } catch (err) {
        ctx.check('scenario completed', `exception: ${err.message}`, 'no exception', false);
      }
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      printTable(`${s.id} ${s.title} (${secs} s)`, ctx.rows);
      ctx.notes.forEach((n) => console.log(`  note: ${n}`));
      summary.push({ id: s.id, title: s.title, pass: !ctx.failed && ctx.rows.length > 0, checks: ctx.rows.length });
    }
  } finally {
    await plc.disconnect().catch(() => {});
  }

  console.log('\nSummary');
  summary.forEach((s) => console.log(`  ${s.pass ? 'PASS' : 'FAIL'}  ${s.id.padEnd(8)} ${s.title} (${s.checks} checks)`));
  return summary.every((s) => s.pass) ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }, (err) => {
  console.error(err);
  process.exitCode = 1;
});
