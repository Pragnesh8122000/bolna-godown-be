import * as metricsService from '../services/metrics.service.js';

/** GET /api/metrics/dashboard -> { success, data } */
export async function dashboard(_req, res) {
  res.json({ success: true, data: await metricsService.getDashboard() });
}
