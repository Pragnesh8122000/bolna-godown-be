import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * metrics_logs.json:
 *   { id uuid, kind "http"|"tool"|"webhook", method, endpoint, status_code, latency_ms number,
 *     user_id, caller_phone, action, success, meta object|null (snake_case keys), created_at }
 * Capped at METRICS_MAX_ENTRIES (newest kept). Write through services/metrics.service.js only.
 */
export const MetricsLogModel = new JsonRepository(stubPath('metrics_logs.json'));

export const METRICS_LOG_COLUMNS = Object.freeze([
  'id', 'kind', 'method', 'endpoint', 'status_code', 'latency_ms', 'user_id', 'caller_phone', 'action', 'success', 'meta', 'created_at',
]);

export default MetricsLogModel;
