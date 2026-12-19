/**
 * Operational error with an HTTP status. Thrown anywhere in the request path;
 * error.middleware.js turns it into `{ success:false, error:{ message, details? } }`.
 */
export class AppError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    if (details !== undefined) this.details = details;
    this.isOperational = true;
  }
}

export const badRequest = (message = 'Bad request', details) => new AppError(400, message, details);
export const unauthorized = (message = 'Unauthorized', details) => new AppError(401, message, details);
export const forbidden = (message = 'Forbidden', details) => new AppError(403, message, details);
export const notFound = (message = 'Not found', details) => new AppError(404, message, details);
export const conflict = (message = 'Conflict', details) => new AppError(409, message, details);

export default AppError;
