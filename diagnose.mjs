/**
 * Shared Host-side resolution/read/analyze pipeline used by both the
 * `/api/session-doctor` endpoint and the `session_doctor` agent tool.
 */
import { analyzeSession, resolveSessionQuery } from './core.mjs';

function codedError(code, message, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra && typeof extra === 'object') Object.assign(error, extra);
  return error;
}

/**
 * Resolve a session query (full id, unique prefix, or bare subagent id), read
 * one live-preferred snapshot, and analyze it.
 *
 * @param {object} ctx Cordis context carrying sessionQuery.
 * @param {{sessionId: string, turn?: unknown, top?: unknown, thresholds?: object, now?: number}} input
 */
export async function diagnoseSession(ctx, input) {
  const query = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!query) throw codedError('BAD_REQUEST', '缺少 sessionId');

  let records = [];
  let listError = null;
  try {
    records = await ctx.sessionQuery.listSessions();
  } catch (error) {
    listError = error;
    records = [];
  }

  let resolved = resolveSessionQuery(records, query);
  let snapshot = null;

  // When the corpus listing lacks the id (or could not be listed), still try an
  // exact read: live sessions are sometimes addressable before they are listed.
  if (!resolved.ok && resolved.code === 'SESSION_NOT_FOUND') {
    try {
      snapshot = await ctx.sessionQuery.readSession(query);
      resolved = { ok: true, id: query, live: false };
    } catch {
      /* keep SESSION_NOT_FOUND */
    }
  }

  if (!resolved.ok) {
    if (resolved.code === 'SESSION_NOT_FOUND' && listError) {
      throw codedError('SESSION_UNAVAILABLE', `无法列出会话：${listError?.message || 'sessionQuery listSessions failed'}`);
    }
    throw codedError(resolved.code, resolved.message, resolved.candidates ? { candidates: resolved.candidates } : undefined);
  }

  if (!snapshot) {
    try {
      snapshot = await ctx.sessionQuery.readSession(resolved.id);
    } catch (error) {
      throw codedError(
        'SESSION_UNAVAILABLE',
        `读取会话失败：${error?.message || String(error)}`,
      );
    }
  }

  return analyzeSession(snapshot, {
    live: resolved.live === true,
    now: Number.isFinite(Number(input?.now)) ? Number(input.now) : Date.now(),
    turn: input?.turn,
    top: input?.top,
    thresholds: input?.thresholds,
  });
}

export { codedError };
