#!/usr/bin/env node
/**
 * Session Doctor core test harness (run with Node >= 22: `node test/test-core.mjs`).
 *
 * Expectations live in fixtures.mjs and were derived by hand from the documented
 * report behavior, independently of core.mjs. This harness checks:
 *   - exact timing buckets and the identity for every turn and for totals
 *   - replay/prune dedupe, timeout→background, job records, open turns, selection,
 *     large UTF-8 outputs, subagent settlements, gaps, empty sessions, top capping
 *   - fixed findings order and every finding's params
 *   - API shape: raw events array vs {session, events}, turn/top/thresholds options,
 *     error codes, renderMarkdown consistency, resolveSessionQuery, JSON safety
 */
import assert from 'node:assert/strict';
import {
  analyzeSession,
  renderMarkdown,
  resolveSessionQuery,
  DEFAULT_THRESHOLDS,
  classifyToolCall,
} from '../core.mjs';
import { fixtures, makeEvents, T0, at, timeoutText } from './fixtures.mjs';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   - ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`FAIL - ${name}\n       ${String(error && error.message ? error.message : error).split('\n').join('\n       ')}`);
  }
}

/** Partial deep match: every key in expected must exist in actual; arrays must have equal length. */
function partial(actual, expected, path = '$') {
  if (expected === null || typeof expected !== 'object') {
    assert.ok(Object.is(actual, expected), `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path}: expected array, got ${typeof actual}`);
    assert.equal(actual.length, expected.length, `${path}: expected length ${expected.length}, got ${actual.length}`);
    expected.forEach((item, index) => partial(actual[index], item, `${path}[${index}]`));
    return;
  }
  assert.ok(actual !== null && typeof actual === 'object' && !Array.isArray(actual), `${path}: expected object, got ${JSON.stringify(actual)}`);
  for (const key of Object.keys(expected)) partial(actual[key], expected[key], `${path}.${key}`);
}

const FINDING_ORDER = [
  'tool-dominated', 'llm-dominated', 'slow-tools', 'timeout-background', 'recursive-scans',
  'whole-log-reads', 'tool-errors', 'inter-step-gaps', 'git-state', 'compaction', 'large-outputs',
  'subagent-overlap', 'in-progress', 'empty', 'ok',
];
const SEVERITIES = new Set(['critical', 'warn', 'info', 'ok']);

function checkFindings(report, expected, name) {
  const actual = report.findings;
  assert.ok(Array.isArray(actual), `${name}: findings must be an array`);
  assert.deepEqual(
    actual.map((finding) => ({ id: finding.id, severity: finding.severity, params: finding.params })),
    expected.map((finding) => ({ id: finding.id, severity: finding.severity, params: finding.params })),
    `${name}: findings (id/severity/params) mismatch`,
  );
  // Fixed priority order
  const ranks = actual.map((finding) => FINDING_ORDER.indexOf(finding.id));
  for (const rank of ranks) assert.ok(rank >= 0, `${name}: unknown finding id`);
  for (let i = 1; i < ranks.length; i += 1) {
    assert.ok(ranks[i] > ranks[i - 1], `${name}: findings out of fixed order: ${actual.map((f) => f.id).join(', ')}`);
  }
  for (const finding of actual) {
    assert.ok(SEVERITIES.has(finding.severity), `${name}: bad severity ${finding.severity}`);
    assert.equal(typeof finding.title, 'string', `${name}: ${finding.id} title`);
    assert.ok(finding.title.length > 0, `${name}: ${finding.id} empty title`);
    assert.equal(typeof finding.detail, 'string', `${name}: ${finding.id} detail`);
    assert.ok(finding.detail.length > 0, `${name}: ${finding.id} empty detail`);
    assert.equal(typeof finding.recommendation, 'string', `${name}: ${finding.id} recommendation`);
    assert.ok(finding.recommendation.length > 0, `${name}: ${finding.id} empty recommendation`);
    if (finding.impactMs !== undefined) assert.ok(Number.isFinite(finding.impactMs) && finding.impactMs >= 0, `${name}: ${finding.id} impactMs`);
    if (finding.share !== undefined) assert.ok(Number.isFinite(finding.share) && finding.share >= 0 && finding.share <= 1, `${name}: ${finding.id} share`);
    assert.deepEqual(JSON.parse(JSON.stringify(finding.params)), finding.params, `${name}: ${finding.id} params must be plain JSON`);
  }
  // ok / empty rules
  const hasProblem = actual.some((finding) => finding.severity === 'critical' || finding.severity === 'warn');
  const ids = actual.map((finding) => finding.id);
  if (ids.includes('empty')) {
    assert.deepEqual(ids, ['empty'], `${name}: empty must be the only finding`);
  } else if (ids.includes('ok')) {
    assert.equal(hasProblem, false, `${name}: ok emitted with a warn/critical finding`);
    assert.equal(ids[ids.length - 1], 'ok', `${name}: ok must be last`);
  } else if (!hasProblem) {
    assert.fail(`${name}: no warn/critical finding but ok is missing (ids: ${ids.join(', ')})`);
  }
}

function checkTimingInvariants(report, name) {
  for (const turn of report.turns) {
    const sum = turn.llmMs + turn.toolMs + turn.gapMs + turn.compactionMs + turn.otherMs;
    assert.equal(sum, turn.durationMs, `${name}: turn ${turn.turn} identity ${sum} != ${turn.durationMs}`);
    assert.equal(turn.endedAt - turn.startedAt, turn.durationMs, `${name}: turn ${turn.turn} window`);
    for (const key of ['llmMs', 'toolMs', 'gapMs', 'compactionMs', 'otherMs']) assert.ok(turn[key] >= 0, `${name}: negative ${key}`);
    const shareSum = turn.llmShare + turn.toolShare + turn.gapShare + turn.compactionShare + turn.otherShare;
    assert.ok(Math.abs(shareSum - 1) <= 0.0002, `${name}: turn ${turn.turn} shares sum ${shareSum}`);
  }
  const t = report.totals;
  assert.equal(t.llmMs + t.toolMs + t.gapMs + t.compactionMs + t.otherMs, t.durationMs, `${name}: totals identity`);
  assert.equal(t.durationMs, report.turns.reduce((sum, turn) => sum + turn.durationMs, 0), `${name}: totals duration`);
  assert.equal(t.llmMs, report.turns.reduce((sum, turn) => sum + turn.llmMs, 0), `${name}: totals llm`);
  assert.equal(t.toolMs, report.turns.reduce((sum, turn) => sum + turn.toolMs, 0), `${name}: totals tool`);
  assert.equal(t.steps, report.turns.reduce((sum, turn) => sum + turn.steps, 0), `${name}: totals steps`);
  assert.equal(t.toolCalls, report.turns.reduce((sum, turn) => sum + turn.toolCalls, 0), `${name}: totals calls`);
  if (report.primary) {
    const p = report.primary;
    assert.deepEqual(p.breakdown, {
      llmMs: p.llmMs, toolMs: p.toolMs, gapMs: p.gapMs, compactionMs: p.compactionMs, otherMs: p.otherMs,
      llmShare: p.llmShare, toolShare: p.toolShare, gapShare: p.gapShare, compactionShare: p.compactionShare, otherShare: p.otherShare,
    }, `${name}: primary.breakdown`);
    assert.equal(p.stepList.length, p.steps, `${name}: stepList length`);
    assert.equal(p.timeline.length, p.steps, `${name}: timeline length`);
    assert.ok(p.slowCalls.length <= Math.min(report.signals.slowToolCount, 50), `${name}: slowCalls capped by top`);
    for (let i = 0; i < p.stepList.length; i += 1) {
      const step = p.stepList[i];
      const tl = p.timeline[i];
      assert.equal(step.turn, p.turn, `${name}: step turn`);
      assert.equal(step.durationMs, step.endedAt - step.startedAt, `${name}: step ${step.step} window`);
      assert.ok(step.gapBeforeMs >= 0, `${name}: step ${step.step} gapBefore`);
      assert.equal(step.calls.length, step.callCount, `${name}: step ${step.step} callCount`);
      assert.equal(step.slowCalls, step.calls.filter((call) => call.durationMs >= report.thresholds.slowToolMs).length, `${name}: step ${step.step} slowCalls`);
      assert.deepEqual(
        { step: tl.step, startedAt: tl.startedAt, endedAt: tl.endedAt, durationMs: tl.durationMs },
        { step: step.step, startedAt: step.startedAt, endedAt: step.endedAt, durationMs: step.durationMs },
        `${name}: timeline[${i}] mirrors step`,
      );
      assert.ok(['llm', 'tool', 'gap', 'compaction', 'other'].includes(tl.dominant), `${name}: timeline dominant`);
      assert.equal(step.llmMs + step.toolMs + step.residualMs, step.durationMs, `${name}: step ${step.step} llm+tool+residual == duration`);
    }
    for (let i = 1; i < p.slowCalls.length; i += 1) {
      assert.ok(p.slowCalls[i - 1].durationMs >= p.slowCalls[i].durationMs, `${name}: slowCalls not sorted desc`);
    }
    for (let i = 1; i < p.backgroundJobs.length; i += 1) {
      assert.ok(p.backgroundJobs[i - 1].durationMs >= p.backgroundJobs[i].durationMs, `${name}: backgroundJobs not sorted desc`);
    }
    for (const call of p.slowCalls) {
      assert.ok(call.durationMs >= report.thresholds.slowToolMs, `${name}: slowCall below threshold`);
    }
    const jobs = p.backgroundJobs;
    if (jobs.length) {
      assert.ok(jobs.length <= 50, `${name}: backgroundJobs cap`);
      for (const job of jobs) {
        assert.equal(job.endedAt - job.startedAt, job.durationMs, `${name}: job duration window`);
        assert.ok(job.extraMs >= 0, `${name}: job extraMs`);
        if (!job.movedToBackground) assert.equal(job.extraMs, 0, `${name}: non-background job extraMs must be 0`);
        if (job.movedToBackground) assert.equal(job.extraMs, Math.max(0, job.durationMs - job.foregroundWaitMs), `${name}: job extra formula`);
      }
    }
    for (const compaction of p.compactions) {
      assert.equal(compaction.durationMs, compaction.endedAt - compaction.startedAt, `${name}: compaction window`);
      assert.ok(compaction.summaryChars >= 0, `${name}: compaction summaryChars`);
    }
    for (const sub of p.subagents) {
      if (sub.status === 'settled') assert.equal(sub.durationMs, sub.settledAt - sub.createdAt, `${name}: subagent duration`);
      else assert.equal(sub.settledAt, null, `${name}: running subagent settledAt`);
    }
  }
}

function checkMarkdown(report, fixture, name) {
  const md = report.markdown;
  assert.equal(typeof md, 'string', `${name}: markdown type`);
  assert.ok(md.length > 100, `${name}: markdown too short`);
  assert.equal(md, renderMarkdown(report), `${name}: report.markdown !== renderMarkdown(report)`);
  assert.equal(renderMarkdown(JSON.parse(JSON.stringify(report))), md, `${name}: markdown not deterministic`);
  assert.ok(md.includes('# DSH 会话体检报告'), `${name}: markdown title`);
  assert.ok(md.includes(report.session.id || '(unknown)'), `${name}: markdown session id`);
  assert.ok(md.includes('## 统计口径'), `${name}: markdown methodology`);
  assert.ok(!/undefined|NaN|\[object Object\]/.test(md), `${name}: markdown contains undefined/NaN/[object Object]`);
  if (report.primary) {
    assert.ok(md.includes('## 结论'), `${name}: markdown conclusion`);
    assert.ok(md.includes('## 步骤时间线'), `${name}: markdown timeline`);
    assert.ok(md.includes('## 回合概览'), `${name}: markdown turns`);
  } else {
    assert.ok(md.includes('没有回合记录'), `${name}: markdown empty turns`);
    assert.ok(md.includes('还没有可分析的回合'), `${name}: markdown empty finding`);
  }
}

function checkFixtureReport(report, fixture, events, name) {
  const expected = fixture.expect;
  assert.equal(report.schemaVersion, 1, `${name}: schemaVersion`);
  assert.equal(report.generatedAt, fixture.options.now, `${name}: generatedAt = now`);
  assert.equal(report.session.eventCount, events.length, `${name}: eventCount = number of lines/events passed (incl. header)`);
  assert.deepEqual(Object.keys(report.thresholds), ['slowToolMs', 'slowStepMs', 'longGapMs'], `${name}: thresholds keys`);
  partial(report.session, expected.session, `${name}.session`);
  assert.deepEqual(report.selection, expected.selection, `${name}: selection`);
  assert.deepEqual(report.totals, expected.totals, `${name}: totals`);
  assert.deepEqual(report.turns, expected.turns, `${name}: turns`);
  if (expected.primary === null) {
    assert.equal(report.primary, null, `${name}: primary`);
    assert.equal(report.session.firstEventAt, expected.session.firstEventAt, `${name}: firstEventAt`);
    assert.equal(report.session.lastEventAt, expected.session.lastEventAt, `${name}: lastEventAt`);
  } else {
    partial(report.primary, expected.primary, `${name}.primary`);
    assert.deepEqual(report.primary.breakdown, expected.primary.breakdown, `${name}: breakdown`);
    partial(report.primary.stepList, expected.steps, `${name}.stepList`);
    partial(report.primary.timeline, expected.timeline, `${name}.timeline`);
    partial(report.primary.slowCalls, expected.slowCalls, `${name}.slowCalls`);
    partial(report.primary.backgroundJobs, expected.backgroundJobs, `${name}.backgroundJobs`);
    partial(report.primary.compactions, expected.compactions, `${name}.compactions`);
    partial(report.primary.subagents, expected.subagents, `${name}.subagents`);
    assert.deepEqual(report.primary.toolBreakdown, expected.toolBreakdown, `${name}: primary.toolBreakdown`);
  }
  assert.deepEqual(report.signals, expected.signals, `${name}: signals`);
  assert.deepEqual(report.toolBreakdown, expected.toolBreakdown, `${name}: top-level toolBreakdown`);
  checkFindings(report, expected.findings, name);
  checkTimingInvariants(report, name);
  checkMarkdown(report, fixture, name);
  // JSON round-trip safety
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report, `${name}: report must be JSON-safe`);
}

function runFixture(fixture) {
  const events = makeEvents(fixture.header, fixture.rows);
  return { events, report: analyzeSession({ session: fixture.header, events }, fixture.options) };
}

// ---------------------------------------------------------------------------
// API surface
// ---------------------------------------------------------------------------
test('exports: analyzeSession/renderMarkdown/resolveSessionQuery/DEFAULT_THRESHOLDS/classifyToolCall', () => {
  assert.equal(typeof analyzeSession, 'function');
  assert.equal(typeof renderMarkdown, 'function');
  assert.equal(typeof resolveSessionQuery, 'function');
  assert.equal(typeof classifyToolCall, 'function');
  assert.deepEqual(DEFAULT_THRESHOLDS, { slowToolMs: 30000, slowStepMs: 60000, longGapMs: 5000 });
  assert.ok(Object.isFrozen(DEFAULT_THRESHOLDS), 'DEFAULT_THRESHOLDS should be frozen');
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
for (const fixture of fixtures) {
  test(`fixture ${fixture.name}: ${fixture.note}`, () => {
    const { events, report } = runFixture(fixture);
    checkFixtureReport(report, fixture, events, fixture.name);
  });
}

// ---------------------------------------------------------------------------
// normalize / options / variants
// ---------------------------------------------------------------------------
test('normal: raw events array (no snapshot wrapper) produces the same report', () => {
  const fixture = fixtures.find((item) => item.name === 'normal');
  const events = makeEvents(fixture.header, fixture.rows);
  const report = analyzeSession(events, fixture.options);
  checkFixtureReport(report, fixture, events, 'normal/raw-array');
});

test('normal: snapshot.live is honoured when options.live is omitted (live open fixture)', () => {
  const fixture = fixtures.find((item) => item.name === 'open-live');
  const events = makeEvents(fixture.header, fixture.rows);
  const report = analyzeSession({ session: fixture.header, events, live: true }, { now: fixture.options.now });
  checkFixtureReport(report, fixture, events, 'open-live/snapshot.live');
});

test('multi-turn: requested turn 3 (number) and turn "3" (string) select turn 3', () => {
  const fixture = fixtures.find((item) => item.name === 'multi-turn');
  const events = makeEvents(fixture.header, fixture.rows);
  const variant = fixture.expect.variants.requested;
  const report = analyzeSession({ session: fixture.header, events }, { ...fixture.options, turn: 3 });
  assert.deepEqual(report.selection, variant.selection);
  partial(report.primary, variant.primary, 'multi-turn/requested.primary');
  assert.deepEqual(report.primary.breakdown, variant.primary.breakdown);
  partial(report.primary.stepList, variant.steps);
  partial(report.primary.timeline, variant.timeline);
  assert.deepEqual(report.primary.toolBreakdown, variant.toolBreakdown);
  assert.deepEqual(report.signals, variant.signals);
  assert.deepEqual(report.toolBreakdown, variant.toolBreakdown);
  checkFindings(report, variant.findings, 'multi-turn/requested');
  checkTimingInvariants(report, 'multi-turn/requested');
  assert.deepEqual(report.totals, fixture.expect.totals, 'requested turn must not change totals/turns');
  assert.deepEqual(report.turns, fixture.expect.turns);
  const asString = analyzeSession({ session: fixture.header, events }, { ...fixture.options, turn: '3' });
  assert.deepEqual(asString, report, 'string turn "3" must behave like number 3');
});

test('multi-turn: requested turn 1 yields tool-dominated + llm-dominated warns', () => {
  const fixture = fixtures.find((item) => item.name === 'multi-turn');
  const events = makeEvents(fixture.header, fixture.rows);
  const variant = fixture.expect.variants.requestedTurn1;
  const report = analyzeSession({ session: fixture.header, events }, { ...fixture.options, turn: 1 });
  assert.deepEqual(report.selection, variant.selection);
  checkFindings(report, variant.findings, 'multi-turn/requested1');
  assert.deepEqual(report.totals, fixture.expect.totals);
});

test('multi-turn: invalid turn throws TURN_NOT_FOUND; bad turn types throw BAD_REQUEST', () => {
  const fixture = fixtures.find((item) => item.name === 'multi-turn');
  const events = makeEvents(fixture.header, fixture.rows);
  for (const turn of fixture.expect.variants.invalidTurns) {
    assert.throws(
      () => analyzeSession({ session: fixture.header, events }, { ...fixture.options, turn }),
      (error) => error instanceof Error && error.code === 'TURN_NOT_FOUND',
      `turn ${turn} should throw TURN_NOT_FOUND`,
    );
  }
  for (const turn of fixture.expect.variants.badTurns) {
    assert.throws(
      () => analyzeSession({ session: fixture.header, events }, { ...fixture.options, turn }),
      (error) => error instanceof Error && error.code === 'BAD_REQUEST',
      `turn ${JSON.stringify(turn)} should throw BAD_REQUEST`,
    );
  }
});

test('top-cap: default top=10 caps slowCalls and backgroundJobs; top=0 clamps to 1; top=99 gives 12; top=1; top=50', () => {
  const fixture = fixtures.find((item) => item.name === 'top-cap');
  const events = makeEvents(fixture.header, fixture.rows);
  const run = (top) => analyzeSession({ session: fixture.header, events }, { ...fixture.options, top });
  const dflt = run(undefined);
  assert.equal(dflt.primary.slowCalls.length, 10);
  assert.equal(dflt.primary.backgroundJobs.length, 10);
  assert.equal(dflt.signals.slowToolCount, 12);
  assert.equal(dflt.turns[0].slowCalls, 12);
  const zero = run(0);
  assert.equal(zero.primary.slowCalls.length, 1);
  assert.equal(zero.primary.backgroundJobs.length, 1);
  assert.equal(zero.primary.slowCalls[0].step, 1);
  assert.equal(zero.primary.backgroundJobs[0].step, 1);
  const big = run(99);
  assert.equal(big.primary.slowCalls.length, 12);
  assert.equal(big.primary.backgroundJobs.length, 12);
  const one = run(1);
  assert.equal(one.primary.slowCalls.length, 1);
  assert.equal(one.primary.backgroundJobs.length, 1);
  const fifty = run(50);
  assert.equal(fifty.primary.slowCalls.length, 12);
  assert.equal(fifty.primary.backgroundJobs.length, 12);
  for (const report of [dflt, zero, big, one, fifty]) {
    assert.equal(report.signals.slowToolCount, 12);
    assert.equal(report.signals.backgroundJobCount, 12);
    assert.equal(report.totals.backgroundJobs, 12);
    assert.equal(report.primary.stepList.length, 12);
    checkTimingInvariants(report, 'top-cap/variant');
  }
  assert.throws(
    () => analyzeSession({ session: fixture.header, events }, { ...fixture.options, top: 'x' }),
    (error) => error instanceof Error && error.code === 'BAD_REQUEST',
  );
});

test('thresholds: override slowToolMs removes slow-tools finding and changes slow counts; override slowStepMs flags the 30.355s step', () => {
  const fixture = fixtures.find((item) => item.name === 'timeout-background');
  const events = makeEvents(fixture.header, fixture.rows);
  const raised = analyzeSession({ session: fixture.header, events }, { ...fixture.options, thresholds: { slowToolMs: 50000 } });
  assert.deepEqual(raised.thresholds, { slowToolMs: 50000, slowStepMs: 60000, longGapMs: 5000 });
  assert.equal(raised.signals.slowToolCount, 0);
  assert.equal(raised.signals.slowToolMs, 0);
  assert.equal(raised.signals.slowToolShare, 0);
  assert.equal(raised.primary.slowCalls.length, 0);
  assert.equal(raised.turns[0].slowCalls, 0);
  assert.deepEqual(raised.findings.map((finding) => finding.id), ['tool-dominated', 'timeout-background']);
  assert.equal(raised.primary.stepList[0].slowCalls, 0);
  checkTimingInvariants(raised, 'thresholds/raised');
  checkMarkdown(raised, fixture, 'thresholds/raised');
  const lowered = analyzeSession({ session: fixture.header, events }, { ...fixture.options, thresholds: { slowStepMs: 30000 } });
  assert.deepEqual(lowered.thresholds, { slowToolMs: 30000, slowStepMs: 30000, longGapMs: 5000 });
  assert.equal(lowered.signals.slowStepCount, 1);
  assert.equal(lowered.signals.slowStepMs, 30355);
  assert.equal(lowered.turns[0].slowSteps, 1);
  assert.deepEqual(lowered.findings.map((finding) => finding.id), ['tool-dominated', 'slow-tools', 'timeout-background']);
  // unknown/invalid threshold keys are ignored, defaults kept
  const ignored = analyzeSession({ session: fixture.header, events }, { ...fixture.options, thresholds: { slowToolMs: -5, bogus: 1 } });
  assert.deepEqual(ignored.thresholds, { slowToolMs: 30000, slowStepMs: 60000, longGapMs: 5000 });
});

test('empty: bare header only (no events) is safe; requested turn is echoed; empty remains the only finding', () => {
  const fixture = fixtures.find((item) => item.name === 'empty');
  const headerOnly = [fixture.header];
  const report = analyzeSession({ session: fixture.header, events: headerOnly }, fixture.options);
  assert.equal(report.primary, null);
  assert.equal(report.selection.reason, 'none');
  assert.equal(report.session.title, '');
  assert.equal(report.session.firstEventAt, null);
  assert.equal(report.session.lastEventAt, null);
  assert.equal(report.session.eventCount, 1);
  assert.deepEqual(report.turns, []);
  assert.deepEqual(report.totals, fixture.expect.totals);
  checkFindings(report, fixture.expect.findings, 'empty/bare');
  checkMarkdown(report, fixture, 'empty/bare');
  const requested = analyzeSession({ session: fixture.header, events: headerOnly }, { ...fixture.options, turn: 4 });
  assert.deepEqual(requested.selection, { primaryTurn: null, requestedTurn: 4, reason: 'none' });
  assert.equal(requested.primary, null);
  // null snapshot must not throw
  const nullish = analyzeSession(null, { now: T0 });
  assert.equal(nullish.primary, null);
  assert.equal(nullish.session.eventCount, 0);
  assert.deepEqual(nullish.findings.map((finding) => finding.id), ['empty']);
});

test('empty: session with title but no turn/start still reports [empty] only', () => {
  const fixture = fixtures.find((item) => item.name === 'empty');
  const events = makeEvents(fixture.header, fixture.rows);
  const report = analyzeSession({ session: fixture.header, events }, fixture.options);
  assert.equal(report.session.title, 'Empty but titled');
  assert.equal(report.session.firstEventAt, at(500));
  assert.equal(report.session.lastEventAt, at(500));
  checkFindings(report, [{ id: 'empty', severity: 'info', params: {} }], 'empty/title');
});

// ---------------------------------------------------------------------------
// resolveSessionQuery
// ---------------------------------------------------------------------------
const records = [
  { header: { id: 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb' }, live: true },
  { header: { id: 'session-3f2a9c1d-9999-432a-8385-c1abfb6ed5bb' } },
  { header: { id: 'session-bbbb1111-2222-3333-4444-555566667777' }, live: false },
  { id: '6be8af9e-9385-405d-94c0-8bf2a35600d4', live: false },
  { header: { id: 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb' }, live: false }, // duplicate id ignored
];
const expectedRecord = [{ id: 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb', live: true }];

test('resolveSessionQuery: exact ids, unique prefixes, subagent ids, ambiguity, errors', () => {
  assert.deepEqual(resolveSessionQuery(records, 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb'), { ok: true, id: 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb', live: true });
  assert.deepEqual(resolveSessionQuery(records, 'session-3f2a9c1d-2567'), { ok: true, id: 'session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb', live: true });
  assert.deepEqual(resolveSessionQuery(records, 'session-bbbb1111-2222-3333'), { ok: true, id: 'session-bbbb1111-2222-3333-4444-555566667777', live: false });
  assert.deepEqual(resolveSessionQuery(records, 'bbbb1111'), { ok: true, id: 'session-bbbb1111-2222-3333-4444-555566667777', live: false });
  assert.deepEqual(resolveSessionQuery(records, 'bbbb'), { ok: true, id: 'session-bbbb1111-2222-3333-4444-555566667777', live: false });
  assert.deepEqual(resolveSessionQuery(records, '6be8af9e-9385-405d-94c0-8bf2a35600d4'), { ok: true, id: '6be8af9e-9385-405d-94c0-8bf2a35600d4', live: false });
  assert.deepEqual(resolveSessionQuery(records, '6be8af9e'), { ok: true, id: '6be8af9e-9385-405d-94c0-8bf2a35600d4', live: false });
  assert.deepEqual(resolveSessionQuery(records, '6be8'), { ok: true, id: '6be8af9e-9385-405d-94c0-8bf2a35600d4', live: false });
  const ambiguous = resolveSessionQuery(records, '3f2a9c1d');
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'AMBIGUOUS_SESSION');
  assert.deepEqual(ambiguous.candidates, ['session-3f2a9c1d-2567-432a-8385-c1abfb6ed5bb', 'session-3f2a9c1d-9999-432a-8385-c1abfb6ed5bb']);
  assert.equal(resolveSessionQuery(records, '3f2a').code, 'AMBIGUOUS_SESSION');
  assert.equal(resolveSessionQuery(records, 'session-3f2a9c1d').code, 'AMBIGUOUS_SESSION');
  assert.equal(resolveSessionQuery(records, '3f2').code, 'BAD_REQUEST');
  assert.equal(resolveSessionQuery(records, '   ').code, 'BAD_REQUEST');
  assert.equal(resolveSessionQuery(records, 42).code, 'BAD_REQUEST');
  assert.equal(resolveSessionQuery(records, 'zzzz').code, 'SESSION_NOT_FOUND');
  assert.equal(resolveSessionQuery(records, 'session-ffffffff').code, 'SESSION_NOT_FOUND');
  assert.equal(resolveSessionQuery(records, 'x'.repeat(257)).code, 'BAD_REQUEST');
  assert.equal(resolveSessionQuery([], '3f2a9c1d').code, 'SESSION_NOT_FOUND');
});

// ---------------------------------------------------------------------------
// classifyToolCall unit checks (contract examples)
// ---------------------------------------------------------------------------
test('classifyToolCall: whole-log-read local rule, pipe=streaming, precedence, git, content-search', () => {
  const cls = (command) => classifyToolCall('pwsh', { command });
  assert.equal(cls("$lines = Get-Content $f; $lines | Select-Object -First 5"), 'whole-log-read');
  assert.equal(cls('Get-Content $f -TotalCount 60'), 'other');
  assert.equal(cls('Get-Content $f | Select-Object -First 90'), 'other');
  assert.equal(cls('Get-Content $f | Select-String foo'), 'content-search');
  assert.equal(cls('Get-Content $f | Measure-Object -Line'), 'other');
  assert.equal(cls('$x = Get-Content small.json'), 'whole-log-read');
  assert.equal(cls("Get-ChildItem -LiteralPath 'x' -Recurse -File; $d = Get-Content default.json"), 'recursive-fs-scan');
  assert.equal(cls("$d = Get-Content default.json; git status --short"), 'whole-log-read');
  assert.equal(cls('git status --short'), 'git-state');
  assert.equal(cls("Select-String -Path a.log -Pattern 'x'"), 'content-search');
  assert.equal(cls("rg -n 'x' ."), 'content-search');
  assert.equal(cls('Get-ChildItem -Recurse | Select-String x'), 'recursive-fs-scan');
  assert.equal(classifyToolCall('grep', { pattern: 'x' }), 'content-search');
  assert.equal(classifyToolCall('read', { file_path: 'a' }), 'other');
  assert.equal(classifyToolCall('pwsh', 'not json'), 'other');
  assert.equal(classifyToolCall('pwsh', { command: 'Write-Output hi' }), 'other');
});

// ---------------------------------------------------------------------------
// Timeout text / markdown sanity
// ---------------------------------------------------------------------------
test('markdown: includes findings, slow calls, background jobs, subagents, compactions sections when present', () => {
  const byName = Object.fromEntries(fixtures.map((fixture) => [fixture.name, fixture]));
  const sections = [
    ['replay-compaction', ['## 上下文压缩', '## 工具耗时分布', '## 慢调用', '没有达到阈值的慢调用']],
    ['timeout-background', ['## 慢调用', '## 后台任务', '超时转后台']],
    ['job-killed', ['## 后台任务', '前台']],
    ['subagents', ['## 子代理', 'child-1-fixture-0001', '运行中']],
    ['llm-dominated', ['## 慢调用', '没有达到阈值的慢调用']],
    ['top-cap', ['## 后台任务', '展示最慢的 5 个']],
  ];
  for (const [name, needles] of sections) {
    const fixture = byName[name];
    const events = makeEvents(fixture.header, fixture.rows);
    const report = analyzeSession({ session: fixture.header, events }, fixture.options);
    for (const needle of needles) assert.ok(report.markdown.includes(needle), `${name}: markdown missing ${needle}`);
  }
});

test('timeout text fixture matches the regex family used by the contract', () => {
  const text = timeoutText(180000, 'pwsh-x');
  assert.match(text, /still running after\s+180000\s*ms[^\n]*?moved to background job\s+pwsh-x/i);
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failures.length} failed, ${passed + failures.length} total`);
if (failures.length) {
  console.error('\nFailures:');
  for (const failure of failures) {
    console.error(`- ${failure.name}: ${failure.error && failure.error.message ? failure.error.message : failure.error}`);
  }
  process.exitCode = 1;
}
