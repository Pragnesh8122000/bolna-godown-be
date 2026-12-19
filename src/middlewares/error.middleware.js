import { AppError, notFound } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { isProduction } from '../config/env.js';

export function notFoundHandler(req, _res, next) {
  next(notFound(`Route not found: ${req.method} ${req.originalUrl.split('?')[0]}`));
}

// Express recognises error handlers by arity, so keep all four parameters.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  let status = 500;
  let message = 'Internal server error';
  let details;
  let headers;

  if (err instanceof AppError) {
    status = err.statusCode;
    message = err.message;
    details = err.details;
    headers = err.headers;
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    message = 'Malformed JSON body';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    message = 'Request body too large';
  } else if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) {
    status = err.status;
    message = err.expose ? err.message : 'Bad request';
  }

  if (status >= 500) {
    logger.error(`${req.method} ${req.originalUrl} -> ${status}: ${err?.message}`, { stack: err?.stack });
    if (!isProduction && !(err instanceof AppError)) details = { error: err?.message };
  } else {
    logger.warn(`${req.method} ${req.originalUrl} -> ${status}: ${message}`);
  }

  if (res.headersSent) return undefined;
  if (headers) res.set(headers);
  const error = { message };
  if (details !== undefined) error.details = details;
  return res.status(status).json({ success: false, error });
}
