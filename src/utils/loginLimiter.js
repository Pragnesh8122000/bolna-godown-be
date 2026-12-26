import { LOGIN_LIMITS } from '../config/constants.js';

/**
 * Dependency-free, in-memory failed-login limiter (per process; resets on restart).
 * Fixed window per key: the window starts at the first failure and lasts WINDOW_MS.
 *   - max MAX_FAILED_PER_PHONE failures per phone (normalised last 10 digits)
 *   - max MAX_FAILED_PER_IP failures per client IP
 * A blocked key gets 429 with Retry-After until its window ends. Each attempt is recorded as it
 * starts; a successful login clears the phone's counter and gives the IP that one attempt back.
 */
const phoneFailures = new Map();
const ipFailures = new Map();

function liveEntry(map, key, now) {
  const entry = map.get(key);
  if (!entry) return null;
  if (now - entry.started >= LOGIN_LIMITS.WINDOW_MS) {
    map.delete(key);
    return null;
  }
  return entry;
}

const retryAfterSec = (entry, now) => Math.max(1, Math.ceil((entry.started + LOGIN_LIMITS.WINDOW_MS - now) / 1000));

/** Seconds until this phone / IP may try again, or 0 when not blocked. */
export function blockedFor({ phone, ip }, now = Date.now()) {
  let wait = 0;
  const p = phone ? liveEntry(phoneFailures, phone, now) : null;
  if (p && p.count >= LOGIN_LIMITS.MAX_FAILED_PER_PHONE) wait = Math.max(wait, retryAfterSec(p, now));
  const i = ip ? liveEntry(ipFailures, ip, now) : null;
  if (i && i.count >= LOGIN_LIMITS.MAX_FAILED_PER_IP) wait = Math.max(wait, retryAfterSec(i, now));
  return wait;
}

function bump(map, key, now) {
  const entry = liveEntry(map, key, now) ?? { count: 0, started: now };
  entry.count += 1;
  map.set(key, entry);
}

export function recordFailure({ phone, ip }, now = Date.now()) {
  if (phone) bump(phoneFailures, phone, now);
  if (ip) bump(ipFailures, ip, now);
}

export function recordSuccess({ phone, ip }) {
  if (phone) phoneFailures.delete(phone);
  const entry = ip ? ipFailures.get(ip) : null;
  if (!entry) return;
  entry.count -= 1;
  if (entry.count <= 0) ipFailures.delete(ip);
}

/** Test helper: forget everything. */
export function resetLoginLimiter() {
  phoneFailures.clear();
  ipFailures.clear();
}

// Drop expired windows now and then so the maps cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const map of [phoneFailures, ipFailures]) for (const key of map.keys()) liveEntry(map, key, now);
}, 60_000).unref();
