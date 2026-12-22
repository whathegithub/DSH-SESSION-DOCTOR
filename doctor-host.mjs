/**
 * Host half of Session Doctor: authenticated `/api/session-doctor` endpoint.
 *
 * POST { sessionId, turn?, top? } -> { ok: true, report } | { ok: false, code, message, candidates? }
 *
 * Nothing is written to the session log; diagnosis is read-only.
 */
import { ENDPOINT_PATH } from './core.mjs';
import { diagnoseSession } from './diagnose.mjs';

export const inject = ['connection', 'sessionQuery'];
export const name = 'session-doctor-host';

const ERROR_CODES = new Set([
  'BAD_REQUEST',
  'AMBIGUOUS_SESSION',
  'SESSION_NOT_FOUND',
  'SESSION_UNAVAILABLE',
  'TURN_NOT_FOUND',
  'INTERNAL',
]);

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function errorPayload(error) {
  const code = ERROR_CODES.has(error?.code) ? error.code : 'INTERNAL';
  const payload = {
    ok: false,
    code,
    message: typeof error?.message === 'string' && error.message ? error.message : '会话体检失败',
  };
  if (Array.isArray(error?.candidates)) payload.candidates = error.candidates;
  return payload;
}

export function apply(ctx, rawConfig) {
  if (rawConfig !== null && typeof rawConfig === 'object' && rawConfig.enabled === false) return;

  const warn = (message) => {
    try {
      if (typeof ctx.logger === 'function') ctx.logger('warn', message);
      else if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(message);
    } catch {
      /* logging must never break the endpoint */
    }
  };

  const handler = async (request) => {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, code: 'BAD_REQUEST', message: '请求体不是 JSON' });
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, code: 'BAD_REQUEST', message: '请求体必须是 JSON 对象' });
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      return jsonResponse({ ok: false, code: 'BAD_REQUEST', message: '缺少 sessionId' });
    }
    if (sessionId.length > 256) {
      return jsonResponse({ ok: false, code: 'BAD_REQUEST', message: 'sessionId 过长' });
    }

    try {
      const report = await diagnoseSession(ctx, {
        sessionId,
        turn: body.turn,
        top: body.top,
        thresholds: rawConfig,
      });
      return jsonResponse({ ok: true, report });
    } catch (error) {
      const payload = errorPayload(error);
      if (payload.code === 'INTERNAL' || payload.code === 'SESSION_UNAVAILABLE') {
        warn(`session-doctor: ${sessionId} -> ${payload.message}`);
      }
      return jsonResponse(payload);
    }
  };

  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: ENDPOINT_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handler,
    }),
  );
  warn(`session-doctor: listening on ${ENDPOINT_PATH}`);
}
