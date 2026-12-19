import { logMetric } from '../services/metrics.service.js';

/**
 * Route-pattern-like endpoint: the request path (no query) with matched route params put back as
 * `:name` (e.g. /api/invoices/INV-0002/finalize -> /api/invoices/:id/finalize). req.baseUrl is not
 * reliable at 'finish' time, so we rebuild from originalUrl + req.params instead.
 */
function endpointOf(req) {
  const rawPath = (req.originalUrl || req.url || '').split('?')[0] || '/';
  const params = req.route ? req.params : null;
  if (!params || Object.keys(params).length === 0) return rawPath;
  const byValue = new Map();
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === 'string' && value) byValue.set(value, name);
  }
  return rawPath
    .split('/')
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        /* keep raw */
      }
      return byValue.has(decoded) ? `:${byValue.get(decoded)}` : segment;
    })
    .join('/');
}

/** Global timing middleware: logs one kind:"http" metric per finished response (fire-and-forget). */
export function requestMetrics(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
    const { statusCode } = res;
    logMetric({
      kind: 'http',
      method: req.method,
      endpoint: endpointOf(req),
      statusCode,
      latencyMs,
      userId: req.user?.id ?? null,
      callerPhone: req.caller?.phone ?? null,
      success: statusCode < 400,
    });
  });
  next();
}

export default requestMetrics;
