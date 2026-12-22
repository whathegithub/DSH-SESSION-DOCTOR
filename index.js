/**
 * Session Doctor bundle root row.
 *
 * The visible feature lives in the Client module (`./client`); the Host half is
 * split into two independent rows so that a missing optional service cannot
 * block the other half:
 *   - `./host` registers POST /api/session-doctor;
 *   - `./tool` registers the `session_doctor` agent tool.
 * This root entry only keeps the bundle row activatable.
 */
export function apply() {}
