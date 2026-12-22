#!/usr/bin/env node
/**
 * Root-cause ("为什么慢") regression tests.
 *
 * These are synthetic sessions with hand-derived expectations, independent of
 * the main fixtures: they cover the causal layer above the metric findings —
 * git push / pre-push validation jobs, explicit wait/poll calls, broad
 * recursive reads, and the git-push fallback when no pre-push hook is visible.
 */
import assert from 'node:assert/strict';
import { analyzeSession } from '../core.mjs';

const T0 = 1800000000000;
const at = (ms) => T0 + ms;

const call = (time, turn, step, callId, name, args) => ({
  type: 'tool/call',
  time: at(time),
  data: { turn, step, callId, name, arguments: JSON.stringify(args) },
});
const result = (time, turn, step, callId, text) => ({
  type: 'tool/result',
  time: at(time),
  data: {
    turn,
    step,
    message: {
      role: 'tool',
      source: { kind: 'tool', callId },
      toolCallId: callId,
      content: [{ type: 'text', text }],
      isError: false,
      id: `res-${callId}`,
    },
  },
});
const assistant = (time, turn, step) => ({
  type: 'assistant/message',
  time: at(time),
  data: { turn, step, message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] } },
});
const stepStart = (time, turn, step) => ({ type: 'step/start', time: at(time), data: { turn, step } });
const stepEnd = (time, turn, step) => ({ type: 'step/end', time: at(time), data: { turn, step } });
const jobReg = (time, jobId, callId, label, startedAt) => ({
  type: 'job/registered',
  time: at(time),
  data: {
    jobId,
    owner: 'session-fixture-causes-0001',
    kind: 'pwsh',
    label,
    startedAt: at(startedAt),
    toolCall: { callId, rootCallId: callId },
  },
});
const jobSettled = (time, jobId, callId, startedAt, finishedAt, status = 'completed') => ({
  type: 'job/settled',
  time: at(time),
  data: {
    jobId,
    owner: 'session-fixture-causes-0001',
    kind: 'pwsh',
    label: '',
    startedAt: at(startedAt),
    finishedAt: at(finishedAt),
    status,
    cause: 'producer',
    producerReported: true,
    detail: '',
    toolCall: { callId, rootCallId: callId },
  },
});

function makeSession({ prePush = true } = {}) {
  const header = {
    type: 'session',
    version: 4,
    id: 'session-fixture-causes-0001',
    createdAt: T0,
    cwd: 'C:\\fixture',
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'standard',
  };
  const events = [
    header,
    { type: 'turn/start', time: at(0), data: { turn: 1 } },
    stepStart(10, 1, 1),
    assistant(100, 1, 1),
    call(101, 1, 1, 'call-push-1', 'pwsh', { description: 'Push branch', command: 'git push origin HEAD' }),
    jobReg(102, 'job-push-1', 'call-push-1', 'git push origin HEAD', 102),
    result(300, 1, 1, 'call-push-1', 'started background job job-push-1'),
    stepEnd(400, 1, 1),

    stepStart(500, 1, 2),
    assistant(600, 1, 2),
    call(601, 1, 2, 'call-hook', 'pwsh', {
      description: 'Inspect hooks',
      command: prePush ? 'Get-Content .githooks/pre-push -TotalCount 5' : 'Get-Content docs/notes.md -TotalCount 5',
    }),
    result(651, 1, 2, 'call-hook', prePush ? '#!/bin/sh\n# pre-push hook\ninstall_git_hooks.py --mode run-hook --hook pre-push' : 'notes'),
    stepEnd(700, 1, 2),

    stepStart(800, 1, 3),
    assistant(900, 1, 3),
    call(901, 1, 3, 'call-wait', 'pwsh', { description: 'Wait for push validation', command: 'Start-Sleep -Seconds 30; Get-Content log -Tail 5' }),
    result(30901, 1, 3, 'call-wait', 'done'),
    stepEnd(31050, 1, 3),

    stepStart(31200, 1, 4),
    assistant(31300, 1, 4),
    call(31301, 1, 4, 'call-scan', 'pwsh', { description: 'Search configs', command: 'Get-ChildItem C:\\Users -Recurse -File | Select-String token' }),
    result(71301, 1, 4, 'call-scan', 'no matches'),
    stepEnd(71400, 1, 4),

    stepStart(71500, 1, 5),
    assistant(71600, 1, 5),
    call(71601, 1, 5, 'call-read', 'pwsh', { description: 'Read log', command: 'Get-Content big.log' }),
    result(91601, 1, 5, 'call-read', 'log content'),
    stepEnd(91700, 1, 5),

    stepStart(91800, 1, 6),
    assistant(91900, 1, 6),
    call(91901, 1, 6, 'call-push-2', 'pwsh', { description: 'Quick push retry', command: 'git push origin HEAD' }),
    jobReg(91902, 'job-push-2', 'call-push-2', 'git push origin HEAD', 91902),
    result(92100, 1, 6, 'call-push-2', 'started background job job-push-2'),
    stepEnd(92200, 1, 6),

    jobSettled(93902, 'job-push-2', 'call-push-2', 91902, 93902),
    jobSettled(100102, 'job-push-1', 'call-push-1', 102, 100102),
    { type: 'turn/end', time: at(150000), data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  return events;
}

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

test('pre-push push jobs, waits and broad reads become ordered root causes with evidence', () => {
  const report = analyzeSession(makeSession(), { now: at(150000), live: false });
  assert.equal(report.turns.length, 1);
  assert.deepEqual(report.causes.map((cause) => cause.id), ['push-validation', 'broad-search', 'wait-poll']);

  const [push, broad, wait] = report.causes;
  assert.equal(push.severity, 'critical');
  assert.equal(push.impactMs, 100000);
  assert.equal(push.share, 0.6667);
  assert.deepEqual(push.params, { attempts: 2, background: 1, quickFailed: 1, jobMs: 100000, longestMs: 100000, longestStep: 1 });
  assert.deepEqual(push.evidence, [{ step: 1, description: 'Push branch', durationMs: 100000, kind: 'job' }]);

  assert.equal(broad.severity, 'warn');
  assert.equal(broad.impactMs, 60000);
  assert.deepEqual(broad.params, {
    recursiveCount: 1, recursiveMs: 40000, wholeCount: 1, wholeMs: 20000, totalMs: 60000, share: 0.4,
  });
  assert.deepEqual(broad.evidence.map((item) => item.step), [4, 5]);
  assert.ok(broad.evidence.every((item) => item.kind === 'call'));

  assert.equal(wait.severity, 'warn');
  assert.equal(wait.impactMs, 30000);
  assert.deepEqual(wait.params, {
    count: 1, durationMs: 30000, share: 0.2, sleepCount: 1, jobWaitCount: 0, agentWaitCount: 0,
  });
  assert.equal(wait.evidence[0].step, 3);
  assert.equal(wait.evidence[0].kind, 'call');

  // The structured causes must be lossless JSON (the Agent tool returns this object).
  assert.deepEqual(JSON.parse(JSON.stringify(report.causes)), report.causes);

  // Markdown must lead with the cause, evidence, and recommendation, not only the metric findings.
  assert.ok(report.markdown.includes('## 为什么慢'));
  assert.ok(report.markdown.includes('主要慢因'));
  assert.ok(report.markdown.includes('git push 触发的 pre-push 校验'));
  assert.ok(report.markdown.includes('（后台任务）'));
  assert.ok(report.markdown.includes('Push branch'));
  assert.ok(report.markdown.indexOf('## 为什么慢') < report.markdown.indexOf('## 慢调用'));
});

test('without pre-push evidence, a long git push is reported as a generic git-push cause', () => {
  const report = analyzeSession(makeSession({ prePush: false }), { now: at(150000), live: false });
  const push = report.causes.find((cause) => cause.id === 'git-push' || cause.id === 'push-validation');
  assert.ok(push, 'a push cause exists');
  assert.equal(push.id, 'git-push');
  assert.ok(!report.causes.some((cause) => cause.id === 'push-validation'));
  assert.ok(!report.markdown.includes('## 为什么慢') || !report.markdown.includes('pre-push 校验会随 push'));
});

test('a normal short session has no root causes and no empty why section', () => {
  const T = 1800000000000;
  const events = [
    { type: 'session', version: 4, id: 'session-fixture-causes-empty', createdAt: T, cwd: 'C:\\fixture', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { type: 'turn/start', time: T + 1000, data: { turn: 1 } },
    { type: 'step/start', time: T + 1100, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', time: T + 1300, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } } },
    { type: 'step/end', time: T + 1500, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: T + 1600, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const report = analyzeSession(events, { now: T + 1600, live: false });
  assert.deepEqual(report.causes, []);
  assert.ok(!report.markdown.includes('## 为什么慢'));
});

test('an LLM-dominated turn gets a model-inference cause, with no tool evidence', () => {
  const T = 1800000000000;
  const events = [
    { type: 'session', version: 4, id: 'session-fixture-causes-llm', createdAt: T, cwd: 'C:\\fixture', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { type: 'turn/start', time: T + 0, data: { turn: 1 } },
    { type: 'step/start', time: T + 10, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', time: T + 6000, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'thinking' }] } } },
    { type: 'tool/call', time: T + 6001, data: { turn: 1, step: 1, callId: 'call-1', name: 'read', arguments: JSON.stringify({ file_path: 'notes.md' }) } },
    { type: 'tool/result', time: T + 6002, data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'call-1' }, toolCallId: 'call-1', content: [{ type: 'text', text: 'ok' }], isError: false, id: 'res-1' } } },
    { type: 'step/end', time: T + 6003, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: T + 6100, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const report = analyzeSession(events, { now: T + 6100, live: false });
  assert.deepEqual(report.causes.map((cause) => cause.id), ['model-inference']);
  const cause = report.causes[0];
  assert.equal(cause.severity, 'critical');
  assert.equal(cause.impactMs, 5990);
  assert.deepEqual(cause.params, { llmMs: 5990, share: 0.982, steps: 1, avgLlmMs: 5990 });
  assert.deepEqual(cause.evidence, []);
  assert.ok(report.markdown.includes('模型推理自身耗时'));
});

if (failures.length > 0) {
  console.error(`\n${failures.length} cause test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log(`\n${passed} passed, 0 failed, ${passed} total`);
}
