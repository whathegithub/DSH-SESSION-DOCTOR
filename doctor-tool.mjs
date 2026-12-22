/**
 * Host half of Session Doctor: the `session_doctor` agent tool.
 *
 * The model can call session_doctor for its own session (default) or any other
 * session id / unique prefix / bare subagent id. The tool returns the full
 * structured report; its model-facing rendering is the Chinese Markdown report.
 */
import { diagnoseSession, codedError } from './diagnose.mjs';

export const inject = ['tools', 'sessionQuery'];
export const name = 'session-doctor-tool';

const DESCRIPTION = [
  'Diagnose why a DSH session or turn was slow or stalled. Read-only.',
  'Use when the user asks why a conversation, turn, or subagent took so long, or when a previous run felt slow.',
  'Attributes wall time to model, tool execution, inter-step gaps, compaction, and tail; identifies slow tools, recursive filesystem scans, whole-file/log reads, git calls, large outputs, tool errors, timed-out background jobs, and concurrent subagents; returns evidence-backed findings with recommendations.',
  'Returns a structured report whose `markdown` field is a Chinese diagnosis ready to show the user; cite its numbers.',
].join(' ');

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sessionId: {
      type: 'string',
      description:
        'Session to diagnose: full id (session-…), unique prefix (e.g. 3f2a9c1d), or bare subagent id. Defaults to the calling session.',
    },
    turn: {
      type: 'integer',
      minimum: 1,
      description: '1-based turn to analyze. Defaults to the longest turn.',
    },
    top: {
      type: 'integer',
      minimum: 1,
      maximum: 50,
      description: 'How many slow calls and background jobs to list. Defaults to 10.',
    },
  },
};

function callerSessionId(exec) {
  return (
    exec?.agent?.session?.id ??
    exec?.agent?.sessionId ??
    exec?.sessionId ??
    exec?.agent?.id ??
    ''
  );
}

export function apply(ctx, rawConfig) {
  if (rawConfig !== null && typeof rawConfig === 'object' && rawConfig.enabled === false) return;

  ctx.effect(() =>
    ctx.tools.register({
      name: 'session_doctor',
      description: DESCRIPTION,
      parameters: PARAMETERS,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          const text =
            value && typeof value.markdown === 'string' && value.markdown.trim()
              ? value.markdown
              : JSON.stringify(value);
          return [{ type: 'text', text }];
        },
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
        let sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
        if (!sessionId) sessionId = String(callerSessionId(exec) ?? '').trim();
        if (!sessionId) {
          throw codedError(
            'BAD_REQUEST',
            '无法确定会话：请传入 sessionId，或在有活动会话的上下文中调用 session_doctor。',
          );
        }
        return diagnoseSession(ctx, {
          sessionId,
          turn: input.turn,
          top: input.top,
          thresholds: rawConfig,
          now: Date.now(),
        });
      },
    }),
  );

  try {
    if (typeof ctx.logger === 'function') ctx.logger('info', 'session-doctor: tool session_doctor registered');
  } catch {
    /* logging must never break registration */
  }
}
