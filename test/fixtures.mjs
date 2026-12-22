/**
 * Synthetic session fixtures with independently derived expectations (schemaVersion 1).
 * Every expectation below was computed by hand from the documented report behavior, NOT from core.mjs.
 * Times are relative to T0 and converted to absolute epoch ms by makeEvents().
 */
export const T0 = 1800000000000;
export const at = (ms) => T0 + ms;
export const bytes = (text) => Buffer.byteLength(text, 'utf8');
const sh = (part, total) => (total > 0 ? Math.round((part / total) * 10000) / 10000 : 0);

export const timeoutText = (ms, jobId) =>
  `[still running after ${ms}ms; moved to background job ${jobId}]\nUse job_output to read newer output or job_kill to stop it.`;

const E = {
  title: (time, title) => ({ type: 'session/title', time, data: { title, messageSeqs: [], source: { kind: 'provider' } } }),
  turnStart: (time, turn = 1) => ({ type: 'turn/start', time, data: { turn } }),
  turnEnd: (time, turn = 1, kind = 'completed') => ({ type: 'turn/end', time, data: { turn, reason: { kind } } }),
  stepStart: (time, turn, step) => ({ type: 'step/start', time, data: { turn, step } }),
  stepEnd: (time, turn, step) => ({ type: 'step/end', time, data: { turn, step } }),
  assistant: (time, turn, step, text = 'working') => ({
    type: 'assistant/message',
    time,
    data: { turn, step, message: { role: 'assistant', content: [{ type: 'text', text }] } },
  }),
  call: (time, turn, step, callId, name, args) => ({
    type: 'tool/call',
    time,
    data: { turn, step, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  }),
  result: (time, turn, step, callId, text, isError = false) => ({
    type: 'tool/result',
    time,
    data: {
      turn,
      step,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text }],
        isError,
        id: `res-${callId}`,
      },
    },
  }),
  jobReg: (time, { jobId, callId, startedAt, label, kind = 'pwsh' }) => ({
    type: 'job/registered',
    time,
    data: { jobId, owner: '@owner', kind, label, startedAt: startedAt ?? time, toolCall: { callId, rootCallId: callId } },
  }),
  jobSettled: (time, { jobId, callId, startedAt, finishedAt, status = 'completed', label = '', kind = 'pwsh' }) => ({
    type: 'job/settled',
    time,
    data: {
      jobId,
      owner: '@owner',
      kind,
      label,
      startedAt: startedAt ?? time,
      toolCall: { callId, rootCallId: callId },
      finishedAt: finishedAt ?? time,
      status,
      cause: 'producer',
      producerReported: true,
      detail: '',
    },
  }),
  catalog: (time, { childId, label, childCreatedAt }) => ({
    type: 'subagent/catalog',
    time,
    data: { version: 0, childId, childCreatedAt: childCreatedAt ?? time, mode: 'continuable', label },
  }),
  settledMsg: (time, { sender, text, summary }) => ({
    type: 'user/message',
    time,
    data: {
      role: 'user',
      id: `msg-${time}`,
      content: [{ type: 'text', text }],
      source: {
        kind: 'subagent-settled',
        form: 'notice',
        summary: summary ?? `Background subagent ${sender} finished and will do no further work unless you send it more.`,
        senderSessionId: sender,
      },
    },
  }),
  compactionStart: (time, compactionId, turn = 1) => ({ type: 'compaction/start', time, data: { compactionId, turn } }),
  compactionSummary: (time, compactionId, text, turn = 1) => ({
    type: 'compaction/summary',
    time,
    data: { compactionId, turn, summary: [{ type: 'text', text }] },
  }),
  compactionEnd: (time, compactionId, turn = 1) => ({ type: 'compaction/end', time, data: { compactionId, turn } }),
  prune: (time, shadowedSeqs = []) => ({
    type: 'compaction/prune',
    time,
    data: { shadowedRange: { start: 0, end: 0 }, shadowedSeqs, shadowedTokenCount: 0 },
  }),
};

const makeHeader = (id, extra = {}) => ({
  type: 'session',
  version: 4,
  id,
  createdAt: T0,
  cwd: 'C:\\fixture',
  isSeeded: false,
  delegationDepth: 0,
  agentPreset: 'standard',
  ...extra,
});

const TIME_FIELDS = ['startedAt', 'finishedAt', 'childCreatedAt'];
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function makeEvents(header, rows) {
  const events = [clone(header)];
  let seq = 0;
  for (const raw of rows) {
    const data = clone(raw.data);
    if (data && data.owner === '@owner') data.owner = header.id;
    if (data) {
      for (const field of TIME_FIELDS) {
        if (typeof data[field] === 'number' && data[field] < 1e12) data[field] = at(data[field]);
      }
    }
    events.push({ type: raw.type, seq: seq++, time: at(raw.time), data });
  }
  return events;
}

const EMPTY_SIGNALS = {
  slowToolCount: 0, slowToolMs: 0, slowToolShare: 0, slowStepCount: 0, slowStepMs: 0,
  shellCalls: 0, shellMs: 0,
  recursiveFsScans: { count: 0, durationMs: 0, share: 0 },
  wholeLogReads: { count: 0, durationMs: 0, share: 0 },
  gitStateCalls: { count: 0, durationMs: 0, share: 0 },
  timeoutBackgroundCalls: { count: 0, foregroundMs: 0, backgroundMs: 0, extraMs: 0 },
  backgroundJobCount: 0, backgroundJobMs: 0, backgroundOverlapSteps: 0,
  toolOutputBytes: 0, largestOutputBytes: 0, toolErrors: 0,
  compactionCount: 0, compactionMs: 0, subagentCount: 0, subagentLongestMs: 0,
};
const ZERO_TOTALS = {
  turns: 0, durationMs: 0, llmMs: 0, toolMs: 0, gapMs: 0, compactionMs: 0, otherMs: 0,
  llmShare: 0, toolShare: 0, gapShare: 0, compactionShare: 0, otherShare: 0,
  steps: 0, toolCalls: 0, backgroundJobs: 0,
};

// ===========================================================================
// 1. normal — two steps, no warnings -> only [ok]; job/classification basics
// ===========================================================================
const normalHeader = makeHeader('session-fixture-normal-0001');
const normalRows = [
  E.title(1050, 'First title'),
  E.turnStart(1000),
  E.title(1060, 'Latest title'),
  E.stepStart(2100, 1, 1),
  E.assistant(2400, 1, 1),
  E.call(2401, 1, 1, 'call-n1', 'pwsh', { description: 'Scan files', command: 'Get-ChildItem -Recurse -File' }),
  E.jobReg(2402, { jobId: 'pwsh-n1', callId: 'call-n1', label: 'Get-ChildItem -Recurse -File' }),
  E.result(3001, 1, 1, 'call-n1', 'done'),
  E.jobSettled(3002, { jobId: 'pwsh-n1', callId: 'call-n1', startedAt: 2402, finishedAt: 3002 }),
  E.stepEnd(3010, 1, 1),
  E.stepStart(3110, 1, 2),
  E.assistant(3410, 1, 2),
  E.call(3411, 1, 2, 'call-n2', 'read', { file_path: 'notes.md' }),
  E.result(3911, 1, 2, 'call-n2', 'note'),
  E.stepEnd(4010, 1, 2),
  E.turnEnd(4922, 1),
];
const normal = {
  name: 'normal',
  note: 'two clean steps; latest-title wins; one non-background job; findings=[ok]',
  header: normalHeader,
  rows: normalRows,
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-normal-0001', title: 'Latest title', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(4922),
    },
    totals: {
      turns: 1, durationMs: 3922, llmMs: 600, toolMs: 1102, gapMs: 1200, compactionMs: 0, otherMs: 1020,
      llmShare: 0.153, toolShare: 0.281, gapShare: 0.306, compactionShare: 0, otherShare: 0.2601,
      steps: 2, toolCalls: 2, backgroundJobs: 1,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(4922), durationMs: 3922, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 1102, gapMs: 1200, compactionMs: 0, otherMs: 1020,
      llmShare: 0.153, toolShare: 0.281, gapShare: 0.306, compactionShare: 0, otherShare: 0.2601,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(4922), durationMs: 3922, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 1102, gapMs: 1200, compactionMs: 0, otherMs: 1020,
      llmShare: 0.153, toolShare: 0.281, gapShare: 0.306, compactionShare: 0, otherShare: 0.2601,
      slowSteps: 0,
      breakdown: {
        llmMs: 600, toolMs: 1102, gapMs: 1200, compactionMs: 0, otherMs: 1020,
        llmShare: 0.153, toolShare: 0.281, gapShare: 0.306, compactionShare: 0, otherShare: 0.2601,
      },
    },
    steps: [
      {
        turn: 1, step: 1, startedAt: at(2100), endedAt: at(3010), durationMs: 910, inProgress: false,
        llmMs: 300, toolMs: 601, residualMs: 9, gapBeforeMs: 1100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{
          callId: 'call-n1', name: 'pwsh', description: 'Scan files', argumentsPreview: 'Get-ChildItem -Recurse -File',
          durationMs: 600, status: 'completed', startedAt: at(2401), endedAt: at(3001), isError: false, outputBytes: 4,
          timedOutToBackground: false, backgroundJobId: 'pwsh-n1', backgroundJobMs: 600, category: 'recursive-fs-scan',
        }],
      },
      {
        turn: 1, step: 2, startedAt: at(3110), endedAt: at(4010), durationMs: 900, inProgress: false,
        llmMs: 300, toolMs: 501, residualMs: 99, gapBeforeMs: 100, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{
          callId: 'call-n2', name: 'read', description: 'notes.md', argumentsPreview: 'notes.md',
          durationMs: 500, status: 'completed', startedAt: at(3411), endedAt: at(3911), isError: false, outputBytes: 4,
          timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'other',
        }],
      },
    ],
    timeline: [
      { step: 1, startedAt: at(2100), endedAt: at(3010), durationMs: 910, dominant: 'gap' },
      { step: 2, startedAt: at(3110), endedAt: at(4010), durationMs: 900, dominant: 'tool' },
    ],
    slowCalls: [],
    backgroundJobs: [{
      jobId: 'pwsh-n1', toolCallId: 'call-n1', step: 1, kind: 'pwsh', label: 'Get-ChildItem -Recurse -File',
      startedAt: at(2402), endedAt: at(3002), durationMs: 600, status: 'completed', movedToBackground: false,
      foregroundWaitMs: 600, extraMs: 0, overlapsSteps: 0,
    }],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      shellCalls: 1, shellMs: 600,
      recursiveFsScans: { count: 1, durationMs: 600, share: 0.153 },
      backgroundJobCount: 1, backgroundJobMs: 600,
      toolOutputBytes: 8, largestOutputBytes: 4,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 1, durationMs: 600, share: 0.5455 },
      { name: 'read', calls: 1, durationMs: 500, share: 0.4545 },
    ],
    findings: [{ id: 'ok', severity: 'ok', params: { turnMs: 3922, steps: 2, llmShare: 0.153, toolShare: 0.281 } }],
  },
};

// ===========================================================================
// 2. replay-compaction — duplicate replayed results ignored; compaction gap carving
// ===========================================================================
const replayHeader = makeHeader('session-fixture-replay-0001');
const replayRows = [
  E.title(1050, 'Replay fixture'),
  E.turnStart(1000),
  E.stepStart(1100, 1, 1),
  E.assistant(1400, 1, 1),
  E.call(1401, 1, 1, 'call-a', 'pwsh', { description: 'Scan repo', command: 'Get-ChildItem -Recurse -File' }),
  E.call(1402, 1, 1, 'call-b', 'read', { file_path: 'notes.md' }),
  E.result(4401, 1, 1, 'call-a', 'x'.repeat(100)),
  E.result(4402, 1, 1, 'call-b', 'y'),
  E.stepEnd(5400, 1, 1),
  E.stepStart(5500, 1, 2),
  E.assistant(5700, 1, 2),
  E.call(5701, 1, 2, 'call-c', 'grep', { pattern: 'foo' }),
  E.result(5901, 1, 2, 'call-c', 'z'),
  E.stepEnd(6400, 1, 2),
  E.prune(6410, [100, 101, 102]),
  // Replayed results after compaction/prune: must be ignored (first result per callId wins).
  E.result(6420, 1, 1, 'call-a', 'x'.repeat(100)),
  E.result(6421, 1, 1, 'call-b', 'y'),
  E.result(6422, 1, 2, 'call-c', 'z'),
  E.stepStart(6450, 1, 3),
  E.assistant(6650, 1, 3),
  E.call(6651, 1, 3, 'call-d', 'pwsh', { description: 'Git status', command: 'git status --short' }),
  E.result(6851, 1, 3, 'call-d', 'g'),
  E.stepEnd(7100, 1, 3),
  E.compactionStart(7110, 'cmp-1'),
  E.compactionSummary(7859, 'cmp-1', 's'.repeat(100)),
  E.compactionEnd(7860, 'cmp-1'),
  E.stepStart(7900, 1, 4),
  E.assistant(8200, 1, 4),
  E.call(8201, 1, 4, 'call-e', 'pwsh', { description: 'Read log', command: "Get-Content -LiteralPath 'big.log'" }),
  E.result(8401, 1, 4, 'call-e', 'e'),
  E.stepEnd(8500, 1, 4),
  E.turnEnd(8600, 1),
];
const replay = {
  name: 'replay-compaction',
  note: 'compaction gap 800 (750 compaction + 50 idle); replayed tool/results at 6420-6422 ignored; whole-log-read local rule',
  header: replayHeader,
  rows: replayRows,
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-replay-0001', title: 'Replay fixture', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(8600),
    },
    totals: {
      turns: 1, durationMs: 7600, llmMs: 1000, toolMs: 3605, gapMs: 300, compactionMs: 750, otherMs: 1945,
      llmShare: 0.1316, toolShare: 0.4743, gapShare: 0.0395, compactionShare: 0.0987, otherShare: 0.2559,
      steps: 4, toolCalls: 5, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(8600), durationMs: 7600, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 4, toolCalls: 5,
      llmMs: 1000, toolMs: 3605, gapMs: 300, compactionMs: 750, otherMs: 1945,
      llmShare: 0.1316, toolShare: 0.4743, gapShare: 0.0395, compactionShare: 0.0987, otherShare: 0.2559,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(8600), durationMs: 7600, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 4, toolCalls: 5,
      llmMs: 1000, toolMs: 3605, gapMs: 300, compactionMs: 750, otherMs: 1945,
      llmShare: 0.1316, toolShare: 0.4743, gapShare: 0.0395, compactionShare: 0.0987, otherShare: 0.2559,
      slowSteps: 0,
      breakdown: {
        llmMs: 1000, toolMs: 3605, gapMs: 300, compactionMs: 750, otherMs: 1945,
        llmShare: 0.1316, toolShare: 0.4743, gapShare: 0.0395, compactionShare: 0.0987, otherShare: 0.2559,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(5400), durationMs: 4300, llmMs: 300, toolMs: 3002, residualMs: 998,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 2, slowCalls: 0,
        calls: [
          { callId: 'call-a', durationMs: 3000, startedAt: at(1401), endedAt: at(4401), category: 'recursive-fs-scan', outputBytes: 100, status: 'completed' },
          { callId: 'call-b', durationMs: 3000, startedAt: at(1402), endedAt: at(4402), category: 'other', outputBytes: 1, status: 'completed' },
        ],
      },
      {
        step: 2, startedAt: at(5500), endedAt: at(6400), durationMs: 900, llmMs: 200, toolMs: 201, residualMs: 499,
        gapBeforeMs: 100, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-c', durationMs: 200, startedAt: at(5701), endedAt: at(5901), category: 'content-search', outputBytes: 1, status: 'completed' }],
      },
      {
        step: 3, startedAt: at(6450), endedAt: at(7100), durationMs: 650, llmMs: 200, toolMs: 201, residualMs: 249,
        gapBeforeMs: 50, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-d', durationMs: 200, startedAt: at(6651), endedAt: at(6851), category: 'git-state', outputBytes: 1, status: 'completed' }],
      },
      {
        step: 4, startedAt: at(7900), endedAt: at(8500), durationMs: 600, llmMs: 300, toolMs: 201, residualMs: 99,
        gapBeforeMs: 800, gapBeforeKind: 'compaction', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-e', durationMs: 200, startedAt: at(8201), endedAt: at(8401), category: 'whole-log-read', outputBytes: 1, status: 'completed' }],
      },
    ],
    timeline: [
      { step: 1, dominant: 'tool' },
      { step: 2, dominant: 'other' },
      { step: 3, dominant: 'other' },
      { step: 4, dominant: 'compaction' },
    ],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [{ compactionId: 'cmp-1', startedAt: at(7110), endedAt: at(7860), durationMs: 750, summaryChars: 100 }],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      shellCalls: 3, shellMs: 3400,
      recursiveFsScans: { count: 1, durationMs: 3000, share: 0.3947 },
      wholeLogReads: { count: 1, durationMs: 200, share: 0.0263 },
      gitStateCalls: { count: 1, durationMs: 200, share: 0.0263 },
      toolOutputBytes: 104, largestOutputBytes: 100,
      compactionCount: 1, compactionMs: 750,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 3, durationMs: 3400, share: 0.5152 },
      { name: 'read', calls: 1, durationMs: 3000, share: 0.4545 },
      { name: 'grep', calls: 1, durationMs: 200, share: 0.0303 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'warn', params: { toolMs: 3605, turnMs: 7600, toolShare: 0.4743, llmMs: 1000, llmShare: 0.1316, gapMs: 2995, gapShare: 0.3941 } },
      { id: 'git-state', severity: 'info', params: { count: 1, durationMs: 200, share: 0.0263 } },
      { id: 'compaction', severity: 'info', params: { count: 1, durationMs: 750, share: 0.0987 } },
    ],
  },
};

// ===========================================================================
// 3. timeout-background — timeout → background; foreground=call→result; overlaps
// ===========================================================================
const timeoutCommand =
  "Get-ChildItem -Recurse -File -ErrorAction SilentlyContinue; git status --short; Get-Content big.log";
const timeoutHeader = makeHeader('session-fixture-timeout-0001');
const timeoutBody = timeoutText(30000, 'pwsh-bg1');
const btTimeout = bytes(timeoutBody);
const timeoutRows = [
  E.title(1050, 'Timeout fixture'),
  E.turnStart(1000),
  E.stepStart(1100, 1, 1),
  E.assistant(1400, 1, 1),
  E.call(1401, 1, 1, 'call-t', 'pwsh', { description: 'Scan repo', command: timeoutCommand }),
  E.jobReg(1402, { jobId: 'pwsh-bg1', callId: 'call-t', label: timeoutCommand }),
  E.result(31446, 1, 1, 'call-t', timeoutBody),
  E.stepEnd(31455, 1, 1),
  E.stepStart(31600, 1, 2),
  E.assistant(31900, 1, 2),
  E.call(31901, 1, 2, 'call-r1', 'read', { file_path: 'notes.md' }),
  E.result(32201, 1, 2, 'call-r1', 'ok'),
  E.stepEnd(32300, 1, 2),
  E.stepStart(32600, 1, 3),
  E.assistant(32900, 1, 3),
  E.call(32901, 1, 3, 'call-g1', 'grep', { pattern: 'foo' }),
  E.result(33101, 1, 3, 'call-g1', 'ok'),
  E.stepEnd(33200, 1, 3),
  E.stepStart(33600, 1, 4),
  E.assistant(33900, 1, 4),
  E.call(33901, 1, 4, 'call-r2', 'read', { file_path: 'notes.md' }),
  E.jobSettled(34102, { jobId: 'pwsh-bg1', callId: 'call-t', startedAt: 1402, finishedAt: 34100, label: timeoutCommand }),
  E.result(34201, 1, 4, 'call-r2', 'ok'),
  E.stepEnd(34300, 1, 4),
  E.turnEnd(34400, 1),
];
const timeout = {
  name: 'timeout-background',
  note: 'foreground=30045 (call→result), job=34100-1402=32698, extra=2653, overlaps=3; precedence: recursive > whole > git',
  header: timeoutHeader,
  rows: timeoutRows,
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-timeout-0001', title: 'Timeout fixture', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(34400),
    },
    totals: {
      turns: 1, durationMs: 33400, llmMs: 1200, toolMs: 30849, gapMs: 945, compactionMs: 0, otherMs: 406,
      llmShare: 0.0359, toolShare: 0.9236, gapShare: 0.0283, compactionShare: 0, otherShare: 0.0122,
      steps: 4, toolCalls: 4, backgroundJobs: 1,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(34400), durationMs: 33400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 4, toolCalls: 4,
      llmMs: 1200, toolMs: 30849, gapMs: 945, compactionMs: 0, otherMs: 406,
      llmShare: 0.0359, toolShare: 0.9236, gapShare: 0.0283, compactionShare: 0, otherShare: 0.0122,
      slowCalls: 1, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(34400), durationMs: 33400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 4, toolCalls: 4,
      llmMs: 1200, toolMs: 30849, gapMs: 945, compactionMs: 0, otherMs: 406,
      llmShare: 0.0359, toolShare: 0.9236, gapShare: 0.0283, compactionShare: 0, otherShare: 0.0122,
      slowSteps: 0,
      breakdown: {
        llmMs: 1200, toolMs: 30849, gapMs: 945, compactionMs: 0, otherMs: 406,
        llmShare: 0.0359, toolShare: 0.9236, gapShare: 0.0283, compactionShare: 0, otherShare: 0.0122,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(31455), durationMs: 30355, llmMs: 300, toolMs: 30046, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 1,
        calls: [{
          callId: 'call-t', name: 'pwsh', description: 'Scan repo', argumentsPreview: timeoutCommand,
          durationMs: 30045, status: 'timeout-background', startedAt: at(1401), endedAt: at(31446), isError: false,
          outputBytes: btTimeout, timedOutToBackground: true, backgroundJobId: 'pwsh-bg1', backgroundJobMs: 32698,
          category: 'recursive-fs-scan',
        }],
      },
      {
        step: 2, startedAt: at(31600), endedAt: at(32300), durationMs: 700, llmMs: 300, toolMs: 301, residualMs: 99,
        gapBeforeMs: 145, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r1', durationMs: 300, status: 'completed', startedAt: at(31901), endedAt: at(32201), outputBytes: 2, category: 'other' }],
      },
      {
        step: 3, startedAt: at(32600), endedAt: at(33200), durationMs: 600, llmMs: 300, toolMs: 201, residualMs: 99,
        gapBeforeMs: 300, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-g1', durationMs: 200, status: 'completed', startedAt: at(32901), endedAt: at(33101), outputBytes: 2, category: 'content-search' }],
      },
      {
        step: 4, startedAt: at(33600), endedAt: at(34300), durationMs: 700, llmMs: 300, toolMs: 301, residualMs: 99,
        gapBeforeMs: 400, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r2', durationMs: 300, status: 'completed', startedAt: at(33901), endedAt: at(34201), outputBytes: 2, category: 'other' }],
      },
    ],
    timeline: [
      { step: 1, dominant: 'tool' },
      { step: 2, dominant: 'tool' },
      { step: 3, dominant: 'llm' },
      { step: 4, dominant: 'gap' },
    ],
    slowCalls: [{
      callId: 'call-t', step: 1, name: 'pwsh', description: 'Scan repo', argumentsPreview: timeoutCommand,
      durationMs: 30045, startedAt: at(1401), endedAt: at(31446), status: 'timeout-background', isError: false,
      outputBytes: btTimeout, timedOutToBackground: true, backgroundJobId: 'pwsh-bg1', backgroundJobMs: 32698,
      category: 'recursive-fs-scan',
    }],
    backgroundJobs: [{
      jobId: 'pwsh-bg1', toolCallId: 'call-t', step: 1, kind: 'pwsh', label: timeoutCommand,
      startedAt: at(1402), endedAt: at(34100), durationMs: 32698, status: 'completed', movedToBackground: true,
      foregroundWaitMs: 30045, extraMs: 2653, overlapsSteps: 3,
    }],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      slowToolCount: 1, slowToolMs: 30045, slowToolShare: 0.8996,
      shellCalls: 1, shellMs: 30045,
      recursiveFsScans: { count: 1, durationMs: 30045, share: 0.8996 },
      timeoutBackgroundCalls: { count: 1, foregroundMs: 30045, backgroundMs: 32698, extraMs: 2653 },
      backgroundJobCount: 1, backgroundJobMs: 32698, backgroundOverlapSteps: 3,
      toolOutputBytes: btTimeout + 6, largestOutputBytes: btTimeout,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 1, durationMs: 30045, share: 0.9741 },
      { name: 'read', calls: 2, durationMs: 600, share: 0.0195 },
      { name: 'grep', calls: 1, durationMs: 200, share: 0.0065 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'critical', params: { toolMs: 30849, turnMs: 33400, toolShare: 0.9236, llmMs: 1200, llmShare: 0.0359, gapMs: 1351, gapShare: 0.0404 } },
      { id: 'slow-tools', severity: 'critical', params: { thresholdMs: 30000, count: 1, durationMs: 30045, share: 0.8996 } },
      { id: 'timeout-background', severity: 'warn', params: { count: 1, foregroundMs: 30045, backgroundMs: 32698, extraMs: 2653 } },
    ],
  },
};

// ===========================================================================
// 4. job-killed — job settled with status killed; extra still counted; overlaps=1
// ===========================================================================
const killCmd = 'Get-ChildItem -Recurse -File';
const killHeader = makeHeader('session-fixture-killed-0001');
const killBody = timeoutText(30000, 'pwsh-kill1');
const btKill = bytes(killBody);
const killRows = [
  E.title(1050, 'Killed fixture'),
  E.turnStart(1000),
  E.stepStart(1100, 1, 1),
  E.assistant(1400, 1, 1),
  E.call(1401, 1, 1, 'call-t', 'pwsh', { description: 'Scan logs', command: killCmd }),
  E.jobReg(1402, { jobId: 'pwsh-kill1', callId: 'call-t', label: killCmd }),
  E.result(31401, 1, 1, 'call-t', killBody),
  E.stepEnd(31410, 1, 1),
  E.stepStart(31600, 1, 2),
  E.assistant(31900, 1, 2),
  E.call(31901, 1, 2, 'call-r1', 'read', { file_path: 'notes.md' }),
  E.result(32201, 1, 2, 'call-r1', 'ok'),
  E.stepEnd(32300, 1, 2),
  E.jobSettled(33402, { jobId: 'pwsh-kill1', callId: 'call-t', startedAt: 1402, finishedAt: 33400, status: 'killed', label: killCmd }),
  E.stepStart(33600, 1, 3),
  E.assistant(33900, 1, 3),
  E.call(33901, 1, 3, 'call-r2', 'read', { file_path: 'notes.md' }),
  E.result(34201, 1, 3, 'call-r2', 'ok'),
  E.stepEnd(34300, 1, 3),
  E.turnEnd(34400, 1),
];
const killed = {
  name: 'job-killed',
  note: 'job is settled as killed at finishedAt=33400; foreground=30000; extra=1998; later step 3 starts after job end -> overlaps=1',
  header: killHeader,
  rows: killRows,
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-killed-0001', title: 'Killed fixture', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(34400),
    },
    totals: {
      turns: 1, durationMs: 33400, llmMs: 900, toolMs: 30603, gapMs: 1590, compactionMs: 0, otherMs: 307,
      llmShare: 0.0269, toolShare: 0.9163, gapShare: 0.0476, compactionShare: 0, otherShare: 0.0092,
      steps: 3, toolCalls: 3, backgroundJobs: 1,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(34400), durationMs: 33400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 3, toolCalls: 3,
      llmMs: 900, toolMs: 30603, gapMs: 1590, compactionMs: 0, otherMs: 307,
      llmShare: 0.0269, toolShare: 0.9163, gapShare: 0.0476, compactionShare: 0, otherShare: 0.0092,
      slowCalls: 1, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(34400), durationMs: 33400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 3, toolCalls: 3,
      llmMs: 900, toolMs: 30603, gapMs: 1590, compactionMs: 0, otherMs: 307,
      llmShare: 0.0269, toolShare: 0.9163, gapShare: 0.0476, compactionShare: 0, otherShare: 0.0092,
      slowSteps: 0,
      breakdown: {
        llmMs: 900, toolMs: 30603, gapMs: 1590, compactionMs: 0, otherMs: 307,
        llmShare: 0.0269, toolShare: 0.9163, gapShare: 0.0476, compactionShare: 0, otherShare: 0.0092,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(31410), durationMs: 30310, llmMs: 300, toolMs: 30001, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 1,
        calls: [{ callId: 'call-t', durationMs: 30000, status: 'timeout-background', startedAt: at(1401), endedAt: at(31401), backgroundJobId: 'pwsh-kill1', backgroundJobMs: 31998, outputBytes: btKill, category: 'recursive-fs-scan', timedOutToBackground: true }],
      },
      {
        step: 2, startedAt: at(31600), endedAt: at(32300), durationMs: 700, llmMs: 300, toolMs: 301, residualMs: 99,
        gapBeforeMs: 190, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r1', durationMs: 300, status: 'completed', startedAt: at(31901), endedAt: at(32201), category: 'other', outputBytes: 2 }],
      },
      {
        step: 3, startedAt: at(33600), endedAt: at(34300), durationMs: 700, llmMs: 300, toolMs: 301, residualMs: 99,
        gapBeforeMs: 1300, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r2', durationMs: 300, status: 'completed', startedAt: at(33901), endedAt: at(34201), category: 'other', outputBytes: 2 }],
      },
    ],
    timeline: [{ step: 1, dominant: 'tool' }, { step: 2, dominant: 'tool' }, { step: 3, dominant: 'gap' }],
    slowCalls: [{
      callId: 'call-t', step: 1, name: 'pwsh', description: 'Scan logs', durationMs: 30000, startedAt: at(1401), endedAt: at(31401),
      status: 'timeout-background', isError: false, outputBytes: btKill, timedOutToBackground: true,
      backgroundJobId: 'pwsh-kill1', backgroundJobMs: 31998, category: 'recursive-fs-scan',
    }],
    backgroundJobs: [{
      jobId: 'pwsh-kill1', toolCallId: 'call-t', step: 1, kind: 'pwsh', label: killCmd,
      startedAt: at(1402), endedAt: at(33400), durationMs: 31998, status: 'killed', movedToBackground: true,
      foregroundWaitMs: 30000, extraMs: 1998, overlapsSteps: 1,
    }],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      slowToolCount: 1, slowToolMs: 30000, slowToolShare: 0.8982,
      shellCalls: 1, shellMs: 30000,
      recursiveFsScans: { count: 1, durationMs: 30000, share: 0.8982 },
      timeoutBackgroundCalls: { count: 1, foregroundMs: 30000, backgroundMs: 31998, extraMs: 1998 },
      backgroundJobCount: 1, backgroundJobMs: 31998, backgroundOverlapSteps: 1,
      toolOutputBytes: btKill + 4, largestOutputBytes: btKill,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 1, durationMs: 30000, share: 0.9804 },
      { name: 'read', calls: 2, durationMs: 600, share: 0.0196 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'critical', params: { toolMs: 30603, turnMs: 33400, toolShare: 0.9163, llmMs: 900, llmShare: 0.0269, gapMs: 1897, gapShare: 0.0568 } },
      { id: 'slow-tools', severity: 'critical', params: { thresholdMs: 30000, count: 1, durationMs: 30000, share: 0.8982 } },
      { id: 'timeout-background', severity: 'warn', params: { count: 1, foregroundMs: 30000, backgroundMs: 31998, extraMs: 1998 } },
    ],
  },
};

// ===========================================================================
// 5. errors — isError tool result, error turn, missing title, warn ordering
// ===========================================================================
const errorHeader = makeHeader('session-fixture-errors-0001');
const errors = {
  name: 'errors',
  note: 'isError result (git-state), error turn end, missing title, tool-dominated+llm-dominated warns',
  header: errorHeader,
  rows: [
    E.turnStart(1000),
    E.stepStart(1100, 1, 1),
    E.assistant(1600, 1, 1),
    E.call(1601, 1, 1, 'call-e1', 'pwsh', { description: 'Check repo status', command: 'git status' }),
    E.result(2101, 1, 1, 'call-e1', 'fatal: not a git repository', true),
    E.stepEnd(2110, 1, 1),
    E.stepStart(2200, 1, 2),
    E.assistant(2700, 1, 2),
    E.call(2701, 1, 2, 'call-e2', 'grep', { pattern: 'foo' }),
    E.result(3001, 1, 2, 'call-e2', 'Found 0'),
    E.stepEnd(3010, 1, 2),
    E.turnEnd(3100, 1, 'error'),
  ],
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-errors-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(3100),
    },
    totals: {
      turns: 1, durationMs: 2100, llmMs: 1000, toolMs: 802, gapMs: 190, compactionMs: 0, otherMs: 108,
      llmShare: 0.4762, toolShare: 0.3819, gapShare: 0.0905, compactionShare: 0, otherShare: 0.0514,
      steps: 2, toolCalls: 2, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(3100), durationMs: 2100, inProgress: false,
      status: 'error', reasonKind: 'error', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 1000, toolMs: 802, gapMs: 190, compactionMs: 0, otherMs: 108,
      llmShare: 0.4762, toolShare: 0.3819, gapShare: 0.0905, compactionShare: 0, otherShare: 0.0514,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(3100), durationMs: 2100, inProgress: false,
      status: 'error', reasonKind: 'error', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 1000, toolMs: 802, gapMs: 190, compactionMs: 0, otherMs: 108,
      llmShare: 0.4762, toolShare: 0.3819, gapShare: 0.0905, compactionShare: 0, otherShare: 0.0514,
      slowSteps: 0,
      breakdown: {
        llmMs: 1000, toolMs: 802, gapMs: 190, compactionMs: 0, otherMs: 108,
        llmShare: 0.4762, toolShare: 0.3819, gapShare: 0.0905, compactionShare: 0, otherShare: 0.0514,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(2110), durationMs: 1010, llmMs: 500, toolMs: 501, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{
          callId: 'call-e1', name: 'pwsh', description: 'Check repo status', argumentsPreview: 'git status',
          durationMs: 500, status: 'error', startedAt: at(1601), endedAt: at(2101), isError: true,
          outputBytes: 27, timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'git-state',
        }],
      },
      {
        step: 2, startedAt: at(2200), endedAt: at(3010), durationMs: 810, llmMs: 500, toolMs: 301, residualMs: 9,
        gapBeforeMs: 90, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{
          callId: 'call-e2', name: 'grep', description: 'foo', argumentsPreview: 'foo',
          durationMs: 300, status: 'completed', startedAt: at(2701), endedAt: at(3001), isError: false,
          outputBytes: 7, timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'content-search',
        }],
      },
    ],
    timeline: [{ step: 1, dominant: 'tool' }, { step: 2, dominant: 'llm' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      shellCalls: 1, shellMs: 500,
      gitStateCalls: { count: 1, durationMs: 500, share: 0.2381 },
      toolOutputBytes: 34, largestOutputBytes: 27, toolErrors: 1,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 1, durationMs: 500, share: 0.625 },
      { name: 'grep', calls: 1, durationMs: 300, share: 0.375 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'warn', params: { toolMs: 802, turnMs: 2100, toolShare: 0.3819, llmMs: 1000, llmShare: 0.4762, gapMs: 298, gapShare: 0.1419 } },
      { id: 'llm-dominated', severity: 'warn', params: { llmMs: 1000, turnMs: 2100, llmShare: 0.4762, steps: 2, avgLlmMs: 500 } },
      { id: 'tool-errors', severity: 'warn', params: { count: 1 } },
      { id: 'git-state', severity: 'info', params: { count: 1, durationMs: 500, share: 0.2381 } },
    ],
  },
};

// ===========================================================================
// 6. open-live — pending call drives toolMs to generatedAt; slow pending call
// ===========================================================================
const openHeader = makeHeader('session-fixture-open-0001');
const openRows = [
  E.turnStart(1000),
  E.stepStart(1100, 1, 1),
  E.assistant(1400, 1, 1),
  E.call(1401, 1, 1, 'call-p', 'pwsh', { description: 'Quick scan', command: 'Get-ChildItem -Recurse -File' }),
  E.result(2001, 1, 1, 'call-p', 'done'),
  E.stepEnd(2010, 1, 1),
  E.stepStart(2100, 1, 2),
  E.assistant(2400, 1, 2),
  E.call(2401, 1, 2, 'call-q', 'read', { file_path: 'notes.md' }),
];
const openPendingCall = {
  callId: 'call-q', step: 2, name: 'read', description: 'notes.md', argumentsPreview: 'notes.md',
  durationMs: 37799, startedAt: at(2401), endedAt: at(40200), status: 'pending', isError: false, outputBytes: 0,
  timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'other',
};
const openLive = {
  name: 'open-live',
  note: 'open turn, live: turn end=now=40200; pending read call 2401→40200 = 37799ms; toolMs 38401; residual 0',
  header: openHeader,
  rows: openRows,
  options: { live: true, now: at(40200) },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-open-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: true, firstEventAt: at(1000), lastEventAt: at(2401),
    },
    totals: {
      turns: 1, durationMs: 39200, llmMs: 600, toolMs: 38401, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.0153, toolShare: 0.9796, gapShare: 0.0048, compactionShare: 0, otherShare: 0.0002,
      steps: 2, toolCalls: 2, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(40200), durationMs: 39200, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 38401, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.0153, toolShare: 0.9796, gapShare: 0.0048, compactionShare: 0, otherShare: 0.0002,
      slowCalls: 1, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(40200), durationMs: 39200, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 38401, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.0153, toolShare: 0.9796, gapShare: 0.0048, compactionShare: 0, otherShare: 0.0002,
      slowSteps: 0,
      breakdown: {
        llmMs: 600, toolMs: 38401, gapMs: 190, compactionMs: 0, otherMs: 9,
        llmShare: 0.0153, toolShare: 0.9796, gapShare: 0.0048, compactionShare: 0, otherShare: 0.0002,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(2010), durationMs: 910, llmMs: 300, toolMs: 601, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-p', name: 'pwsh', description: 'Quick scan', durationMs: 600, status: 'completed', startedAt: at(1401), endedAt: at(2001), outputBytes: 4, category: 'recursive-fs-scan', backgroundJobId: null, backgroundJobMs: null }],
      },
      {
        step: 2, startedAt: at(2100), endedAt: at(40200), durationMs: 38100, inProgress: true, llmMs: 300, toolMs: 37800, residualMs: 0,
        gapBeforeMs: 90, gapBeforeKind: 'idle', callCount: 1, slowCalls: 1,
        calls: [{
          callId: 'call-q', name: 'read', description: 'notes.md', argumentsPreview: 'notes.md', durationMs: 37799,
          status: 'pending', startedAt: at(2401), endedAt: at(40200), isError: false, outputBytes: 0,
          timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'other',
        }],
      },
    ],
    timeline: [{ step: 1, dominant: 'tool' }, { step: 2, dominant: 'tool' }],
    slowCalls: [openPendingCall],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      slowToolCount: 1, slowToolMs: 37799, slowToolShare: 0.9643,
      shellCalls: 1, shellMs: 600,
      recursiveFsScans: { count: 1, durationMs: 600, share: 0.0153 },
      toolOutputBytes: 4, largestOutputBytes: 4,
    },
    toolBreakdown: [
      { name: 'read', calls: 1, durationMs: 37799, share: 0.9844 },
      { name: 'pwsh', calls: 1, durationMs: 600, share: 0.0156 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'critical', params: { toolMs: 38401, turnMs: 39200, toolShare: 0.9796, llmMs: 600, llmShare: 0.0153, gapMs: 199, gapShare: 0.0051 } },
      { id: 'slow-tools', severity: 'critical', params: { thresholdMs: 30000, count: 1, durationMs: 37799, share: 0.9643 } },
      { id: 'in-progress', severity: 'info', params: { steps: 2 } },
    ],
  },
};

// ===========================================================================
// 7. open-persisted — same open log but live:false; turn end = last event 2401
// ===========================================================================
const openPersisted = {
  name: 'open-persisted',
  note: 'same events as open-live; live:false, now far later: open turn ends at last event 2401; pending call duration 0; llm+tool dominated warns',
  header: openHeader,
  rows: openRows,
  options: { live: false, now: at(50000) },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-open-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(2401),
    },
    totals: {
      turns: 1, durationMs: 1401, llmMs: 600, toolMs: 602, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.4283, toolShare: 0.4297, gapShare: 0.1356, compactionShare: 0, otherShare: 0.0064,
      steps: 2, toolCalls: 2, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(2401), durationMs: 1401, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 602, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.4283, toolShare: 0.4297, gapShare: 0.1356, compactionShare: 0, otherShare: 0.0064,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(2401), durationMs: 1401, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 602, gapMs: 190, compactionMs: 0, otherMs: 9,
      llmShare: 0.4283, toolShare: 0.4297, gapShare: 0.1356, compactionShare: 0, otherShare: 0.0064,
      slowSteps: 0,
      breakdown: {
        llmMs: 600, toolMs: 602, gapMs: 190, compactionMs: 0, otherMs: 9,
        llmShare: 0.4283, toolShare: 0.4297, gapShare: 0.1356, compactionShare: 0, otherShare: 0.0064,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(2010), durationMs: 910, llmMs: 300, toolMs: 601, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-p', durationMs: 600, status: 'completed', startedAt: at(1401), endedAt: at(2001), category: 'recursive-fs-scan', outputBytes: 4 }],
      },
      {
        step: 2, startedAt: at(2100), endedAt: at(2401), durationMs: 301, inProgress: true, llmMs: 300, toolMs: 1, residualMs: 0,
        gapBeforeMs: 90, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-q', durationMs: 0, status: 'pending', startedAt: at(2401), endedAt: at(2401), category: 'other', outputBytes: 0, backgroundJobId: null, backgroundJobMs: null }],
      },
    ],
    timeline: [{ step: 1, dominant: 'tool' }, { step: 2, dominant: 'llm' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      shellCalls: 1, shellMs: 600,
      recursiveFsScans: { count: 1, durationMs: 600, share: 0.4283 },
      toolOutputBytes: 4, largestOutputBytes: 4,
    },
    toolBreakdown: [
      { name: 'pwsh', calls: 1, durationMs: 600, share: 1 },
      { name: 'read', calls: 1, durationMs: 0, share: 0 },
    ],
    findings: [
      { id: 'tool-dominated', severity: 'warn', params: { toolMs: 602, turnMs: 1401, toolShare: 0.4297, llmMs: 600, llmShare: 0.4283, gapMs: 199, gapShare: 0.142 } },
      { id: 'llm-dominated', severity: 'warn', params: { llmMs: 600, turnMs: 1401, llmShare: 0.4283, steps: 2, avgLlmMs: 300 } },
      { id: 'in-progress', severity: 'info', params: { steps: 2 } },
    ],
  },
};

// ===========================================================================
// 8. open-waiting — in-progress step with no assistant yet: llm=step length, residual=0
// ===========================================================================
const waitingHeader = makeHeader('session-fixture-waiting-0001');
const openWaiting = {
  name: 'open-waiting',
  note: 'open step 2 has no assistant message yet → llmMs=20000, toolMs=0, residual=0; live now=21600',
  header: waitingHeader,
  rows: [
    E.turnStart(1000),
    E.stepStart(1100, 1, 1),
    E.assistant(1400, 1, 1),
    E.stepEnd(1500, 1, 1),
    E.stepStart(1600, 1, 2),
  ],
  options: { live: true, now: at(21600) },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-waiting-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: true, firstEventAt: at(1000), lastEventAt: at(1600),
    },
    totals: {
      turns: 1, durationMs: 20600, llmMs: 20300, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 100,
      llmShare: 0.9854, toolShare: 0, gapShare: 0.0097, compactionShare: 0, otherShare: 0.0049,
      steps: 2, toolCalls: 0, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(21600), durationMs: 20600, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 0,
      llmMs: 20300, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 100,
      llmShare: 0.9854, toolShare: 0, gapShare: 0.0097, compactionShare: 0, otherShare: 0.0049,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(21600), durationMs: 20600, inProgress: true,
      status: 'in-progress', reasonKind: '', idleBeforeMs: 1000, steps: 2, toolCalls: 0,
      llmMs: 20300, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 100,
      llmShare: 0.9854, toolShare: 0, gapShare: 0.0097, compactionShare: 0, otherShare: 0.0049,
      slowSteps: 0,
      breakdown: {
        llmMs: 20300, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 100,
        llmShare: 0.9854, toolShare: 0, gapShare: 0.0097, compactionShare: 0, otherShare: 0.0049,
      },
    },
    steps: [
      {
        turn: 1, step: 1, startedAt: at(1100), endedAt: at(1500), durationMs: 400, inProgress: false,
        llmMs: 300, toolMs: 0, residualMs: 100, gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 0, slowCalls: 0, calls: [],
      },
      {
        turn: 1, step: 2, startedAt: at(1600), endedAt: at(21600), durationMs: 20000, inProgress: true,
        llmMs: 20000, toolMs: 0, residualMs: 0, gapBeforeMs: 100, gapBeforeKind: 'idle', callCount: 0, slowCalls: 0, calls: [],
      },
    ],
    timeline: [{ step: 1, dominant: 'llm' }, { step: 2, dominant: 'llm' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: { ...EMPTY_SIGNALS },
    toolBreakdown: [],
    findings: [
      { id: 'llm-dominated', severity: 'critical', params: { llmMs: 20300, turnMs: 20600, llmShare: 0.9854, steps: 2, avgLlmMs: 10150 } },
      { id: 'in-progress', severity: 'info', params: { steps: 2 } },
    ],
  },
};

// ===========================================================================
// 9. multi-turn — default longest (turn 2), requested turn 3, turns summary, idleBefore
// ===========================================================================
const multiHeader = makeHeader('session-fixture-multi-0001');
const multiRows = [
  E.turnStart(1000, 1),
  E.stepStart(1100, 1, 1),
  E.assistant(1600, 1, 1),
  E.call(1601, 1, 1, 'call-r1', 'read', { file_path: 'r1.txt' }),
  E.result(2101, 1, 1, 'call-r1', 'a'),
  E.stepEnd(2110, 1, 1),
  E.turnEnd(2200, 1),
  E.turnStart(5000, 2),
  E.stepStart(5100, 2, 1),
  E.assistant(5600, 2, 1),
  E.call(5601, 2, 1, 'call-r2', 'read', { file_path: 'r2.txt' }),
  E.result(6101, 2, 1, 'call-r2', 'a'),
  E.stepEnd(6110, 2, 1),
  E.stepStart(6200, 2, 2),
  E.assistant(6700, 2, 2),
  E.call(6701, 2, 2, 'call-r4', 'read', { file_path: 'r4.txt' }),
  E.result(7201, 2, 2, 'call-r4', 'a'),
  E.stepEnd(7210, 2, 2),
  E.turnEnd(15000, 2),
  E.turnStart(16000, 3),
  E.stepStart(16100, 3, 1),
  E.assistant(16600, 3, 1),
  E.call(16601, 3, 1, 'call-r3', 'read', { file_path: 'r3.txt' }),
  E.result(17101, 3, 1, 'call-r3', 'a'),
  E.stepEnd(17110, 3, 1),
  E.turnEnd(18100, 3),
];
const multiTurn = {
  name: 'multi-turn',
  note: '3 turns durations 1200/10000/2100; default picks longest turn 2; turn 3 long-idle and tail; toolMs=1002 etc.',
  header: multiHeader,
  rows: multiRows,
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 2, requestedTurn: null, reason: 'longest' },
    session: {
      id: 'session-fixture-multi-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(18100),
    },
    totals: {
      turns: 3, durationMs: 13300, llmMs: 2000, toolMs: 2004, gapMs: 390, compactionMs: 0, otherMs: 8906,
      llmShare: 0.1504, toolShare: 0.1507, gapShare: 0.0293, compactionShare: 0, otherShare: 0.6696,
      steps: 4, toolCalls: 4, backgroundJobs: 0,
    },
    turns: [
      {
        turn: 1, startedAt: at(1000), endedAt: at(2200), durationMs: 1200, inProgress: false,
        status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 1, toolCalls: 1,
        llmMs: 500, toolMs: 501, gapMs: 100, compactionMs: 0, otherMs: 99,
        llmShare: 0.4167, toolShare: 0.4175, gapShare: 0.0833, compactionShare: 0, otherShare: 0.0825,
        slowCalls: 0, slowSteps: 0,
      },
      {
        turn: 2, startedAt: at(5000), endedAt: at(15000), durationMs: 10000, inProgress: false,
        status: 'completed', reasonKind: 'completed', idleBeforeMs: 2800, steps: 2, toolCalls: 2,
        llmMs: 1000, toolMs: 1002, gapMs: 190, compactionMs: 0, otherMs: 7808,
        llmShare: 0.1, toolShare: 0.1002, gapShare: 0.019, compactionShare: 0, otherShare: 0.7808,
        slowCalls: 0, slowSteps: 0,
      },
      {
        turn: 3, startedAt: at(16000), endedAt: at(18100), durationMs: 2100, inProgress: false,
        status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 1, toolCalls: 1,
        llmMs: 500, toolMs: 501, gapMs: 100, compactionMs: 0, otherMs: 999,
        llmShare: 0.2381, toolShare: 0.2386, gapShare: 0.0476, compactionShare: 0, otherShare: 0.4757,
        slowCalls: 0, slowSteps: 0,
      },
    ],
    primary: {
      turn: 2, startedAt: at(5000), endedAt: at(15000), durationMs: 10000, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 2800, steps: 2, toolCalls: 2,
      llmMs: 1000, toolMs: 1002, gapMs: 190, compactionMs: 0, otherMs: 7808,
      llmShare: 0.1, toolShare: 0.1002, gapShare: 0.019, compactionShare: 0, otherShare: 0.7808,
      slowSteps: 0,
      breakdown: {
        llmMs: 1000, toolMs: 1002, gapMs: 190, compactionMs: 0, otherMs: 7808,
        llmShare: 0.1, toolShare: 0.1002, gapShare: 0.019, compactionShare: 0, otherShare: 0.7808,
      },
    },
    steps: [
      {
        turn: 2, step: 1, startedAt: at(5100), endedAt: at(6110), durationMs: 1010, llmMs: 500, toolMs: 501, residualMs: 9,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r2', name: 'read', description: 'r2.txt', durationMs: 500, status: 'completed', startedAt: at(5601), endedAt: at(6101), category: 'other', outputBytes: 1 }],
      },
      {
        turn: 2, step: 2, startedAt: at(6200), endedAt: at(7210), durationMs: 1010, llmMs: 500, toolMs: 501, residualMs: 9,
        gapBeforeMs: 90, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-r4', name: 'read', description: 'r4.txt', durationMs: 500, status: 'completed', startedAt: at(6701), endedAt: at(7201), category: 'other', outputBytes: 1 }],
      },
    ],
    timeline: [{ step: 1, dominant: 'tool' }, { step: 2, dominant: 'tool' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: { ...EMPTY_SIGNALS, toolOutputBytes: 2, largestOutputBytes: 1 },
    toolBreakdown: [{ name: 'read', calls: 2, durationMs: 1000, share: 1 }],
    findings: [{ id: 'ok', severity: 'ok', params: { turnMs: 10000, steps: 2, llmShare: 0.1, toolShare: 0.1002 } }],
    variants: {
      requestedTurn: 3,
      requested: {
        selection: { primaryTurn: 3, requestedTurn: 3, reason: 'requested' },
        primary: {
          turn: 3, startedAt: at(16000), endedAt: at(18100), durationMs: 2100, inProgress: false,
          status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 1, toolCalls: 1,
          llmMs: 500, toolMs: 501, gapMs: 100, compactionMs: 0, otherMs: 999,
          llmShare: 0.2381, toolShare: 0.2386, gapShare: 0.0476, compactionShare: 0, otherShare: 0.4757,
          slowSteps: 0,
          breakdown: {
            llmMs: 500, toolMs: 501, gapMs: 100, compactionMs: 0, otherMs: 999,
            llmShare: 0.2381, toolShare: 0.2386, gapShare: 0.0476, compactionShare: 0, otherShare: 0.4757,
          },
        },
        steps: [{
          turn: 3, step: 1, startedAt: at(16100), endedAt: at(17110), durationMs: 1010, llmMs: 500, toolMs: 501, residualMs: 9,
          gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
          calls: [{ callId: 'call-r3', name: 'read', description: 'r3.txt', durationMs: 500, status: 'completed', startedAt: at(16601), endedAt: at(17101), category: 'other', outputBytes: 1 }],
        }],
        timeline: [{ step: 1, dominant: 'tool' }],
        toolBreakdown: [{ name: 'read', calls: 1, durationMs: 500, share: 1 }],
        signals: { ...EMPTY_SIGNALS, toolOutputBytes: 1, largestOutputBytes: 1 },
        findings: [{ id: 'ok', severity: 'ok', params: { turnMs: 2100, steps: 1, llmShare: 0.2381, toolShare: 0.2386 } }],
      },
      requestedTurn1: {
        selection: { primaryTurn: 1, requestedTurn: 1, reason: 'requested' },
        findings: [
          { id: 'tool-dominated', severity: 'warn', params: { toolMs: 501, turnMs: 1200, toolShare: 0.4175, llmMs: 500, llmShare: 0.4167, gapMs: 199, gapShare: 0.1658 } },
          { id: 'llm-dominated', severity: 'warn', params: { llmMs: 500, turnMs: 1200, llmShare: 0.4167, steps: 1, avgLlmMs: 500 } },
        ],
      },
      invalidTurns: [9],
      badTurns: ['abc', 0, -1, 1.5, true],
    },
  },
};

// ===========================================================================
// 10. large-outputs — UTF-8 byte accounting (CJK 20k chars = 60k bytes), bytes vs total
// ===========================================================================
const largeHeader = makeHeader('session-fixture-large-0001');
const largeOutputs = {
  name: 'large-outputs',
  note: '3 results >32KiB by UTF-8 bytes; CJK 20,000 chars = 60,000 bytes; total bytes 134,005; finding bytes 134,000',
  header: largeHeader,
  rows: [
    E.title(1050, 'Large outputs'),
    E.turnStart(1000),
    E.stepStart(2000, 1, 1),
    E.assistant(2600, 1, 1),
    E.call(2601, 1, 1, 'call-a', 'read', { file_path: 'a.txt' }),
    E.call(2602, 1, 1, 'call-b', 'read', { file_path: 'b.txt' }),
    E.result(3101, 1, 1, 'call-a', 'a'.repeat(34000)),
    E.result(3102, 1, 1, 'call-b', 'b'.repeat(40000)),
    E.stepEnd(3200, 1, 1),
    E.stepStart(4000, 1, 2),
    E.assistant(4600, 1, 2),
    E.call(4601, 1, 2, 'call-c', 'grep', { pattern: 'x' }),
    E.result(5101, 1, 2, 'call-c', '汉'.repeat(20000)),
    E.stepEnd(5200, 1, 2),
    E.stepStart(6000, 1, 3),
    E.assistant(6600, 1, 3),
    E.call(6601, 1, 3, 'call-d', 'read', { file_path: 'd.txt' }),
    E.result(7101, 1, 3, 'call-d', 'small'),
    E.stepEnd(7200, 1, 3),
    E.turnEnd(8000, 1),
  ],
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-large-0001', title: 'Large outputs', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(8000),
    },
    totals: {
      turns: 1, durationMs: 7000, llmMs: 1800, toolMs: 1504, gapMs: 2600, compactionMs: 0, otherMs: 1096,
      llmShare: 0.2571, toolShare: 0.2149, gapShare: 0.3714, compactionShare: 0, otherShare: 0.1566,
      steps: 3, toolCalls: 4, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(8000), durationMs: 7000, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 3, toolCalls: 4,
      llmMs: 1800, toolMs: 1504, gapMs: 2600, compactionMs: 0, otherMs: 1096,
      llmShare: 0.2571, toolShare: 0.2149, gapShare: 0.3714, compactionShare: 0, otherShare: 0.1566,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(8000), durationMs: 7000, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 3, toolCalls: 4,
      llmMs: 1800, toolMs: 1504, gapMs: 2600, compactionMs: 0, otherMs: 1096,
      llmShare: 0.2571, toolShare: 0.2149, gapShare: 0.3714, compactionShare: 0, otherShare: 0.1566,
      slowSteps: 0,
      breakdown: {
        llmMs: 1800, toolMs: 1504, gapMs: 2600, compactionMs: 0, otherMs: 1096,
        llmShare: 0.2571, toolShare: 0.2149, gapShare: 0.3714, compactionShare: 0, otherShare: 0.1566,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(2000), endedAt: at(3200), durationMs: 1200, llmMs: 600, toolMs: 502, residualMs: 98,
        gapBeforeMs: 1000, gapBeforeKind: 'turn-start', callCount: 2, slowCalls: 0,
        calls: [
          { callId: 'call-a', durationMs: 500, status: 'completed', startedAt: at(2601), endedAt: at(3101), outputBytes: 34000, category: 'other' },
          { callId: 'call-b', durationMs: 500, status: 'completed', startedAt: at(2602), endedAt: at(3102), outputBytes: 40000, category: 'other' },
        ],
      },
      {
        step: 2, startedAt: at(4000), endedAt: at(5200), durationMs: 1200, llmMs: 600, toolMs: 501, residualMs: 99,
        gapBeforeMs: 800, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-c', durationMs: 500, status: 'completed', startedAt: at(4601), endedAt: at(5101), outputBytes: 60000, category: 'content-search' }],
      },
      {
        step: 3, startedAt: at(6000), endedAt: at(7200), durationMs: 1200, llmMs: 600, toolMs: 501, residualMs: 99,
        gapBeforeMs: 800, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-d', durationMs: 500, status: 'completed', startedAt: at(6601), endedAt: at(7101), outputBytes: 5, category: 'other' }],
      },
    ],
    timeline: [{ step: 1, dominant: 'gap' }, { step: 2, dominant: 'gap' }, { step: 3, dominant: 'gap' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      toolOutputBytes: 134005, largestOutputBytes: 60000,
    },
    toolBreakdown: [
      { name: 'read', calls: 3, durationMs: 1500, share: 0.75 },
      { name: 'grep', calls: 1, durationMs: 500, share: 0.25 },
    ],
    findings: [
      { id: 'large-outputs', severity: 'info', params: { count: 3, bytes: 134000, largestBytes: 60000 } },
      { id: 'ok', severity: 'ok', params: { turnMs: 7000, steps: 3, llmShare: 0.2571, toolShare: 0.2149 } },
    ],
  },
};

// ===========================================================================
// 11. llm-dominated — slow step 70.1s; avgLlmMs; no tool calls
// ===========================================================================
const llmHeader = makeHeader('session-fixture-llm-0001');
const llmDominated = {
  name: 'llm-dominated',
  note: 'llm 75,000/75,500; slow step 1 = 70,100ms; no tool calls; toolBreakdown []',
  header: llmHeader,
  rows: [
    E.title(1050, 'LLM heavy'),
    E.turnStart(1000),
    E.stepStart(1100, 1, 1),
    E.assistant(71100, 1, 1),
    E.stepEnd(71200, 1, 1),
    E.stepStart(71300, 1, 2),
    E.assistant(76300, 1, 2),
    E.stepEnd(76400, 1, 2),
    E.turnEnd(76500, 1),
  ],
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-llm-0001', title: 'LLM heavy', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(76500),
    },
    totals: {
      turns: 1, durationMs: 75500, llmMs: 75000, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 300,
      llmShare: 0.9934, toolShare: 0, gapShare: 0.0026, compactionShare: 0, otherShare: 0.004,
      steps: 2, toolCalls: 0, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(76500), durationMs: 75500, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 0,
      llmMs: 75000, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 300,
      llmShare: 0.9934, toolShare: 0, gapShare: 0.0026, compactionShare: 0, otherShare: 0.004,
      slowCalls: 0, slowSteps: 1,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(76500), durationMs: 75500, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 0,
      llmMs: 75000, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 300,
      llmShare: 0.9934, toolShare: 0, gapShare: 0.0026, compactionShare: 0, otherShare: 0.004,
      slowSteps: 1,
      breakdown: {
        llmMs: 75000, toolMs: 0, gapMs: 200, compactionMs: 0, otherMs: 300,
        llmShare: 0.9934, toolShare: 0, gapShare: 0.0026, compactionShare: 0, otherShare: 0.004,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(71200), durationMs: 70100, llmMs: 70000, toolMs: 0, residualMs: 100,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 0, slowCalls: 0, calls: [],
      },
      {
        step: 2, startedAt: at(71300), endedAt: at(76400), durationMs: 5100, llmMs: 5000, toolMs: 0, residualMs: 100,
        gapBeforeMs: 100, gapBeforeKind: 'idle', callCount: 0, slowCalls: 0, calls: [],
      },
    ],
    timeline: [{ step: 1, dominant: 'llm' }, { step: 2, dominant: 'llm' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: { ...EMPTY_SIGNALS, slowStepCount: 1, slowStepMs: 70100 },
    toolBreakdown: [],
    findings: [
      { id: 'llm-dominated', severity: 'critical', params: { llmMs: 75000, turnMs: 75500, llmShare: 0.9934, steps: 2, avgLlmMs: 37500 } },
    ],
  },
};

// ===========================================================================
// 12. subagents — earliest parent-visible settlement (user/message fallback); running uses generatedAt
// ===========================================================================
const subHeader = makeHeader('session-fixture-subagents-0001');
const subagents = {
  name: 'subagents',
  note: 'settled child via user/message at 2000 (duration 540); running child uses now=5000 (3530); no slow calls',
  header: subHeader,
  rows: [
    E.turnStart(1000),
    E.stepStart(1100, 1, 1),
    E.assistant(1400, 1, 1),
    E.call(1401, 1, 1, 'call-s1', 'spawn_teammate', { name: 'worker-one', description: 'Worker one', prompt: 'do stuff' }),
    E.result(1450, 1, 1, 'call-s1', 'done'),
    E.catalog(1460, { childId: 'child-1-fixture-0001', label: 'worker one' }),
    E.catalog(1470, { childId: 'child-2-fixture-0002', label: 'worker two' }),
    E.stepEnd(1500, 1, 1),
    E.stepStart(1600, 1, 2),
    E.assistant(1900, 1, 2),
    E.settledMsg(2000, {
      sender: 'child-1-fixture-0001',
      text: 'Background subagent child-1-fixture-0001 finished and will do no further work unless you send it more.\nIts closing message: done',
    }),
    E.call(2001, 1, 2, 'call-s2', 'read', { file_path: 'notes.md' }),
    E.result(2201, 1, 2, 'call-s2', 'ok'),
    E.stepEnd(2300, 1, 2),
    E.turnEnd(2400, 1),
  ],
  options: { live: true, now: at(5000) },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-subagents-0001', title: '', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: true, firstEventAt: at(1000), lastEventAt: at(2400),
    },
    totals: {
      turns: 1, durationMs: 1400, llmMs: 600, toolMs: 351, gapMs: 200, compactionMs: 0, otherMs: 249,
      llmShare: 0.4286, toolShare: 0.2507, gapShare: 0.1429, compactionShare: 0, otherShare: 0.1779,
      steps: 2, toolCalls: 2, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(2400), durationMs: 1400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 351, gapMs: 200, compactionMs: 0, otherMs: 249,
      llmShare: 0.4286, toolShare: 0.2507, gapShare: 0.1429, compactionShare: 0, otherShare: 0.1779,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(2400), durationMs: 1400, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 2,
      llmMs: 600, toolMs: 351, gapMs: 200, compactionMs: 0, otherMs: 249,
      llmShare: 0.4286, toolShare: 0.2507, gapShare: 0.1429, compactionShare: 0, otherShare: 0.1779,
      slowSteps: 0,
      breakdown: {
        llmMs: 600, toolMs: 351, gapMs: 200, compactionMs: 0, otherMs: 249,
        llmShare: 0.4286, toolShare: 0.2507, gapShare: 0.1429, compactionShare: 0, otherShare: 0.1779,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(1500), durationMs: 400, llmMs: 300, toolMs: 50, residualMs: 50,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 1, slowCalls: 0,
        calls: [{
          callId: 'call-s1', name: 'spawn_teammate', description: 'Worker one',
          argumentsPreview: 'worker-one',
          durationMs: 49, status: 'completed', startedAt: at(1401), endedAt: at(1450), isError: false, outputBytes: 4,
          timedOutToBackground: false, backgroundJobId: null, backgroundJobMs: null, category: 'other',
        }],
      },
      {
        step: 2, startedAt: at(1600), endedAt: at(2300), durationMs: 700, llmMs: 300, toolMs: 301, residualMs: 99,
        gapBeforeMs: 100, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-s2', name: 'read', description: 'notes.md', durationMs: 200, status: 'completed', startedAt: at(2001), endedAt: at(2201), category: 'other', outputBytes: 2 }],
      },
    ],
    timeline: [{ step: 1, dominant: 'llm' }, { step: 2, dominant: 'tool' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [
      { childId: 'child-1-fixture-0001', label: 'worker one', createdAt: at(1460), settledAt: at(2000), durationMs: 540, status: 'settled' },
      { childId: 'child-2-fixture-0002', label: 'worker two', createdAt: at(1470), settledAt: null, durationMs: 3530, status: 'running' },
    ],
    signals: { ...EMPTY_SIGNALS, toolOutputBytes: 6, largestOutputBytes: 4, subagentCount: 2, subagentLongestMs: 3530 },
    toolBreakdown: [
      { name: 'read', calls: 1, durationMs: 200, share: 0.8032 },
      { name: 'spawn_teammate', calls: 1, durationMs: 49, share: 0.1968 },
    ],
    findings: [
      { id: 'llm-dominated', severity: 'warn', params: { llmMs: 600, turnMs: 1400, llmShare: 0.4286, steps: 2, avgLlmMs: 300 } },
      { id: 'subagent-overlap', severity: 'info', params: { count: 2, longestMs: 3530 } },
    ],
  },
};

// ===========================================================================
// 13. gaps — one 12s idle gap; first 100ms turn-start gap is not counted
// ===========================================================================
const gapHeader = makeHeader('session-fixture-gaps-0001');
const interStepGaps = {
  name: 'inter-step-gaps',
  note: 'gap 12000 ≥ longGapMs=5000 (one gap, durationMs 12000, share 0.8824); turn-start gap 100 is not counted; info + ok',
  header: gapHeader,
  rows: [
    E.title(1050, 'Gap fixture'),
    E.turnStart(1000),
    E.stepStart(1100, 1, 1),
    E.assistant(1600, 1, 1),
    E.stepEnd(1700, 1, 1),
    E.stepStart(13700, 1, 2),
    E.assistant(14200, 1, 2),
    E.call(14201, 1, 2, 'call-g1', 'read', { file_path: 'notes.md' }),
    E.result(14401, 1, 2, 'call-g1', 'ok'),
    E.stepEnd(14500, 1, 2),
    E.turnEnd(14600, 1),
  ],
  options: { now: at(100000), live: false },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-gaps-0001', title: 'Gap fixture', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(14600),
    },
    totals: {
      turns: 1, durationMs: 13600, llmMs: 1000, toolMs: 201, gapMs: 12100, compactionMs: 0, otherMs: 299,
      llmShare: 0.0735, toolShare: 0.0148, gapShare: 0.8897, compactionShare: 0, otherShare: 0.022,
      steps: 2, toolCalls: 1, backgroundJobs: 0,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(14600), durationMs: 13600, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 1,
      llmMs: 1000, toolMs: 201, gapMs: 12100, compactionMs: 0, otherMs: 299,
      llmShare: 0.0735, toolShare: 0.0148, gapShare: 0.8897, compactionShare: 0, otherShare: 0.022,
      slowCalls: 0, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(14600), durationMs: 13600, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 2, toolCalls: 1,
      llmMs: 1000, toolMs: 201, gapMs: 12100, compactionMs: 0, otherMs: 299,
      llmShare: 0.0735, toolShare: 0.0148, gapShare: 0.8897, compactionShare: 0, otherShare: 0.022,
      slowSteps: 0,
      breakdown: {
        llmMs: 1000, toolMs: 201, gapMs: 12100, compactionMs: 0, otherMs: 299,
        llmShare: 0.0735, toolShare: 0.0148, gapShare: 0.8897, compactionShare: 0, otherShare: 0.022,
      },
    },
    steps: [
      {
        step: 1, startedAt: at(1100), endedAt: at(1700), durationMs: 600, llmMs: 500, toolMs: 0, residualMs: 100,
        gapBeforeMs: 100, gapBeforeKind: 'turn-start', callCount: 0, slowCalls: 0, calls: [],
      },
      {
        step: 2, startedAt: at(13700), endedAt: at(14500), durationMs: 800, llmMs: 500, toolMs: 201, residualMs: 99,
        gapBeforeMs: 12000, gapBeforeKind: 'idle', callCount: 1, slowCalls: 0,
        calls: [{ callId: 'call-g1', name: 'read', description: 'notes.md', durationMs: 200, status: 'completed', startedAt: at(14201), endedAt: at(14401), category: 'other', outputBytes: 2 }],
      },
    ],
    timeline: [{ step: 1, dominant: 'llm' }, { step: 2, dominant: 'gap' }],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: { ...EMPTY_SIGNALS, toolOutputBytes: 2, largestOutputBytes: 2 },
    toolBreakdown: [{ name: 'read', calls: 1, durationMs: 200, share: 1 }],
    findings: [
      { id: 'inter-step-gaps', severity: 'info', params: { count: 1, durationMs: 12000, share: 0.8824 } },
      { id: 'ok', severity: 'ok', params: { turnMs: 13600, steps: 2, llmShare: 0.0735, toolShare: 0.0148 } },
    ],
  },
};

// ===========================================================================
// 14. top-cap — 12 sequential slow calls; top=5 caps slowCalls and backgroundJobs only
// ===========================================================================
const topHeader = makeHeader('session-fixture-top-0001');
const topRows = [E.title(1050, 'Top cap'), E.turnStart(1000)];
const topSteps = [];
const topSlowCalls = [];
const topJobs = [];
const STEP_LEN = 31511;
const STEP_STRIDE = STEP_LEN + 100;
for (let i = 1; i <= 12; i += 1) {
  const s = 1100 + (i - 1) * STEP_STRIDE;
  const a = s + 500;
  const c = s + 501;
  const reg = s + 502;
  const r = s + 31501;
  const settledEvent = s + 31502;
  const e = s + 31511;
  const callId = `call-top-${i}`;
  const jobId = `pwsh-top-${i}`;
  topRows.push(
    E.stepStart(s, 1, i),
    E.assistant(a, 1, i),
    E.call(c, 1, i, callId, 'pwsh', { description: 'Write output', command: "Write-Output 'n'" }),
    E.jobReg(reg, { jobId, callId, label: "Write-Output 'n'" }),
    E.result(r, 1, i, callId, 'ok'),
    E.jobSettled(settledEvent, { jobId, callId, startedAt: reg, finishedAt: r, label: "Write-Output 'n'" }),
    E.stepEnd(e, 1, i),
  );
  topSteps.push({
    turn: 1, step: i, startedAt: at(s), endedAt: at(e), durationMs: STEP_LEN, llmMs: 500, toolMs: 31001, residualMs: 10,
    gapBeforeMs: 100, gapBeforeKind: i === 1 ? 'turn-start' : 'idle', callCount: 1, slowCalls: 1,
    calls: [{
      callId, name: 'pwsh', description: 'Write output', argumentsPreview: "Write-Output 'n'",
      durationMs: 31000, status: 'completed', startedAt: at(c), endedAt: at(r), isError: false, outputBytes: 2,
      timedOutToBackground: false, backgroundJobId: jobId, backgroundJobMs: 30999, category: 'other',
    }],
  });
  if (i <= 5) {
    topSlowCalls.push({
      callId, step: i, name: 'pwsh', description: 'Write output', argumentsPreview: "Write-Output 'n'",
      durationMs: 31000, startedAt: at(c), endedAt: at(r), status: 'completed', isError: false, outputBytes: 2,
      timedOutToBackground: false, backgroundJobId: jobId, backgroundJobMs: 30999, category: 'other',
    });
    topJobs.push({
      jobId, toolCallId: callId, step: i, kind: 'pwsh', label: "Write-Output 'n'",
      startedAt: at(reg), endedAt: at(r), durationMs: 30999, status: 'completed', movedToBackground: false,
      foregroundWaitMs: 31000, extraMs: 0, overlapsSteps: 0,
    });
  }
}
topRows.push(E.turnEnd(380422, 1));
const topCap = {
  name: 'top-cap',
  note: '12 slow calls (31s each); top=5: primary.slowCalls and primary.backgroundJobs capped to 5, signals/turns report 12; order tie-break by startedAt',
  header: topHeader,
  rows: topRows,
  options: { now: at(400000), live: false, top: 5 },
  expect: {
    selection: { primaryTurn: 1, requestedTurn: null, reason: 'only' },
    session: {
      id: 'session-fixture-top-0001', title: 'Top cap', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(1000), lastEventAt: at(380422),
    },
    totals: {
      turns: 1, durationMs: 379422, llmMs: 6000, toolMs: 372012, gapMs: 1200, compactionMs: 0, otherMs: 210,
      llmShare: 0.0158, toolShare: 0.9805, gapShare: 0.0032, compactionShare: 0, otherShare: 0.0006,
      steps: 12, toolCalls: 12, backgroundJobs: 12,
    },
    turns: [{
      turn: 1, startedAt: at(1000), endedAt: at(380422), durationMs: 379422, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 12, toolCalls: 12,
      llmMs: 6000, toolMs: 372012, gapMs: 1200, compactionMs: 0, otherMs: 210,
      llmShare: 0.0158, toolShare: 0.9805, gapShare: 0.0032, compactionShare: 0, otherShare: 0.0006,
      slowCalls: 12, slowSteps: 0,
    }],
    primary: {
      turn: 1, startedAt: at(1000), endedAt: at(380422), durationMs: 379422, inProgress: false,
      status: 'completed', reasonKind: 'completed', idleBeforeMs: 1000, steps: 12, toolCalls: 12,
      llmMs: 6000, toolMs: 372012, gapMs: 1200, compactionMs: 0, otherMs: 210,
      llmShare: 0.0158, toolShare: 0.9805, gapShare: 0.0032, compactionShare: 0, otherShare: 0.0006,
      slowSteps: 0,
      breakdown: {
        llmMs: 6000, toolMs: 372012, gapMs: 1200, compactionMs: 0, otherMs: 210,
        llmShare: 0.0158, toolShare: 0.9805, gapShare: 0.0032, compactionShare: 0, otherShare: 0.0006,
      },
    },
    steps: topSteps,
    timeline: topSteps.map((step) => ({ step: step.step, dominant: 'tool' })),
    slowCalls: topSlowCalls,
    backgroundJobs: topJobs,
    compactions: [],
    subagents: [],
    signals: {
      ...EMPTY_SIGNALS,
      slowToolCount: 12, slowToolMs: 372000, slowToolShare: 0.9804,
      shellCalls: 12, shellMs: 372000,
      backgroundJobCount: 12, backgroundJobMs: 371988,
      toolOutputBytes: 24, largestOutputBytes: 2,
    },
    toolBreakdown: [{ name: 'pwsh', calls: 12, durationMs: 372000, share: 1 }],
    findings: [
      { id: 'tool-dominated', severity: 'critical', params: { toolMs: 372012, turnMs: 379422, toolShare: 0.9805, llmMs: 6000, llmShare: 0.0158, gapMs: 1410, gapShare: 0.0037 } },
      { id: 'slow-tools', severity: 'critical', params: { thresholdMs: 30000, count: 12, durationMs: 372000, share: 0.9804 } },
    ],
    variants: { topOne: 1, topFifty: 50 },
  },
};

// ===========================================================================
// 15. empty — header + title, no turn/start; primary null, [empty] only
// ===========================================================================
const emptyHeader = makeHeader('session-fixture-empty-0001');
const empty = {
  name: 'empty',
  note: 'no turn/start: primary null, selection.reason none, findings=[empty] only (no ok); title still read',
  header: emptyHeader,
  rows: [E.title(500, 'Empty but titled')],
  options: { now: at(10000), live: false },
  expect: {
    selection: { primaryTurn: null, requestedTurn: null, reason: 'none' },
    session: {
      id: 'session-fixture-empty-0001', title: 'Empty but titled', cwd: 'C:\\fixture', createdAt: T0,
      agentPreset: 'standard', origin: '', parentSession: '', live: false, firstEventAt: at(500), lastEventAt: at(500),
    },
    totals: ZERO_TOTALS,
    turns: [],
    primary: null,
    steps: [],
    timeline: [],
    slowCalls: [],
    backgroundJobs: [],
    compactions: [],
    subagents: [],
    signals: { ...EMPTY_SIGNALS },
    toolBreakdown: [],
    findings: [{ id: 'empty', severity: 'info', params: {} }],
  },
};

export const fixtures = [normal, replay, timeout, killed, errors, openLive, openPersisted, openWaiting, multiTurn, largeOutputs, llmDominated, subagents, interStepGaps, topCap, empty];
export const namedFixtures = Object.fromEntries(fixtures.map((fixture) => [fixture.name, fixture]));
export { ZERO_TOTALS, EMPTY_SIGNALS };
