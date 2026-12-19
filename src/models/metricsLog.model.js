import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * metrics_logs.json: { id, timestamp, kind ("http"|"tool"|"webhook"), method, endpoint, statusCode,
 *   latencyMs, userId, callerPhone, action, success, meta }
 * Write through services/metrics.service.js (logMetric), not directly.
 */
export const MetricsLogModel = new JsonRepository(stubPath('metrics_logs.json'));

export default MetricsLogModel;
