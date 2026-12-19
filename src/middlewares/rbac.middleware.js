import { forbidden, unauthorized } from '../utils/AppError.js';

/** 403 unless req.user has `permission`. Use after `authenticate`. */
export function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized('Authentication required'));
    if (!req.user.permissions?.includes(permission)) {
      return next(forbidden('Forbidden', { required: permission }));
    }
    return next();
  };
}

/** 403 unless req.user has at least one of `permissions`. Use after `authenticate`. */
export function requireAnyPermission(...permissions) {
  const wanted = permissions.flat();
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized('Authentication required'));
    if (!wanted.some((p) => req.user.permissions?.includes(p))) {
      return next(forbidden('Forbidden', { required_any: wanted }));
    }
    return next();
  };
}
