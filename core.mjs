/**
 * Session Doctor core — pure, dependency-free analyzer for DSH session logs.
 *
 * Entry points:
 *   analyzeSession(snapshot, options) -> report (sync)
 *   renderMarkdown(report) -> string
 *   resolveSessionQuery(records, query) -> {ok,id,live} | {ok:false,code,message,candidates?}
 *
 * `snapshot` is what `ctx.sessionQuery.readSession(id)` returns: `{ session, events }`
 * (an array of events is also accepted). The report schema is documented in
 * docs/CONTRACT.md; keep the two in sync.
 */

export const SCHEMA_VERSION = 1;
export const ENDPOINT_PATH = '/api/session-doctor';
export const TOOL_NAME = 'session_doctor';
export const SCHEMA_VERSION_FOR_REPORT = SCHEMA_VERSION;

export const DEFAULT_THRESHOLDS = Object.freeze({
  slowToolMs: 30000,
  slowStepMs: 60000,
  longGapMs: 5000,
});

export const LARGE_OUTPUT_BYTES = 32 * 1024;
export const MAX_TOP = 50;
export const DEFAULT_TOP = 10;

const SHELL_TOOLS = new Set(['pwsh', 'powershell', 'bash', 'shell', 'sh', 'zsh', 'cmd']);
const CONTENT_TOOLS = new Set(['grep', 'glob', 'web_search', 'web_fetch']);
const TIMEOUT_RE = /still running after\s+\d+\s*ms[^\n]*?moved to background job\s+([A-Za-z0-9_.-]+)/i;
const BACKGROUND_JOB_RE = /moved to background job\s+([A-Za-z0-9_.-]+)/i;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function num(value, fallback = 0) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function int(value, fallback = 0) {
  return Math.round(num(value, fallback));
}

function clamp(value, lo, hi) {
  return Math.min(Math.max(value, lo), hi);
}

function round4(value) {
  return Math.round((Number.isFinite(value) ? value : 0) * 10000) / 10000;
}

function shareOf(part, total) {
  return total > 0 ? round4(part / total) : 0;
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function truncate(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
}

function byteLength(text) {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).byteLength;
  return String(text).length * 2;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block && typeof block.text === 'string' && (block.type === 'text' || block.type === undefined)) {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatDateTime(ms) {
  const d = new Date(num(ms, 0));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatClock(ms) {
  const d = new Date(num(ms, 0));
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Human duration in Chinese, e.g. 27分54秒 / 16.5秒 / 725毫秒. */
export function formatDuration(ms) {
  const value = num(ms, 0);
  if (value <= 0) return '0秒';
  if (value < 1000) return `${Math.round(value)}毫秒`;
  if (value < 60000) {
    const seconds = value / 1000;
    return `${seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 10) / 10}秒`;
  }
  const totalSeconds = Math.round(value / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}小时${pad2(minutes)}分${pad2(seconds)}秒`;
  return `${minutes}分${pad2(seconds)}秒`;
}

export function formatPercent(share) {
  return `${(num(share, 0) * 100).toFixed(1)}%`;
}

// ---------------------------------------------------------------------------
// Session id resolution (exact, unique prefix, bare subagent id)
// ---------------------------------------------------------------------------

/**
 * @param {Array<{header?:{id?:string}, live?:boolean, id?:string}>} records
 * @param {string} query
 */
export function resolveSessionQuery(records, query) {
  const raw = typeof query === 'string' ? query.trim() : '';
  if (!raw) return { ok: false, code: 'BAD_REQUEST', message: '缺少会话 ID' };
  if (raw.length > 256) return { ok: false, code: 'BAD_REQUEST', message: '会话 ID 过长' };

  const entries = [];
  const seen = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!isRecord(record)) continue;
    const header = isRecord(record.header) ? record.header : record;
    const id = typeof header.id === 'string' ? header.id : typeof record.id === 'string' ? record.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, live: record.live === true });
  }

  const exact = entries.find((entry) => entry.id === raw);
  if (exact) return { ok: true, id: exact.id, live: exact.live };

  if (raw.length < 4) {
    return { ok: false, code: 'BAD_REQUEST', message: '会话 ID 前缀至少需要 4 个字符' };
  }
  const sessionPrefix = raw.startsWith('session-') ? raw : `session-${raw}`;
  const matches = entries.filter(
    (entry) => entry.id.startsWith(sessionPrefix) || entry.id.startsWith(raw),
  );
  if (matches.length === 0) {
    return { ok: false, code: 'SESSION_NOT_FOUND', message: `找不到会话：${raw}` };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_SESSION',
      message: `会话 ID 前缀匹配到 ${matches.length} 个会话，请提供更长的 ID`,
      candidates: matches.slice(0, 10).map((entry) => entry.id),
    };
  }
  return { ok: true, id: matches[0].id, live: matches[0].live };
}

// ---------------------------------------------------------------------------
// Thresholds / options
// ---------------------------------------------------------------------------

export function normalizeThresholds(raw) {
  const source = isRecord(raw) ? raw : {};
  const out = { ...DEFAULT_THRESHOLDS };
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value > 0) out[key] = Math.round(value);
  }
  return out;
}

function parseTurnOption(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') throw codedError('BAD_REQUEST', 'turn 必须是正整数');
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw codedError('BAD_REQUEST', 'turn 必须是正整数');
  return n;
}

function parseTopOption(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_TOP;
  if (typeof value === 'boolean') throw codedError('BAD_REQUEST', 'top 必须是 1-50 的整数');
  const n = Number(value);
  if (!Number.isFinite(n)) throw codedError('BAD_REQUEST', 'top 必须是 1-50 的整数');
  return clamp(Math.round(n), 1, MAX_TOP);
}

// ---------------------------------------------------------------------------
// Tool-call classification
// ---------------------------------------------------------------------------

function shellCommand(parsed) {
  if (!isRecord(parsed)) return '';
  if (typeof parsed.command === 'string') return parsed.command;
  if (typeof parsed.cmd === 'string') return parsed.cmd;
  if (typeof parsed.script === 'string') return parsed.script;
  return '';
}

/**
 * Split a shell command at top-level `;` and newlines (keeping parentheses/braces
 * groups together) so each Get-Content invocation can be judged locally.
 */
function splitTopLevelStatements(command) {
  const text = String(command ?? '');
  const out = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    if ((ch === ';' || ch === '\n') && depth === 0) {
      if (current.trim()) out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current);
  return out;
}

function hasBoundReadParam(text) {
  return /-(?:TotalCount|First|Head|Tail)\b/i.test(text);
}

/** Local per-invocation whole-file read check (see CONTRACT classification). */
function hasWholeFileRead(command) {
  for (const statement of splitTopLevelStatements(command)) {
    const gcRe = /\b(?:Get-Content|gc)\b/gi;
    let match;
    while ((match = gcRe.exec(statement)) !== null) {
      const rest = statement.slice(match.index);
      if (hasBoundReadParam(rest)) continue;
      if (/\|/.test(rest)) continue; // directly piped => streams; not a whole-file load
      return true;
    }
    if (/\b(?:ReadAllLines|ReadAllText|readFileSync)\b/.test(statement)) return true;
    const catMatch = /(?:^|[;&|]\s*)(?:cat|type)\s+(?!-)[^\r\n|]+/i.exec(statement);
    if (catMatch && !/\|\s*(?:head|tail)\b/i.test(statement)) return true;
  }
  return false;
}

function isRecursiveFsScan(command) {
  return (
    /Get-ChildItem[^\r\n]*(?:-Recurse\b|\s-r\b)/i.test(command) ||
    /\bdir\s+\/s\b/i.test(command) ||
    /\bfind\s+[^\r\n]*(?:-name|-path)\b/i.test(command) ||
    /\bgrep\s+[^\r\n]*-[A-Za-z]*r[A-Za-z]*\b/.test(command)
  );
}

export function classifyToolCall(name, parsedArguments) {
  const tool = String(name ?? '').toLowerCase();
  if (SHELL_TOOLS.has(tool)) {
    const command = shellCommand(parsedArguments);
    if (!command) return 'other';
    if (isRecursiveFsScan(command)) return 'recursive-fs-scan';
    if (hasWholeFileRead(command)) return 'whole-log-read';
    if (/(?:^|[;&|]\s*)git\s+/i.test(command)) return 'git-state';
    if (/\b(?:Select-String|findstr|rg|grep)\b/i.test(command)) return 'content-search';
    return 'other';
  }
  if (CONTENT_TOOLS.has(tool)) return 'content-search';
  return 'other';
}

const PUSH_JOB_MIN_MS = 5000;
const PRE_PUSH_RE = /\bpre[-_]push\b/i;

/**
 * Classify a call as an explicit wait/poll, independently of the tool category.
 * This is what turns "tool time is high" into "the agent spent N minutes
 * sleeping/polling": a `Start-Sleep` command can also be a git/content call for
 * the generic categories, and a job_output(wait:true) is otherwise invisible.
 */
function waitCallKind(call) {
  const tool = String(call.name ?? '').toLowerCase();
  if (tool === 'wait_agent') return 'wait_agent';
  if (tool === 'job_output') {
    return isRecord(call.parsedArguments) && call.parsedArguments.wait === true ? 'job_output' : '';
  }
  if (!SHELL_TOOLS.has(tool)) return '';
  const command = shellCommand(call.parsedArguments);
  if (/\bStart-Sleep\b/i.test(command)) return 'sleep';
  if (/(?:^|[;&|()\s])sleep\s+\d/i.test(command)) return 'sleep';
  return '';
}

function isGitPushCall(call) {
  if (!SHELL_TOOLS.has(String(call.name ?? '').toLowerCase())) return false;
  return /(?:^|[\r\n;&|])\s*git\s+push\b/i.test(shellCommand(call.parsedArguments));
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getArgumentString(parsed, keys) {
  if (!isRecord(parsed)) return '';
  for (const key of keys) {
    const value = parsed[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function describeCall(name, parsed, raw) {
  const tool = String(name ?? '').toLowerCase();
  let description = getArgumentString(parsed, ['description', 'title']);
  if (!description) {
    if (tool === 'read') description = getArgumentString(parsed, ['file_path', 'path']);
    else if (tool === 'grep') {
      const pattern = getArgumentString(parsed, ['pattern', 'query']);
      const path = getArgumentString(parsed, ['path', 'file_path']);
      description = pattern ? (path ? `${pattern} @ ${path}` : pattern) : path;
    } else if (tool === 'glob') description = getArgumentString(parsed, ['pattern']);
    else if (tool === 'web_search') description = getArgumentString(parsed, ['query']);
    else if (tool === 'web_fetch') description = getArgumentString(parsed, ['url']);
    else if (tool === 'send_message') description = getArgumentString(parsed, ['target']);
    else if (tool === 'job_output') description = getArgumentString(parsed, ['job_id']);
    else if (tool === 'spawn_teammate') description = getArgumentString(parsed, ['name']);
    else if (tool === 'team_task_get' || tool === 'team_task_update') description = getArgumentString(parsed, ['task_id']);
  }
  if (!description && parsed) {
    const preview = getArgumentString(parsed, ['command', 'file_path', 'path', 'pattern', 'query', 'url']);
    description = preview;
  }
  if (!description && typeof raw === 'string') description = raw;
  return truncate(oneLine(description), 160);
}

function argumentsPreview(name, parsed, raw) {
  let preview = '';
  if (isRecord(parsed)) {
    preview = getArgumentString(parsed, ['command', 'cmd', 'script']);
    if (!preview) preview = getArgumentString(parsed, ['file_path', 'path', 'pattern', 'query', 'url', 'job_id', 'target', 'name']);
    if (!preview) {
      try {
        preview = JSON.stringify(parsed);
      } catch {
        preview = '';
      }
    }
  }
  if (!preview && typeof raw === 'string') preview = raw;
  return truncate(oneLine(preview), 240);
}

// ---------------------------------------------------------------------------
// Timing / per-turn analysis
// ---------------------------------------------------------------------------

function buildJobMap(events) {
  const jobs = new Map();
  for (const event of events) {
    if (event.type === 'job/registered') {
      const data = isRecord(event.data) ? event.data : {};
      const jobId = typeof data.jobId === 'string' ? data.jobId : '';
      if (!jobId) continue;
      const toolCall = isRecord(data.toolCall) ? data.toolCall : null;
      jobs.set(jobId, {
        jobId,
        kind: typeof data.kind === 'string' ? data.kind : '',
        label: typeof data.label === 'string' ? data.label : '',
        toolCallId: toolCall && typeof toolCall.callId === 'string' ? toolCall.callId : null,
        startedAt: num(data.startedAt, event.time),
        registeredIndex: event._i,
        registeredTime: event.time,
        finishedAt: null,
        settledIndex: null,
        settledTime: null,
        status: 'running',
      });
    } else if (event.type === 'job/settled') {
      const data = isRecord(event.data) ? event.data : {};
      const jobId = typeof data.jobId === 'string' ? data.jobId : '';
      const job = jobs.get(jobId);
      if (!job) continue;
      if (job.settledIndex === null || event._i < job.settledIndex) {
        job.settledIndex = event._i;
        job.settledTime = event.time;
        job.finishedAt = num(data.finishedAt, event.time);
        job.status = typeof data.status === 'string' ? data.status : 'completed';
      }
    }
  }
  return jobs;
}

function collectSubagentSettlements(events) {
  const settlements = [];
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : [];
      for (const message of inserted) {
        const source = isRecord(message?.source) ? message.source : null;
        if (source?.kind !== 'subagent-settled') continue;
        const text = `${source.summary ?? ''}\n${contentText(message.content)}`;
        settlements.push({
          time: event.time,
          sender: typeof source.senderSessionId === 'string' ? source.senderSessionId : '',
          text,
        });
      }
    } else if (event.type === 'user/message') {
      const source = isRecord(event.data?.source) ? event.data.source : null;
      if (source?.kind !== 'subagent-settled') continue;
      const text = `${source.summary ?? ''}\n${contentText(event.data?.content)}`;
      settlements.push({
        time: event.time,
        sender: typeof source.senderSessionId === 'string' ? source.senderSessionId : '',
        text,
      });
    } else if (event.type === 'subagent-settled') {
      const data = isRecord(event.data) ? event.data : {};
      settlements.push({
        time: event.time,
        sender: typeof data.senderSessionId === 'string' ? data.senderSessionId : typeof data.childId === 'string' ? data.childId : '',
        text: JSON.stringify(data),
      });
    }
  }
  return settlements;
}

function findSettlement(settlements, childId) {
  let best = null;
  for (const item of settlements) {
    if (item.sender && item.sender !== childId) continue;
    if (!item.sender && !item.text.includes(childId)) continue;
    if (!item.sender && item.sender !== childId && !item.text.includes(childId)) continue;
    if (item.sender === childId || item.text.includes(childId)) {
      if (best === null || item.time < best) best = item.time;
    }
  }
  return best;
}

function analyzeTurn(raw, context) {
  const {
    turnInProgress,
    turnStart,
    turnEnd,
    thresholds,
    jobMap,
    settlements,
    reportEnd,
    idleBeforeMs,
  } = context;
  const events = raw.events;
  const rawEndI = raw.endI ?? (events.length ? events[events.length - 1]._i : raw.startI);

  // Job durations use the job's own recorded bounds; a job still running at the
  // report end is measured up to that snapshot. The call serializers below read
  // `backgroundJobMs` from these job records, so derive it before they run.
  for (const job of jobMap.values()) {
    job.durationMs = Math.max(0, (job.finishedAt ?? reportEnd) - job.startedAt);
  }

  // ---- steps ------------------------------------------------------------
  const stepStartEvents = events.filter((event) => event.type === 'step/start');
  const stepDefs = [];
  if (stepStartEvents.length === 0) {
    if (events.length > 0) {
      stepDefs.push({
        step: 1,
        startEvent: null,
        startI: raw.startI,
        startTime: turnStart,
        implicit: true,
      });
    }
  } else {
    stepStartEvents.forEach((event, index) => {
      const data = isRecord(event.data) ? event.data : {};
      stepDefs.push({
        step: Number.isInteger(data.step) ? data.step : index + 1,
        startEvent: event,
        startI: event._i,
        startTime: event.time,
        implicit: false,
      });
    });
  }

  const steps = [];
  for (let index = 0; index < stepDefs.length; index += 1) {
    const def = stepDefs[index];
    const nextDef = stepDefs[index + 1] ?? null;
    let endEvent = null;
    if (!def.implicit) {
      endEvent = events.find(
        (event) =>
          event._i > def.startI &&
          event.type === 'step/end' &&
          Number(event.data?.step) === def.step,
      );
    }
    let stepEnd;
    let endI;
    let hasEnd = Boolean(endEvent);
    if (def.implicit) {
      stepEnd = turnEnd;
      endI = rawEndI;
      hasEnd = !turnInProgress;
    } else if (endEvent) {
      stepEnd = endEvent.time;
      endI = endEvent._i;
    } else if (nextDef) {
      stepEnd = nextDef.startTime;
      endI = nextDef.startI - 1;
      hasEnd = true;
    } else {
      stepEnd = turnEnd;
      endI = rawEndI;
    }
    stepEnd = clamp(stepEnd, def.startTime, turnEnd);
    const inProgress = !hasEnd && turnInProgress && !nextDef;
    const stepEvents = events.filter((event) => event._i >= def.startI && event._i <= endI);
    steps.push({
      index,
      step: def.step,
      startI: def.startI,
      endI,
      startedAt: def.startTime,
      endedAt: stepEnd,
      inProgress,
      events: stepEvents,
      implicit: def.implicit,
    });
  }

  // ---- calls and results -------------------------------------------------
  const resultsByCallId = new Map();
  for (const event of events) {
    if (event.type !== 'tool/result') continue;
    const data = isRecord(event.data) ? event.data : {};
    const message = isRecord(data.message) ? data.message : {};
    const callId = typeof message.toolCallId === 'string'
      ? message.toolCallId
      : typeof data.toolCallId === 'string'
        ? data.toolCallId
        : '';
    if (!callId) continue;
    if (!resultsByCallId.has(callId)) resultsByCallId.set(callId, []);
    resultsByCallId.get(callId).push(event);
  }

  const calls = [];
  for (const step of steps) {
    for (const event of step.events) {
      if (event.type !== 'tool/call') continue;
      const data = isRecord(event.data) ? event.data : {};
      const callId = typeof data.callId === 'string' && data.callId
        ? data.callId
        : `call@${event._i}`;
      const name = typeof data.name === 'string' ? data.name : '';
      const rawArguments = data.arguments;
      const parsedArguments = parseArguments(rawArguments);
      const candidates = resultsByCallId.get(callId) ?? [];
      const resultEvent = candidates.find((candidate) => candidate._i > event._i) ?? null;
      const resultData = resultEvent && isRecord(resultEvent.data) ? resultEvent.data : {};
      const resultMessage = isRecord(resultData.message) ? resultData.message : {};
      const resultText = resultEvent ? contentText(resultMessage.content) : '';
      const timeoutMatch = resultEvent ? TIMEOUT_RE.exec(resultText) : null;
      const timeoutJobId = timeoutMatch ? timeoutMatch[1] : (resultEvent && BACKGROUND_JOB_RE.exec(resultText)?.[1]) || null;
      const timedOutToBackground = Boolean(timeoutMatch) || /moved to background job/i.test(resultText);
      const isError = resultEvent ? resultMessage.isError === true : false;
      let status;
      if (!resultEvent) status = 'pending';
      else if (timedOutToBackground) status = 'timeout-background';
      else if (isError) status = 'error';
      else status = 'completed';
      const endedAt = resultEvent ? resultEvent.time : step.endedAt;
      const startedAt = event.time;
      const durationMs = resultEvent
        ? Math.max(0, endedAt - startedAt)
        : Math.max(0, step.endedAt - startedAt);
      const outputBytes = resultEvent ? byteLength(resultText) : 0;
      calls.push({
        callId,
        name,
        step: step.step,
        stepIndex: step.index,
        parsedArguments,
        rawArguments,
        description: describeCall(name, parsedArguments, rawArguments),
        argumentsPreview: argumentsPreview(name, parsedArguments, rawArguments),
        category: classifyToolCall(name, parsedArguments),
        startedAt,
        endedAt,
        durationMs,
        status,
        isError,
        outputBytes,
        resultEvent,
        timedOutToBackground,
        timeoutJobId,
        resultText,
        stepRef: step,
      });
    }
  }

  // Attach job ids to calls (job registered for the model tool call).
  const jobByCallId = new Map();
  for (const job of jobMap.values()) {
    if (job.toolCallId && !jobByCallId.has(job.toolCallId)) jobByCallId.set(job.toolCallId, job);
  }
  for (const call of calls) {
    const job = jobByCallId.get(call.callId) ?? (call.timeoutJobId ? jobMap.get(call.timeoutJobId) : null);
    call.job = job ?? null;
  }

  // ---- step timing buckets ----------------------------------------------
  const slowCallThreshold = thresholds.slowToolMs;
  const stepListInternal = [];
  for (const step of steps) {
    const assistantEvent = step.events.find((event) => event.type === 'assistant/message') ?? null;
    const stepCalls = calls.filter((call) => call.stepIndex === step.index);
    const pendingCalls = stepCalls.filter((call) => call.status === 'pending');
    const stepStart = step.startedAt;
    const stepEnd = step.endedAt;
    let llmMs = 0;
    let toolMs = 0;
    let residualMs = 0;
    let waitEnd = stepStart;
    let assistantTime = assistantEvent ? clamp(assistantEvent.time, stepStart, stepEnd) : null;
    if (assistantTime === null && step.inProgress) {
      // Waiting for the first model response of an open step — attribute to llmMs.
      llmMs = Math.max(0, stepEnd - stepStart);
      waitEnd = stepEnd;
    } else {
      const assistantBase = assistantTime === null ? stepStart : assistantTime;
      if (assistantTime !== null) llmMs = Math.max(0, assistantTime - stepStart);
      if (pendingCalls.length > 0) {
        waitEnd = stepEnd;
      } else {
        let latestResult = null;
        for (const call of stepCalls) {
          if (call.resultEvent) {
            latestResult = latestResult === null ? call.resultEvent.time : Math.max(latestResult, call.resultEvent.time);
          }
        }
        waitEnd = latestResult === null
          ? assistantBase
          : clamp(Math.max(assistantBase, latestResult), assistantBase, stepEnd);
      }
      toolMs = Math.max(0, waitEnd - assistantBase);
      residualMs = Math.max(0, stepEnd - Math.max(assistantBase, waitEnd));
    }
    const callOutputs = stepCalls.map((call) => ({
      callId: call.callId,
      name: call.name,
      description: call.description,
      durationMs: call.durationMs,
      status: call.status,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      isError: call.isError,
      outputBytes: call.outputBytes,
      timedOutToBackground: call.timedOutToBackground,
      backgroundJobId: call.job ? call.job.jobId : call.timeoutJobId ?? null,
      backgroundJobMs: call.job ? call.job.durationMs : null,
      category: call.category,
      argumentsPreview: call.argumentsPreview,
    }));
    stepListInternal.push({
      index: step.index,
      step: step.step,
      startedAt: step.startedAt,
      endedAt: step.endedAt,
      durationMs: Math.max(0, stepEnd - stepStart),
      inProgress: step.inProgress,
      llmMs,
      toolMs,
      residualMs,
      gapBeforeMs: 0,
      gapBeforeKind: '',
      gapBeforeIdleMs: 0,
      gapBeforeCompactionMs: 0,
      callCount: stepCalls.length,
      slowCalls: stepCalls.filter((call) => call.durationMs >= slowCallThreshold).length,
      calls: callOutputs,
    });
  }

  // ---- compactions -------------------------------------------------------
  const compactionMap = new Map();
  for (const event of events) {
    const data = isRecord(event.data) ? event.data : {};
    if (event.type === 'compaction/start') {
      const id = typeof data.compactionId === 'string' ? data.compactionId : `compaction@${event._i}`;
      compactionMap.set(id, {
        compactionId: id,
        startedAt: event.time,
        endedAt: null,
        summaryChars: 0,
        startEvent: event,
      });
    } else if (event.type === 'compaction/end') {
      const id = typeof data.compactionId === 'string' ? data.compactionId : '';
      const item = compactionMap.get(id);
      if (item) item.endedAt = event.time;
    } else if (event.type === 'compaction/summary') {
      const id = typeof data.compactionId === 'string' ? data.compactionId : '';
      const item = compactionMap.get(id);
      if (item) {
        item.summary = contentText(data.summary ?? data.content);
      }
    }
  }
  const compactions = [...compactionMap.values()].map((item) => {
    const endedAt = item.endedAt ?? turnEnd;
    return {
      compactionId: item.compactionId,
      startedAt: item.startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - item.startedAt),
      summaryChars: item.summary ? item.summary.length : 0,
      start: item.startedAt,
      end: endedAt,
    };
  });

  function overlapWithCompactions(from, to) {
    if (to <= from) return 0;
    let total = 0;
    for (const compaction of compactions) {
      const left = Math.max(from, compaction.start);
      const right = Math.min(to, compaction.end);
      if (right > left) total += right - left;
    }
    return total;
  }

  // ---- gaps / residual / tail / identity ---------------------------------
  let gapMs = 0;
  let compactionMs = 0;
  let previousEnd = turnStart;
  for (let i = 0; i < stepListInternal.length; i += 1) {
    const step = stepListInternal[i];
    const gapStart = Math.max(previousEnd, turnStart);
    const gapDur = Math.max(0, step.startedAt - gapStart);
    const compOverlap = overlapWithCompactions(gapStart, step.startedAt);
    const idlePart = Math.max(0, gapDur - compOverlap);
    step.gapBeforeMs = gapDur;
    step.gapBeforeCompactionMs = compOverlap;
    step.gapBeforeIdleMs = idlePart;
    if (gapDur <= 0) step.gapBeforeKind = '';
    else if (compOverlap > 0) step.gapBeforeKind = 'compaction';
    else if (i === 0) step.gapBeforeKind = 'turn-start';
    else step.gapBeforeKind = 'idle';
    gapMs += gapDur;
    compactionMs += compOverlap;
    previousEnd = Math.max(previousEnd, step.endedAt);
  }
  const lastStepEnd = stepListInternal.length > 0
    ? stepListInternal[stepListInternal.length - 1].endedAt
    : turnStart;
  const tail = Math.max(0, turnEnd - lastStepEnd);
  const tailCompaction = overlapWithCompactions(lastStepEnd, turnEnd);
  const residualSum = stepListInternal.reduce((sum, step) => sum + step.residualMs, 0);
  const totalLlmMs = stepListInternal.reduce((sum, step) => sum + step.llmMs, 0);
  const totalToolMs = stepListInternal.reduce((sum, step) => sum + step.toolMs, 0);

  if (stepListInternal.length === 0) {
    // Turn with no step events: any compaction still gets its own bucket.
    const turnCompaction = overlapWithCompactions(turnStart, turnEnd);
    compactionMs = turnCompaction;
    gapMs = Math.max(0, turnEnd - turnStart - turnCompaction);
  } else {
    compactionMs += tailCompaction;
    gapMs = Math.max(0, gapMs - (compactionMs - tailCompaction));
  }
  const durationMs = Math.max(0, turnEnd - turnStart);
  let otherMs = residualSum + tail - tailCompaction;
  // Force the identity even under clock skew / overlapping steps: any delta not
  // explained by the step windows is folded into "other" (normally 0).
  const accounted = totalLlmMs + totalToolMs + gapMs + compactionMs + otherMs;
  const identityAdjustmentMs = durationMs - accounted;
  if (identityAdjustmentMs !== 0) otherMs += identityAdjustmentMs;

  // Public step list (fixed shape).
  const stepList = stepListInternal.map((step) => ({
    turn: raw.turn,
    step: step.step,
    startedAt: step.startedAt,
    endedAt: step.endedAt,
    durationMs: step.durationMs,
    inProgress: step.inProgress,
    llmMs: step.llmMs,
    toolMs: step.toolMs,
    residualMs: step.residualMs,
    gapBeforeMs: step.gapBeforeMs,
    gapBeforeKind: step.gapBeforeKind,
    callCount: step.callCount,
    slowCalls: step.slowCalls,
    calls: step.calls,
  }));
  const timeline = stepList.map((step, index) => {
    const internal = stepListInternal[index];
    const buckets = [
      ['tool', step.toolMs],
      ['llm', step.llmMs],
      ['gap', internal.gapBeforeIdleMs],
      ['compaction', internal.gapBeforeCompactionMs],
      ['other', step.residualMs],
    ];
    let dominant = 'other';
    let best = -1;
    for (const [key, value] of buckets) {
      if (value > best) {
        best = value;
        dominant = key;
      }
    }
    return {
      step: step.step,
      startedAt: step.startedAt,
      endedAt: step.endedAt,
      durationMs: step.durationMs,
      dominant,
    };
  });

  // ---- jobs in this turn -------------------------------------------------
  const turnCallIds = new Set(calls.map((call) => call.callId));
  const jobList = [];
  for (const job of jobMap.values()) {
    const registeredInTurn = job.registeredIndex >= raw.startI && job.registeredIndex <= rawEndI;
    const tiedToCall = job.toolCallId && turnCallIds.has(job.toolCallId);
    if (!registeredInTurn && !tiedToCall) continue;
    const call = job.toolCallId ? calls.find((item) => item.callId === job.toolCallId) ?? null : null;
    const endedAt = job.finishedAt ?? reportEnd;
    const durationMs = Math.max(0, endedAt - job.startedAt);
    const movedToBackground = call ? call.status === 'timeout-background' : false;
    const foregroundWaitMs = call ? call.durationMs : 0;
    const extraMs = movedToBackground ? Math.max(0, durationMs - foregroundWaitMs) : 0;
    let overlapsSteps = 0;
    if (call) {
      overlapsSteps = stepListInternal.filter(
        (step) => step.index > call.stepIndex && step.startedAt < endedAt,
      ).length;
    } else {
      overlapsSteps = stepListInternal.filter((step) => step.startedAt < endedAt).length;
    }
    jobList.push({
      jobId: job.jobId,
      toolCallId: job.toolCallId,
      step: call ? call.step : null,
      kind: job.kind,
      label: truncate(oneLine(job.label), 240),
      startedAt: job.startedAt,
      endedAt,
      durationMs,
      status: job.status,
      movedToBackground,
      foregroundWaitMs,
      extraMs,
      overlapsSteps,
    });
  }
  jobList.sort((a, b) => b.durationMs - a.durationMs || a.startedAt - b.startedAt);

  // ---- subagents ---------------------------------------------------------
  const subagentMap = new Map();
  for (const event of events) {
    const data = isRecord(event.data) ? event.data : {};
    if (event.type === 'subagent/catalog') {
      const childId = typeof data.childId === 'string' ? data.childId : '';
      if (!childId) continue;
      subagentMap.set(childId, {
        childId,
        label: typeof data.label === 'string' ? data.label : '',
        createdAt: num(data.childCreatedAt, event.time),
      });
    } else if (event.type === 'team/member') {
      const member = isRecord(data.member) ? data.member : null;
      const childId = member && typeof member.id === 'string' ? member.id : '';
      if (!childId || subagentMap.has(childId)) continue;
      subagentMap.set(childId, {
        childId,
        label: typeof member.description === 'string' && member.description
          ? member.description
          : typeof member.name === 'string' ? member.name : '',
        createdAt: event.time,
      });
    }
  }
  const subagents = [...subagentMap.values()].map((item) => {
    const settledAt = findSettlement(settlements, item.childId);
    if (settledAt !== null) {
      return {
        childId: item.childId,
        label: truncate(oneLine(item.label), 160),
        createdAt: item.createdAt,
        settledAt,
        durationMs: Math.max(0, settledAt - item.createdAt),
        status: 'settled',
      };
    }
    return {
      childId: item.childId,
      label: truncate(oneLine(item.label), 160),
      createdAt: item.createdAt,
      settledAt: null,
      durationMs: Math.max(0, reportEnd - item.createdAt),
      status: 'running',
    };
  });
  subagents.sort((a, b) => a.createdAt - b.createdAt);

  // ---- slow calls / tool breakdown / signals -----------------------------
  const slowCalls = calls
    .filter((call) => call.durationMs >= slowCallThreshold)
    .sort((a, b) => b.durationMs - a.durationMs || a.startedAt - b.startedAt)
    .map((call) => ({
      callId: call.callId,
      step: call.step,
      name: call.name,
      description: call.description,
      argumentsPreview: call.argumentsPreview,
      durationMs: call.durationMs,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      status: call.status,
      isError: call.isError,
      outputBytes: call.outputBytes,
      timedOutToBackground: call.timedOutToBackground,
      backgroundJobId: call.job ? call.job.jobId : call.timeoutJobId ?? null,
      backgroundJobMs: call.job ? call.job.durationMs : null,
      category: call.category,
    }));
  const slowCallCount = slowCalls.length;
  const slowCallMs = slowCalls.reduce((sum, call) => sum + call.durationMs, 0);

  const slowSteps = stepList.filter((step) => step.durationMs >= thresholds.slowStepMs);
  const slowStepMs = slowSteps.reduce((sum, step) => sum + step.durationMs, 0);

  const toolMap = new Map();
  for (const call of calls) {
    const entry = toolMap.get(call.name) ?? { name: call.name, calls: 0, durationMs: 0 };
    entry.calls += 1;
    entry.durationMs += call.durationMs;
    toolMap.set(call.name, entry);
  }
  const totalCallMs = calls.reduce((sum, call) => sum + call.durationMs, 0);
  const toolBreakdown = [...toolMap.values()]
    .map((entry) => ({
      name: entry.name,
      calls: entry.calls,
      durationMs: entry.durationMs,
      share: shareOf(entry.durationMs, totalCallMs),
    }))
    .sort((a, b) => b.durationMs - a.durationMs || a.name.localeCompare(b.name));

  const categoryCalls = (category) => calls.filter((call) => call.category === category);
  const recursiveList = categoryCalls('recursive-fs-scan');
  const recursiveMs = recursiveList.reduce((sum, call) => sum + call.durationMs, 0);
  const wholeList = categoryCalls('whole-log-read');
  const wholeMs = wholeList.reduce((sum, call) => sum + call.durationMs, 0);
  const gitList = categoryCalls('git-state');
  const gitMs = gitList.reduce((sum, call) => sum + call.durationMs, 0);
  const shellCalls = calls.filter((call) => SHELL_TOOLS.has(call.name.toLowerCase()));
  const shellMs = shellCalls.reduce((sum, call) => sum + call.durationMs, 0);

  const timeoutCalls = calls.filter((call) => call.status === 'timeout-background');
  let timeoutForegroundMs = 0;
  let timeoutBackgroundMs = 0;
  let timeoutExtraMs = 0;
  for (const call of timeoutCalls) {
    const job = call.job;
    const backgroundMs = job ? Math.max(0, (job.finishedAt ?? reportEnd) - job.startedAt) : 0;
    const foregroundMs = call.durationMs;
    timeoutForegroundMs += foregroundMs;
    timeoutBackgroundMs += backgroundMs;
    timeoutExtraMs += Math.max(0, backgroundMs - foregroundMs);
  }
  const backgroundJobCount = jobList.length;
  const backgroundJobMs = jobList.reduce((sum, job) => sum + job.durationMs, 0);
  const backgroundOverlapSteps = jobList.reduce(
    (max, job) => (job.movedToBackground && job.extraMs > 0 ? Math.max(max, job.overlapsSteps) : max),
    0,
  );

  let toolOutputBytes = 0;
  let largestOutputBytes = 0;
  let largeOutputCount = 0;
  let largeOutputBytes = 0;
  let toolErrors = 0;
  for (const call of calls) {
    if (call.status === 'pending') continue;
    toolOutputBytes += call.outputBytes;
    if (call.outputBytes > largestOutputBytes) largestOutputBytes = call.outputBytes;
    if (call.outputBytes > LARGE_OUTPUT_BYTES) {
      largeOutputCount += 1;
      largeOutputBytes += call.outputBytes;
    }
    if (call.isError) toolErrors += 1;
  }

  const idleGaps = stepListInternal
    .map((step) => ({ step: step.step, durationMs: step.gapBeforeIdleMs }))
    .filter((gap) => gap.durationMs >= thresholds.longGapMs);
  const idleGapMs = idleGaps.reduce((sum, gap) => sum + gap.durationMs, 0);

  // ---- root-cause inputs (waiting, push jobs, broad searches) -----------
  // These are independent of the mutually exclusive tool categories above: a
  // Start-Sleep command can also be counted as a git/content call, and a push
  // job runs in the background while the agent waits for it. Causes may
  // therefore overlap; they must not be summed.
  const waitCalls = [];
  const pushAttempts = [];
  const pushJobs = [];
  let prePushMentioned = false;
  for (const call of calls) {
    const kind = waitCallKind(call);
    if (kind) {
      waitCalls.push({
        step: call.step,
        description: call.name === 'job_output' ? `job_output ${call.description}` : (call.description || call.name),
        durationMs: call.durationMs,
        kind,
      });
    }
    if (isGitPushCall(call)) {
      pushAttempts.push({ step: call.step, description: call.description || call.name });
      const job = call.job;
      if (job) {
        const jobMs = Math.max(0, (job.finishedAt ?? reportEnd) - job.startedAt);
        if (jobMs >= PUSH_JOB_MIN_MS) {
          pushJobs.push({ step: call.step, description: call.description || call.name, durationMs: jobMs, jobId: job.jobId });
        }
      }
    }
    if (!prePushMentioned && PRE_PUSH_RE.test(`${call.rawArguments ?? ''}\n${call.resultText ?? ''}`)) {
      prePushMentioned = true;
    }
  }
  waitCalls.sort((a, b) => b.durationMs - a.durationMs || a.step - b.step);
  pushJobs.sort((a, b) => b.durationMs - a.durationMs || a.step - b.step);
  const waitMs = waitCalls.reduce((sum, item) => sum + item.durationMs, 0);
  const waitKindCounts = { sleep: 0, job_output: 0, wait_agent: 0 };
  for (const item of waitCalls) waitKindCounts[item.kind] += 1;
  const pushJobMs = pushJobs.reduce((sum, item) => sum + item.durationMs, 0);
  const broadEvidence = [...recursiveList, ...wholeList]
    .sort((a, b) => b.durationMs - a.durationMs || a.step - b.step)
    .slice(0, 3)
    .map((call) => ({ step: call.step, description: call.description || call.name, durationMs: call.durationMs }));

  const shares = {
    llmShare: shareOf(totalLlmMs, durationMs),
    toolShare: shareOf(totalToolMs, durationMs),
    gapShare: shareOf(gapMs, durationMs),
    compactionShare: shareOf(compactionMs, durationMs),
    otherShare: shareOf(otherMs, durationMs),
  };

  const signals = {
    slowToolCount: slowCallCount,
    slowToolMs: slowCallMs,
    slowToolShare: shareOf(slowCallMs, durationMs),
    slowStepCount: slowSteps.length,
    slowStepMs,
    shellCalls: shellCalls.length,
    shellMs,
    recursiveFsScans: { count: recursiveList.length, durationMs: recursiveMs, share: shareOf(recursiveMs, durationMs) },
    wholeLogReads: { count: wholeList.length, durationMs: wholeMs, share: shareOf(wholeMs, durationMs) },
    gitStateCalls: { count: gitList.length, durationMs: gitMs, share: shareOf(gitMs, durationMs) },
    timeoutBackgroundCalls: {
      count: timeoutCalls.length,
      foregroundMs: timeoutForegroundMs,
      backgroundMs: timeoutBackgroundMs,
      extraMs: timeoutExtraMs,
    },
    backgroundJobCount,
    backgroundJobMs,
    backgroundOverlapSteps,
    toolOutputBytes,
    largestOutputBytes,
    toolErrors,
    compactionCount: compactions.length,
    compactionMs,
    subagentCount: subagents.length,
    subagentLongestMs: subagents.reduce((max, item) => Math.max(max, item.durationMs), 0),
  };

  const summary = {
    turn: raw.turn,
    startedAt: turnStart,
    endedAt: turnEnd,
    durationMs,
    inProgress: turnInProgress,
    status: turnInProgress ? 'in-progress' : (raw.reasonKind || 'completed'),
    reasonKind: turnInProgress ? '' : raw.reasonKind || '',
    idleBeforeMs,
    steps: stepList.length,
    toolCalls: calls.length,
    llmMs: totalLlmMs,
    toolMs: totalToolMs,
    gapMs,
    compactionMs,
    otherMs,
    ...shares,
    slowCalls: slowCallCount,
    slowSteps: slowSteps.length,
  };

  return {
    summary,
    stepList,
    timeline,
    slowCalls,
    backgroundJobs: jobList,
    compactions: compactions.map(({ start, end, ...rest }) => rest),
    subagents,
    toolBreakdown,
    signals,
    internal: {
      idleGaps,
      idleGapMs,
      largeOutputCount,
      largeOutputBytes,
      largestOutputBytes,
      identityAdjustmentMs,
      jobIds: jobList.map((job) => job.jobId),
      waitCount: waitCalls.length,
      waitMs,
      waitKindCounts,
      waitEvidence: waitCalls.slice(0, 6),
      pushAttemptCount: pushAttempts.length,
      pushJobCount: pushJobs.length,
      pushJobMs,
      pushLongestMs: pushJobs.length > 0 ? pushJobs[0].durationMs : 0,
      pushLongestStep: pushJobs.length > 0 ? pushJobs[0].step : 0,
      pushEvidence: pushJobs.slice(0, 6),
      prePushMentioned,
      broadEvidence,
    },
  };
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

function pushFinding(findings, finding) {
  findings.push(finding);
}

function buildFindings(primaryDetail, thresholds, context) {
  const summary = primaryDetail.summary;
  const signals = primaryDetail.signals;
  const internal = primaryDetail.internal;
  const turnMs = summary.durationMs;
  const llmMs = summary.llmMs;
  const toolMs = summary.toolMs;
  const gapAllMs = summary.gapMs + summary.compactionMs + summary.otherMs;
  const toolShare = summary.toolShare;
  const llmShare = summary.llmShare;
  const slowShare = signals.slowToolShare;
  const turnLabel = turnMs > 0 ? `本轮共 ${formatDuration(turnMs)}` : '本轮';

  const findings = [];

  if (toolShare >= 0.35) {
    const severity = toolShare >= 0.5 ? 'critical' : 'warn';
    pushFinding(findings, {
      id: 'tool-dominated',
      severity,
      impactMs: toolMs,
      share: toolShare,
      params: {
        toolMs,
        turnMs,
        toolShare,
        llmMs,
        llmShare,
        gapMs: gapAllMs,
        gapShare: shareOf(gapAllMs, turnMs),
      },
      title: toolShare >= 0.5 ? '工具执行占用了大部分时间' : '工具执行占比较高',
      detail: `${turnLabel}，其中工具执行 ${formatDuration(toolMs)}（${formatPercent(toolShare)}），模型推理 ${formatDuration(llmMs)}（${formatPercent(llmShare)}），其余等待/压缩/收尾合计 ${formatDuration(gapAllMs)}（${formatPercent(shareOf(gapAllMs, turnMs))}）。`,
      recommendation: '先区分耗时来源：可避免的扫描/整读改为定向读取或复用结果；必须等待的构建/校验则优化环境与流程，避免反复重跑；不要给所有命令盲目加超时。',
    });
  }

  if (llmShare >= 0.35) {
    const severity = llmShare >= 0.5 ? 'critical' : 'warn';
    pushFinding(findings, {
      id: 'llm-dominated',
      severity,
      impactMs: llmMs,
      share: llmShare,
      params: {
        llmMs,
        turnMs,
        llmShare,
        steps: summary.steps,
        avgLlmMs: summary.steps > 0 ? Math.round(llmMs / summary.steps) : 0,
      },
      title: llmShare >= 0.5 ? '模型推理占用了大部分时间' : '模型推理占比较高',
      detail: `${turnLabel}，模型推理 ${formatDuration(llmMs)}（${formatPercent(llmShare)}），共 ${summary.steps} 步，平均每步 ${formatDuration(summary.steps > 0 ? llmMs / summary.steps : 0)}；工具执行 ${formatDuration(toolMs)}（${formatPercent(toolShare)}）。`,
      recommendation: '考虑降低推理强度或改用更快的模型、合并步骤、减少超大上下文与大输出；同时检查是否存在长上下文重试或推理服务排队。',
    });
  }

  if (signals.slowToolCount >= 1) {
    const severity = slowShare >= 0.4 ? 'critical' : 'warn';
    const topCall = primaryDetail.slowCalls[0];
    const topText = topCall
      ? `最慢一次是「${truncate(topCall.description || topCall.name, 60)}」${formatDuration(topCall.durationMs)}${topCall.timedOutToBackground ? '（超时后转入后台）' : ''}。`
      : '';
    pushFinding(findings, {
      id: 'slow-tools',
      severity,
      impactMs: signals.slowToolMs,
      share: slowShare,
      params: {
        thresholdMs: thresholds.slowToolMs,
        count: signals.slowToolCount,
        durationMs: signals.slowToolMs,
        share: slowShare,
      },
      title: `${signals.slowToolCount} 次慢工具调用拖慢了整轮`,
      detail: `耗时 ≥ ${formatDuration(thresholds.slowToolMs)} 的工具调用共 ${signals.slowToolCount} 次，合计 ${formatDuration(signals.slowToolMs)}（占本轮 ${formatPercent(slowShare)}）。${topText}`,
      recommendation: '先区分慢调用性质：扫描/整读收窄目录与范围；等待/轮询改为一次性 job_output 等待或完成通知；push 校验等必跑流程先排查环境与失败节点，避免反复重跑。',
    });
  }

  if (signals.timeoutBackgroundCalls.count >= 1) {
    const timeout = signals.timeoutBackgroundCalls;
    pushFinding(findings, {
      id: 'timeout-background',
      severity: 'warn',
      impactMs: timeout.foregroundMs,
      share: shareOf(timeout.foregroundMs, turnMs),
      params: {
        count: timeout.count,
        foregroundMs: timeout.foregroundMs,
        backgroundMs: timeout.backgroundMs,
        extraMs: timeout.extraMs,
      },
      title: `${timeout.count} 次工具调用超时转入后台，并继续占用资源`,
      detail: `共 ${timeout.count} 次调用在前台等待合计 ${formatDuration(timeout.foregroundMs)} 后超时，转入后台共运行 ${formatDuration(timeout.backgroundMs)}，后台额外占用 ${formatDuration(timeout.extraMs)}；后台任务在后续步骤期间仍未结束，可能继续运行并与后续操作重叠。`,
      recommendation: '先确认超时调用的性质：若在等待/轮询，改为一次性 job_output 等待必要任务；若是扫描/构建，收窄范围或拆分。确认不再需要后及时 job_kill；后台额外时间不计入本轮工具耗时，但会真实拖慢其他调用。',
    });
  }

  if (signals.recursiveFsScans.count >= 2) {
    const scan = signals.recursiveFsScans;
    pushFinding(findings, {
      id: 'recursive-scans',
      severity: 'warn',
      impactMs: scan.durationMs,
      share: scan.share,
      params: { count: scan.count, durationMs: scan.durationMs, share: scan.share },
      title: `重复的递归目录扫描（${scan.count} 次）`,
      detail: `检测到 ${scan.count} 次递归文件系统扫描（Get-ChildItem -Recurse / dir /s / find -name / grep -r 等），合计 ${formatDuration(scan.durationMs)}（占本轮 ${formatPercent(scan.share)}）。`,
      recommendation: '用内置 grep/glob 工具或 ripgrep 替代 Get-ChildItem -Recurse | Select-String；限定具体目录、文件类型与排除项；同一次扫描结果复用，不要反复全仓库扫描。',
    });
  }

  if (signals.wholeLogReads.count >= 2) {
    const read = signals.wholeLogReads;
    pushFinding(findings, {
      id: 'whole-log-reads',
      severity: 'warn',
      impactMs: read.durationMs,
      share: read.share,
      params: { count: read.count, durationMs: read.durationMs, share: read.share },
      title: `反复整文件读取（${read.count} 次，含大日志）`,
      detail: `检测到 ${read.count} 次把文件整体载入内存的读取（如 $lines = Get-Content 未加 -TotalCount，或 ReadAllLines/readFileSync），合计 ${formatDuration(read.durationMs)}（占本轮 ${formatPercent(read.share)}）；其中多次是重复读取同一个大日志。`,
      recommendation: '先用 Select-String/grep 定位行号，再用 Get-Content -TotalCount 或按行号切片读取；同一文件只加载一次并复用；优先使用内置 read 工具按范围读取。',
    });
  }

  if (signals.toolErrors >= 1) {
    pushFinding(findings, {
      id: 'tool-errors',
      severity: 'warn',
      params: { count: signals.toolErrors },
      title: `${signals.toolErrors} 次工具调用失败`,
      detail: `本轮有 ${signals.toolErrors} 次工具调用返回错误（isError），失败后的重试和重复扫描会额外增加耗时。`,
      recommendation: '查看失败调用的错误输出，修正参数或路径后再重试，避免对同一失败命令反复重跑。',
    });
  }

  if (internal.idleGaps.length >= 1) {
    pushFinding(findings, {
      id: 'inter-step-gaps',
      severity: 'info',
      impactMs: internal.idleGapMs,
      share: shareOf(internal.idleGapMs, turnMs),
      params: {
        count: internal.idleGaps.length,
        durationMs: internal.idleGapMs,
        share: shareOf(internal.idleGapMs, turnMs),
      },
      title: `步骤之间存在 ${internal.idleGaps.length} 段明显空档`,
      detail: `排除压缩后的步骤间空档 ≥ ${formatDuration(thresholds.longGapMs)} 共 ${internal.idleGaps.length} 次，合计 ${formatDuration(internal.idleGapMs)}（占本轮 ${formatPercent(shareOf(internal.idleGapMs, turnMs))}）。`,
      recommendation: '检查空档期间是否在等待后台任务、审批、提问、子代理返回或其他外部事件；能并行或提前结束的等待尽量缩短。',
    });
  }

  if (signals.gitStateCalls.count >= 1) {
    const git = signals.gitStateCalls;
    pushFinding(findings, {
      id: 'git-state',
      severity: 'info',
      impactMs: git.durationMs,
      share: git.share,
      params: { count: git.count, durationMs: git.durationMs, share: git.share },
      title: `git 查询 ${git.count} 次，耗时 ${formatDuration(git.durationMs)}`,
      detail: `检测到 ${git.count} 次调用命令中包含 git（log/status/diff/show 等），合计 ${formatDuration(git.durationMs)}（占本轮 ${formatPercent(git.share)}）。若同一条命令里还有递归扫描，则按优先级归入递归扫描，不计入此处。`,
      recommendation: '在仓库较大或工作区较脏时减少重复 git 查询；只查需要的路径，并用 --oneline/-n 限制输出条数。',
    });
  }

  if (signals.compactionCount >= 1) {
    pushFinding(findings, {
      id: 'compaction',
      severity: 'info',
      impactMs: summary.compactionMs,
      share: summary.compactionShare,
      params: {
        count: signals.compactionCount,
        durationMs: summary.compactionMs,
        share: summary.compactionShare,
      },
      title: `上下文压缩 ${signals.compactionCount} 次，耗时 ${formatDuration(summary.compactionMs)}`,
      detail: `本轮发生 ${signals.compactionCount} 次压缩，共 ${formatDuration(summary.compactionMs)}（占本轮 ${formatPercent(summary.compactionShare)}）。压缩本身通常不是主因，但频繁压缩会放大长会话的等待。`,
      recommendation: '控制单次工具输出体积和步数，避免大段日志/文件进入上下文；若不占主导，无需优先处理压缩本身。',
    });
  }

  if (internal.largeOutputCount >= 3) {
    pushFinding(findings, {
      id: 'large-outputs',
      severity: 'info',
      params: {
        count: internal.largeOutputCount,
        bytes: internal.largeOutputBytes,
        largestBytes: internal.largestOutputBytes,
      },
      title: `${internal.largeOutputCount} 个工具输出超过 32 KiB`,
      detail: `本轮有 ${internal.largeOutputCount} 个工具输出超过 32 KiB，合计 ${internal.largeOutputBytes} 字节，最大单个 ${internal.largestOutputBytes} 字节；大输出会推高上下文、推理成本和压缩开销。`,
      recommendation: '对日志/文件使用定向读取或截断，只把需要的片段放进上下文；避免把整个日志或大文件直接输出。',
    });
  }

  if (signals.subagentCount >= 1) {
    pushFinding(findings, {
      id: 'subagent-overlap',
      severity: 'info',
      params: { count: signals.subagentCount, longestMs: signals.subagentLongestMs },
      title: `本轮并行运行了 ${signals.subagentCount} 个子代理`,
      detail: `本轮启动了 ${signals.subagentCount} 个子代理，最长运行 ${formatDuration(signals.subagentLongestMs)}；子代理是并行重叠时间，不计入主会话的模型/工具耗时，但可能与主会话争用磁盘、CPU 或外部服务。`,
      recommendation: '若主会话在等待子代理结果，优先缩短或拆分任务；若主会话同时在跑重扫描，注意避免与子代理重复扫描同一目录。',
    });
  }

  if (summary.inProgress) {
    pushFinding(findings, {
      id: 'in-progress',
      severity: 'info',
      params: { steps: summary.steps },
      title: '本轮仍在执行',
      detail: `该回合尚未结束，耗时按当前时刻统计（${summary.steps} 步）；结论可能随执行继续变化。`,
      recommendation: '稍后刷新；若长时间停留在同一步，重点查看该步的慢调用与后台任务。',
    });
  }

  const hasProblem = findings.some((finding) => finding.severity === 'critical' || finding.severity === 'warn');
  if (!hasProblem) {
    pushFinding(findings, {
      id: 'ok',
      severity: 'ok',
      params: { turnMs, steps: summary.steps, llmShare, toolShare },
      title: '本轮未发现明显瓶颈',
      detail: `本轮时长 ${formatDuration(turnMs)}，共 ${summary.steps} 步，模型推理占 ${formatPercent(llmShare)}、工具执行占 ${formatPercent(toolShare)}；没有超过阈值的慢调用或慢步骤。`,
      recommendation: '保持当前用法；若体感仍慢，可调低慢调用/慢步骤阈值后复查。',
    });
  }

  return findings;
}

/**
 * Root causes: a causal layer above the metric findings. Each cause groups
 * evidence (steps + honest durations) so the report answers "why was it slow"
 * instead of only "tool time was high". Causes may overlap (a push job runs in
 * the background while the agent waits for it), so times are not additive.
 */
function buildCauses(primaryDetail) {
  const summary = primaryDetail.summary;
  const signals = primaryDetail.signals;
  const internal = primaryDetail.internal;
  const turnMs = summary.durationMs;
  const causes = [];

  if (internal.pushJobCount > 0 && internal.pushJobMs >= 10000) {
    const prePush = internal.prePushMentioned === true;
    const quickFailed = Math.max(0, internal.pushAttemptCount - internal.pushJobCount);
    const share = Math.min(1, shareOf(internal.pushJobMs, turnMs));
    const severity = internal.pushJobMs >= Math.max(0.25 * turnMs, 60000) ? 'critical' : 'warn';
    const params = {
      attempts: internal.pushAttemptCount,
      background: internal.pushJobCount,
      quickFailed,
      jobMs: internal.pushJobMs,
      longestMs: internal.pushLongestMs,
      longestStep: internal.pushLongestStep,
    };
    causes.push({
      id: prePush ? 'push-validation' : 'git-push',
      severity,
      impactMs: internal.pushJobMs,
      share,
      params,
      title: prePush ? 'git push 触发的 pre-push 校验' : 'git push 后台任务',
      detail: prePush
        ? `本轮 ${params.attempts} 次 git push 中，${params.background} 次形成后台长任务，合计 ${formatDuration(params.jobMs)}（最长一次 ${formatDuration(params.longestMs)}，步骤 ${params.longestStep}）；仓库的 pre-push 校验会随 push 同步执行构建和测试，这是本轮最主要的耗时来源。另有 ${quickFailed} 次 push 很快失败。`
        : `本轮 ${params.attempts} 次 git push 中，${params.background} 次形成后台长任务，合计 ${formatDuration(params.jobMs)}（最长一次 ${formatDuration(params.longestMs)}，步骤 ${params.longestStep}）；push 在后台被远程校验或传输阻塞。另有 ${quickFailed} 次 push 很快失败。`,
      recommendation: prePush
        ? 'push 前先确认构建环境（JDK、Android SDK、本地 Maven 仓库等）并预跑校验；先修复或单独验证失败的校验节点再重试 push，避免每次 push 都重跑完整校验；可缓存的构建/测试节点尽量前置。'
        : 'push 前确认认证、分支租约和环境；避免重复 push；若 push 长时间不返回，先确认是在传输、pre-push 校验还是远程检查，再决定等待或修复。',
      evidence: internal.pushEvidence.map((item) => ({
        step: item.step,
        description: item.description,
        durationMs: item.durationMs,
        kind: 'job',
      })),
    });
  }

  if (internal.waitCount > 0 && internal.waitMs >= 10000) {
    const counts = internal.waitKindCounts;
    const share = Math.min(1, shareOf(internal.waitMs, turnMs));
    const severity = internal.waitMs >= Math.max(0.5 * turnMs, 180000) ? 'critical' : 'warn';
    causes.push({
      id: 'wait-poll',
      severity,
      impactMs: internal.waitMs,
      share,
      params: {
        count: internal.waitCount,
        durationMs: internal.waitMs,
        share,
        sleepCount: counts.sleep || 0,
        jobWaitCount: counts.job_output || 0,
        agentWaitCount: counts.wait_agent || 0,
      },
      title: '显式等待与轮询',
      detail: `检测到 ${internal.waitCount} 次显式等待/轮询（Start-Sleep ${counts.sleep || 0} 次、job_output 等待 ${counts.job_output || 0} 次、wait_agent ${counts.wait_agent || 0} 次），合计 ${formatDuration(internal.waitMs)}（占本轮 ${formatPercent(share)}）。这些调用在前台空等后台任务或子代理，期间没有推进其他工作。`,
      recommendation: '启动长任务后用 job_output 一次性等待（或等待完成通知），不要在循环里 Start-Sleep + 反复读日志；等待前先估算耗时并设合理超时；push 这类同步校验先确认预计耗时，避免反复轮询。',
      evidence: internal.waitEvidence.map((item) => ({
        step: item.step,
        description: item.description,
        durationMs: item.durationMs,
        kind: 'call',
      })),
    });
  }

  const recursiveCount = signals.recursiveFsScans.count;
  const recursiveMs = signals.recursiveFsScans.durationMs;
  const wholeCount = signals.wholeLogReads.count;
  const wholeMs = signals.wholeLogReads.durationMs;
  const broadMs = recursiveMs + wholeMs;
  if (recursiveCount + wholeCount >= 2 && broadMs >= 10000) {
    const share = Math.min(1, shareOf(broadMs, turnMs));
    const severity = broadMs >= Math.max(0.1 * turnMs, 30000) ? 'warn' : 'info';
    causes.push({
      id: 'broad-search',
      severity,
      impactMs: broadMs,
      share,
      params: {
        recursiveCount,
        recursiveMs,
        wholeCount,
        wholeMs,
        totalMs: broadMs,
        share,
      },
      title: '反复递归扫描与整文件读取',
      detail: `递归扫描 ${recursiveCount} 次（${formatDuration(recursiveMs)}）、整文件读取 ${wholeCount} 次（${formatDuration(wholeMs)}），合计 ${formatDuration(broadMs)}（占本轮 ${formatPercent(share)}）。这类调用通常用于环境、凭据或配置探测；证据列出其中最慢的几次。`,
      recommendation: '先查仓库文档/环境变量定位 SDK、凭据和钩子配置；用 rg / Select-String 定向搜索并限定目录；大日志先定位行号再按范围读取；相同扫描结果复用。',
      evidence: internal.broadEvidence.map((item) => ({
        step: item.step,
        description: item.description,
        durationMs: item.durationMs,
        kind: 'call',
      })),
    });
  }

  if (summary.llmShare >= 0.35) {
    const severity = summary.llmShare >= 0.5 ? 'critical' : 'warn';
    const avgLlmMs = summary.steps > 0 ? Math.round(summary.llmMs / summary.steps) : 0;
    causes.push({
      id: 'model-inference',
      severity,
      impactMs: summary.llmMs,
      share: summary.llmShare,
      params: {
        llmMs: summary.llmMs,
        share: summary.llmShare,
        steps: summary.steps,
        avgLlmMs,
      },
      title: '模型推理自身耗时',
      detail: `模型推理 ${formatDuration(summary.llmMs)}（占本轮 ${formatPercent(summary.llmShare)}），共 ${summary.steps} 步，平均每步 ${formatDuration(avgLlmMs)}；这部分是模型生成/排队本身，与工具等待无关。`,
      recommendation: '降低推理强度或换用更快模型、合并步骤、减少超大上下文与大输出；检查是否存在长上下文重试或推理服务排队。',
      evidence: [],
    });
  }

  const rank = { critical: 0, warn: 1, info: 2 };
  causes.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || b.impactMs - a.impactMs);
  return causes;
}

function buildEmptyFindings() {
  return [
    {
      id: 'empty',
      severity: 'info',
      params: {},
      title: '还没有可分析的回合',
      detail: '该会话尚未开始任何回合（没有 turn/start），或日志为空。',
      recommendation: '先发起一轮对话，再回来体检。',
    },
  ];
}

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------

/**
 * Analyze one session snapshot.
 * @param {{session?: object, events?: object[]}|object[]} snapshot
 * @param {{live?: boolean, now?: number, turn?: number|string, top?: number, thresholds?: object, title?: string}} [options]
 */
export function analyzeSession(snapshot, options = {}) {
  const opts = isRecord(options) ? options : {};
  const eventsInput = Array.isArray(snapshot)
    ? snapshot
    : Array.isArray(snapshot?.events)
      ? snapshot.events
      : [];
  const header = !Array.isArray(snapshot) && isRecord(snapshot?.session)
    ? snapshot.session
    : eventsInput.find((event) => event?.type === 'session') ?? {};
  const nowOption = Number(opts.now);
  const now = Number.isFinite(nowOption) ? Math.round(nowOption) : Date.now();
  const thresholds = normalizeThresholds(opts.thresholds);
  const top = parseTopOption(opts.top);
  const requestedTurn = parseTurnOption(opts.turn);

  const events = [];
  let lastEventAt = null;
  let firstEventAt = null;
  for (let index = 0; index < eventsInput.length; index += 1) {
    const original = eventsInput[index];
    if (!isRecord(original)) continue;
    const time = Number.isFinite(Number(original.time)) ? Math.round(Number(original.time)) : 0;
    const event = { ...original, _i: events.length, time };
    events.push(event);
    if (original.type !== 'session' && time > 0) {
      lastEventAt = lastEventAt === null ? time : Math.max(lastEventAt, time);
      firstEventAt = firstEventAt === null ? time : Math.min(firstEventAt, time);
    }
  }
  const createdAt = int(header.createdAt ?? events.find((event) => event.type === 'session')?.createdAt, 0);
  const live = opts.live === true || (!Array.isArray(snapshot) && snapshot?.live === true);
  const reportEndRaw = lastEventAt ?? createdAt ?? now;
  const reportEnd = live ? Math.max(reportEndRaw, now) : reportEndRaw;

  let title = typeof opts.title === 'string' ? opts.title : '';
  if (!title) {
    for (const event of events) {
      if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title;
    }
  }
  if (!title) title = typeof header.title === 'string' ? header.title : '';

  const sessionId = typeof header.id === 'string' ? header.id : '';
  const sessionMeta = {
    id: sessionId,
    title: truncate(oneLine(title), 240),
    cwd: typeof header.cwd === 'string' ? header.cwd : '',
    createdAt: createdAt || null,
    agentPreset: typeof header.agentPreset === 'string' ? header.agentPreset : '',
    origin: typeof header.origin === 'string' ? header.origin : '',
    parentSession: typeof header.parentSession === 'string' ? header.parentSession : '',
    live,
    eventCount: eventsInput.length,
    firstEventAt: firstEventAt ?? null,
    lastEventAt: lastEventAt ?? null,
  };

  // ---- extract turns -----------------------------------------------------
  const rawTurns = [];
  let current = null;
  for (const event of events) {
    if (event.type === 'turn/start') {
      if (current) {
        current.end = event.time;
        current.endI = event._i - 1;
        current.inferredEnd = true;
        current = null;
      }
      const data = isRecord(event.data) ? event.data : {};
      current = {
        turn: Number.isInteger(data.turn) ? data.turn : rawTurns.length + 1,
        start: event.time,
        startI: event._i,
        end: null,
        endI: null,
        reasonKind: '',
        inferredEnd: false,
        events: [],
      };
      rawTurns.push(current);
    } else if (event.type === 'turn/end') {
      const data = isRecord(event.data) ? event.data : {};
      const turnNumber = Number.isInteger(data.turn) ? data.turn : null;
      let target = current && (turnNumber === null || current.turn === turnNumber) ? current : null;
      if (!target) {
        target = rawTurns.find((item) => item.end === null && (turnNumber === null || item.turn === turnNumber)) ?? null;
      }
      if (target) {
        target.end = event.time;
        target.endI = event._i;
        target.reasonKind = typeof data.reason?.kind === 'string' ? data.reason.kind : '';
        if (target === current) current = null;
      }
    } else if (current) {
      current.events.push(event);
      current.endI = event._i;
    }
  }

  const empty = rawTurns.length === 0;
  const jobMap = buildJobMap(events);
  const settlements = collectSubagentSettlements(events);

  if (empty) {
    const thresholdsOut = { ...thresholds };
    const report = {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: now,
      session: sessionMeta,
      selection: { primaryTurn: null, requestedTurn, reason: 'none' },
      thresholds: thresholdsOut,
      totals: {
        turns: 0,
        durationMs: 0,
        llmMs: 0,
        toolMs: 0,
        gapMs: 0,
        compactionMs: 0,
        otherMs: 0,
        llmShare: 0,
        toolShare: 0,
        gapShare: 0,
        compactionShare: 0,
        otherShare: 0,
        steps: 0,
        toolCalls: 0,
        backgroundJobs: 0,
      },
      turns: [],
      primary: null,
      toolBreakdown: [],
      signals: {
        slowToolCount: 0,
        slowToolMs: 0,
        slowToolShare: 0,
        slowStepCount: 0,
        slowStepMs: 0,
        shellCalls: 0,
        shellMs: 0,
        recursiveFsScans: { count: 0, durationMs: 0, share: 0 },
        wholeLogReads: { count: 0, durationMs: 0, share: 0 },
        gitStateCalls: { count: 0, durationMs: 0, share: 0 },
        timeoutBackgroundCalls: { count: 0, foregroundMs: 0, backgroundMs: 0, extraMs: 0 },
        backgroundJobCount: 0,
        backgroundJobMs: 0,
        backgroundOverlapSteps: 0,
        toolOutputBytes: 0,
        largestOutputBytes: 0,
        toolErrors: 0,
        compactionCount: 0,
        compactionMs: 0,
        subagentCount: 0,
        subagentLongestMs: 0,
      },
      findings: buildEmptyFindings(),
      causes: [],
      markdown: '',
    };
    report.markdown = renderMarkdown(report);
    return report;
  }

  // ---- analyze each turn -------------------------------------------------
  const details = [];
  let previousTurnEnd = createdAt || rawTurns[0].start;
  for (const raw of rawTurns) {
    const turnInProgress = raw.end === null;
    const turnStart = raw.start;
    const turnEnd = turnInProgress
      ? Math.max(reportEnd, turnStart)
      : Math.max(raw.end, turnStart);
    const idleBeforeMs = Math.max(0, turnStart - previousTurnEnd);
    const detail = analyzeTurn(raw, {
      turnInProgress,
      turnStart,
      turnEnd,
      thresholds,
      jobMap,
      settlements,
      reportEnd,
      idleBeforeMs,
    });
    if (raw.reasonKind) detail.summary.reasonKind = raw.reasonKind;
    if (!turnInProgress && !raw.reasonKind) {
      detail.summary.reasonKind = '';
      detail.summary.status = 'completed';
    }
    details.push({ raw, detail });
    previousTurnEnd = turnEnd;
  }

  // ---- selection ---------------------------------------------------------
  let selectedIndex;
  let selectionReason;
  if (requestedTurn !== null) {
    selectedIndex = details.findIndex((item) => item.raw.turn === requestedTurn);
    if (selectedIndex < 0) {
      throw codedError('TURN_NOT_FOUND', `会话中没有第 ${requestedTurn} 回合`);
    }
    selectionReason = 'requested';
  } else if (details.length === 1) {
    selectedIndex = 0;
    selectionReason = 'only';
  } else {
    selectedIndex = 0;
    for (let i = 1; i < details.length; i += 1) {
      if (details[i].detail.summary.durationMs >= details[selectedIndex].detail.summary.durationMs) {
        selectedIndex = i;
      }
    }
    selectionReason = 'longest';
  }
  const selected = details[selectedIndex];
  const primaryDetail = selected.detail;

  // ---- totals ------------------------------------------------------------
  const totals = {
    turns: details.length,
    durationMs: 0,
    llmMs: 0,
    toolMs: 0,
    gapMs: 0,
    compactionMs: 0,
    otherMs: 0,
    llmShare: 0,
    toolShare: 0,
    gapShare: 0,
    compactionShare: 0,
    otherShare: 0,
    steps: 0,
    toolCalls: 0,
    backgroundJobs: 0,
  };
  const allJobIds = new Set();
  for (const { detail } of details) {
    const summary = detail.summary;
    totals.durationMs += summary.durationMs;
    totals.llmMs += summary.llmMs;
    totals.toolMs += summary.toolMs;
    totals.gapMs += summary.gapMs;
    totals.compactionMs += summary.compactionMs;
    totals.otherMs += summary.otherMs;
    totals.steps += summary.steps;
    totals.toolCalls += summary.toolCalls;
    for (const jobId of detail.internal.jobIds) allJobIds.add(jobId);
  }
  totals.backgroundJobs = allJobIds.size;
  totals.llmShare = shareOf(totals.llmMs, totals.durationMs);
  totals.toolShare = shareOf(totals.toolMs, totals.durationMs);
  totals.gapShare = shareOf(totals.gapMs, totals.durationMs);
  totals.compactionShare = shareOf(totals.compactionMs, totals.durationMs);
  totals.otherShare = shareOf(totals.otherMs, totals.durationMs);

  const turns = details.map(({ detail }) => ({ ...detail.summary }));
  const primary = {
    turn: primaryDetail.summary.turn,
    startedAt: primaryDetail.summary.startedAt,
    endedAt: primaryDetail.summary.endedAt,
    durationMs: primaryDetail.summary.durationMs,
    inProgress: primaryDetail.summary.inProgress,
    status: primaryDetail.summary.status,
    reasonKind: primaryDetail.summary.reasonKind,
    idleBeforeMs: primaryDetail.summary.idleBeforeMs,
    steps: primaryDetail.summary.steps,
    toolCalls: primaryDetail.summary.toolCalls,
    llmMs: primaryDetail.summary.llmMs,
    toolMs: primaryDetail.summary.toolMs,
    gapMs: primaryDetail.summary.gapMs,
    compactionMs: primaryDetail.summary.compactionMs,
    otherMs: primaryDetail.summary.otherMs,
    llmShare: primaryDetail.summary.llmShare,
    toolShare: primaryDetail.summary.toolShare,
    gapShare: primaryDetail.summary.gapShare,
    compactionShare: primaryDetail.summary.compactionShare,
    otherShare: primaryDetail.summary.otherShare,
    slowCalls: primaryDetail.slowCalls.slice(0, top),
    slowSteps: primaryDetail.summary.slowSteps,
    breakdown: {
      llmMs: primaryDetail.summary.llmMs,
      toolMs: primaryDetail.summary.toolMs,
      gapMs: primaryDetail.summary.gapMs,
      compactionMs: primaryDetail.summary.compactionMs,
      otherMs: primaryDetail.summary.otherMs,
      llmShare: primaryDetail.summary.llmShare,
      toolShare: primaryDetail.summary.toolShare,
      gapShare: primaryDetail.summary.gapShare,
      compactionShare: primaryDetail.summary.compactionShare,
      otherShare: primaryDetail.summary.otherShare,
    },
    stepList: primaryDetail.stepList,
    timeline: primaryDetail.timeline,
    backgroundJobs: primaryDetail.backgroundJobs.slice(0, top),
    compactions: primaryDetail.compactions,
    subagents: primaryDetail.subagents,
    toolBreakdown: primaryDetail.toolBreakdown,
    signals: primaryDetail.signals,
  };

  const findings = buildFindings(primaryDetail, thresholds, { turns });
  const causes = buildCauses(primaryDetail);

  const report = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: now,
    session: sessionMeta,
    selection: {
      primaryTurn: primaryDetail.summary.turn,
      requestedTurn,
      reason: selectionReason,
    },
    thresholds: { ...thresholds },
    totals,
    turns,
    primary,
    toolBreakdown: primaryDetail.toolBreakdown,
    signals: primaryDetail.signals,
    findings,
    causes,
    markdown: '',
  };
  report.markdown = renderMarkdown(report);
  return report;
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

const SEVERITY_LABEL = {
  critical: '严重',
  warn: '注意',
  info: '提示',
  ok: '正常',
};

const SELECTION_LABEL = {
  requested: '指定回合',
  longest: '最长回合',
  only: '唯一回合',
  none: '无',
};

const CATEGORY_LABEL = {
  'recursive-fs-scan': '递归扫描',
  'whole-log-read': '整文件读取',
  'git-state': 'git 查询',
  'content-search': '内容检索',
  other: '其他',
};

const STATUS_LABEL = {
  completed: '完成',
  error: '失败',
  'timeout-background': '超时→后台',
  pending: '进行中',
};

function mdCell(text) {
  return oneLine(text).replace(/\|/g, '\\|');
}

function mdTable(headers, rows) {
  const lines = [];
  lines.push(`| ${headers.join(' | ')} |`);
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  return lines;
}

/** Render the complete Chinese Markdown report from a report object. */
export function renderMarkdown(report) {
  if (!isRecord(report)) return '';
  const lines = [];
  const session = isRecord(report.session) ? report.session : {};
  const selection = isRecord(report.selection) ? report.selection : {};
  const primary = isRecord(report.primary) ? report.primary : null;
  const totals = isRecord(report.totals) ? report.totals : {};
  const thresholds = isRecord(report.thresholds) ? report.thresholds : DEFAULT_THRESHOLDS;

  lines.push('# DSH 会话体检报告', '');
  lines.push(`> 生成时间：${formatDateTime(report.generatedAt)}（本地时间） · 会话：\`${session.id || '(unknown)'}\``, '');

  const overviewRows = [
    ['会话 ID', `\`${mdCell(session.id || '')}\``],
    ['标题', mdCell(session.title || '—')],
    ['工作目录', session.cwd ? `\`${mdCell(session.cwd)}\`` : '—'],
    ['来源 / 预设', `${mdCell(session.origin || 'main')}${session.agentPreset ? ` / ${mdCell(session.agentPreset)}` : ''}`],
    ['创建时间', session.createdAt ? formatDateTime(session.createdAt) : '—'],
    ['会话状态', session.live ? '实时（live）' : '已持久化'],
    ['事件数', String(session.eventCount ?? '—')],
    ['回合数', String(totals.turns ?? 0)],
  ];
  lines.push('## 会话概览', '', ...mdTable(['项目', '值'], overviewRows), '');

  if (primary) {
    lines.push(
      '## 结论',
      '',
      `**主分析回合：第 ${primary.turn} 回合**（${SELECTION_LABEL[selection.reason] ?? selection.reason}），持续 **${formatDuration(primary.durationMs)}**，共 ${primary.steps} 步、${primary.toolCalls} 次工具调用。`,
      '',
    );
    const comp = `模型推理 ${formatDuration(primary.llmMs)}（${formatPercent(primary.llmShare)}） · 工具执行 ${formatDuration(primary.toolMs)}（${formatPercent(primary.toolShare)}） · 步骤间空档 ${formatDuration(primary.gapMs)}（${formatPercent(primary.gapShare)}） · 压缩 ${formatDuration(primary.compactionMs)}（${formatPercent(primary.compactionShare)}） · 收尾/残差 ${formatDuration(primary.otherMs)}（${formatPercent(primary.otherShare)}）`;
    lines.push(`- 耗时构成：${comp}`, '');
    if (Array.isArray(report.causes) && report.causes.length > 0) {
      lines.push(`- 主要慢因：${report.causes.map((cause) => `【${SEVERITY_LABEL[cause.severity] ?? cause.severity}】${cause.title}`).join('；')}`, '');
    }
    for (const finding of report.findings ?? []) {
      const severity = SEVERITY_LABEL[finding.severity] ?? finding.severity;
      const meta = [];
      if (Number.isFinite(finding.impactMs)) meta.push(`影响 ${formatDuration(finding.impactMs)}`);
      if (Number.isFinite(finding.share)) meta.push(`占 ${formatPercent(finding.share)}`);
      const metaText = meta.length ? `（${meta.join('，')}）` : '';
      lines.push(`- **【${severity}】${finding.title}**${metaText}`);
      lines.push(`  - 说明：${finding.detail}`);
      lines.push(`  - 建议：${finding.recommendation}`);
    }
    lines.push('');
  } else {
    lines.push('## 结论', '');
    for (const finding of report.findings ?? []) {
      lines.push(`- **【${SEVERITY_LABEL[finding.severity] ?? finding.severity}】${finding.title}**`);
      lines.push(`  - 说明：${finding.detail}`);
      lines.push(`  - 建议：${finding.recommendation}`);
    }
    lines.push('');
  }

  if (Array.isArray(report.causes) && report.causes.length > 0) {
    lines.push('## 为什么慢', '', '> 按可识别原因分组；时间可能重叠，不相加。', '');
    for (const cause of report.causes) {
      const severity = SEVERITY_LABEL[cause.severity] ?? cause.severity;
      const meta = [];
      if (Number.isFinite(cause.impactMs)) meta.push(`影响 ${formatDuration(cause.impactMs)}`);
      if (Number.isFinite(cause.share)) meta.push(`占 ${formatPercent(cause.share)}`);
      lines.push(`- **【${severity}】${cause.title}**${meta.length ? `（${meta.join('，')}）` : ''}`);
      if (cause.detail) lines.push(`  - 说明：${cause.detail}`);
      const evidence = Array.isArray(cause.evidence) ? cause.evidence : [];
      if (evidence.length > 0) {
        lines.push('  - 证据：');
        for (const item of evidence) {
          const kind = item.kind === 'job' ? '（后台任务）' : '';
          const label = item.description ? ` · ${mdCell(item.description)}` : '';
          lines.push(`    - 步骤 ${item.step}${kind} · ${formatDuration(item.durationMs)}${label}`);
        }
      }
      if (cause.recommendation) lines.push(`  - 建议：${cause.recommendation}`);
      lines.push('');
    }
  }

  if (report.turns?.length) {
    lines.push('## 回合概览', '');
    const rows = report.turns.map((turn) => [
      `${turn.turn === primary?.turn ? `**${turn.turn}** ←` : turn.turn}`,
      formatDuration(turn.durationMs),
      turn.inProgress ? '执行中' : mdCell(turn.status),
      formatDuration(turn.llmMs),
      formatDuration(turn.toolMs),
      formatDuration(turn.gapMs + turn.compactionMs + turn.otherMs),
      `${turn.steps} / ${turn.toolCalls}`,
      turn.slowCalls,
    ]);
    lines.push(
      ...mdTable(
        ['回合', '时长', '状态', '模型', '工具', '空档+压缩+其他', '步数/调用', '慢调用'],
        rows,
      ),
      '',
      `全部回合合计执行时长 ${formatDuration(totals.durationMs)}（模型 ${formatDuration(totals.llmMs)} · 工具 ${formatDuration(totals.toolMs)} · 空档 ${formatDuration(totals.gapMs)} · 压缩 ${formatDuration(totals.compactionMs)} · 其他 ${formatDuration(totals.otherMs)}）。回合开始前的等待（idleBeforeMs）不计入执行时长。`,
      '',
    );
  } else {
    lines.push('## 回合概览', '', '没有回合记录。', '');
  }

  if (primary) {
    lines.push(`## 慢调用（≥ ${formatDuration(thresholds.slowToolMs)}，主回合）`, '');
    if (primary.slowCalls.length === 0) {
      lines.push('没有达到阈值的慢调用。', '');
    } else {
      const rows = primary.slowCalls.map((call, index) => {
        const status = call.timedOutToBackground && call.backgroundJobMs
          ? `${STATUS_LABEL[call.status] ?? call.status}（后台 ${formatDuration(call.backgroundJobMs)}）`
          : STATUS_LABEL[call.status] ?? call.status;
        return [
          String(index + 1),
          formatDuration(call.durationMs),
          String(call.step),
          mdCell(call.name),
          CATEGORY_LABEL[call.category] ?? call.category,
          mdCell(truncate(call.description, 70)),
          status,
        ];
      });
      lines.push(
        ...mdTable(['#', '耗时', '步骤', '工具', '类别', '描述', '状态'], rows),
        '',
        `慢调用共 ${primary.slowCalls.length} 个（按耗时降序，最多显示 ${primary.slowCalls.length} 个）；完整调用见步骤时间线。`,
        '',
      );
    }

    lines.push(`## 步骤时间线（第 ${primary.turn} 回合）`, '');
    const stepRows = primary.stepList.map((step) => {
      const gapText = step.gapBeforeMs > 0
        ? `${formatDuration(step.gapBeforeMs)}${step.gapBeforeKind === 'compaction' ? '（压缩）' : step.gapBeforeKind === 'turn-start' ? '（回合开始）' : ''}`
        : '—';
      const flags = [step.inProgress ? '执行中' : '', step.durationMs >= thresholds.slowStepMs ? '慢步骤' : '']
        .filter(Boolean)
        .join('，');
      return [
        String(step.step),
        formatClock(step.startedAt),
        formatDuration(step.durationMs),
        formatDuration(step.llmMs),
        formatDuration(step.toolMs),
        gapText,
        String(step.callCount),
        flags || '—',
      ];
    });
    lines.push(
      ...mdTable(['步骤', '开始', '时长', '模型', '工具', '步骤前空档', '调用数', '备注'], stepRows),
      '',
    );

    if (primary.backgroundJobs.length > 0) {
      lines.push(`## 后台任务（${primary.signals.backgroundJobCount} 个，展示最慢的 ${primary.backgroundJobs.length} 个）`, '');
      const jobRows = primary.backgroundJobs.map((job) => [
        formatDuration(job.durationMs),
        mdCell(job.kind || 'job'),
        mdCell(truncate(job.label, 64)),
        formatClock(job.startedAt),
        formatClock(job.endedAt),
        job.movedToBackground ? '超时转后台' : (job.status === 'running' ? '运行中' : '前台'),
        job.movedToBackground ? formatDuration(job.extraMs) : '—',
        String(job.overlapsSteps),
      ]);
      lines.push(
        ...mdTable(['耗时', '类型', '标签', '开始', '结束', '方式', '后台额外', '重叠后续步骤'], jobRows),
        '',
        `后台任务与前台步骤并行运行：\`extraMs\` 是前台返回后后台继续运行的时间，已单独列出，不计入回合工具耗时。`,
        '',
      );
    }

    if (primary.subagents.length > 0) {
      lines.push('## 子代理', '');
      for (const subagent of primary.subagents) {
        const status = subagent.status === 'settled' ? '已结束' : '运行中';
        lines.push(`- \`${subagent.childId}\` ${mdCell(subagent.label)}：${formatDuration(subagent.durationMs)}，${status}${subagent.settledAt ? `（父会话观察到结束于 ${formatClock(subagent.settledAt)}）` : ''}`);
      }
      lines.push('', '子代理耗时是并行重叠时间，不计入主会话的模型或工具耗时；其中结束时间取父会话收到结束通知的时刻，可能略晚于子代理自身回合结束。', '');
    }

    if (primary.compactions.length > 0) {
      lines.push('## 上下文压缩', '');
      const compactionRows = primary.compactions.map((item) => [
        mdCell(item.compactionId),
        formatClock(item.startedAt),
        formatDuration(item.durationMs),
        `${item.summaryChars} 字符`,
      ]);
      lines.push(...mdTable(['压缩 ID', '开始', '耗时', '摘要大小'], compactionRows), '');
    }

    if (primary.toolBreakdown?.length) {
      lines.push('## 工具耗时分布（主回合）', '');
      const rows = primary.toolBreakdown.map((item) => [
        mdCell(item.name),
        String(item.calls),
        formatDuration(item.durationMs),
        formatPercent(item.share),
      ]);
      lines.push(
        ...mdTable(['工具', '调用数', '累计调用耗时', '占调用耗时比'], rows),
        '',
        '累计调用耗时是各次调用时长之和；并行调用会使该值大于回合的工具时间窗口（toolMs）。',
        '',
      );
    }
  }

  lines.push('## 统计口径', '');
  lines.push(
    `- 回合耗时 = 模型推理 + 工具执行 + 步骤间空档 + 压缩 + 收尾/残差；各桶之和与回合时长严格相等。`,
    `- 模型推理 = 步骤开始到首条 assistant/message；工具执行 = assistant/message 到该步最后一个已解析工具结果（或步骤结束）；步骤间空档不含压缩，压缩单独成桶。`,
    `- 工具结果按 callId 去重，只取第一次真实结果（忽略压缩回放的重复结果）；超时转后台的调用耗时按“调用→返回”计，后台额外时间单独报告，不重复计入工具时间。`,
    `- 慢调用阈值 ${formatDuration(thresholds.slowToolMs)}，慢步骤阈值 ${formatDuration(thresholds.slowStepMs)}，长空档阈值 ${formatDuration(thresholds.longGapMs)}；主回合按指定回合、最长回合或唯一回合选取。`,
    `- 子代理、后台任务和回合开始前等待属于重叠或对话外时间，不计入模型/工具桶；它们的影响在对应发现中单独说明。`,
    '',
  );
  return lines.join('\n');
}
