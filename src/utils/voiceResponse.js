/**
 * Reply to a Bolna tool call. Always HTTP 200 so the voice agent reads `message`
 * aloud instead of treating the call as a transport failure.
 * `message` must be ONE short, speakable sentence (no markdown, no long lists).
 */
export function toolReply(res, { success = true, message = '', data = null } = {}) {
  return res.status(200).json({ success: Boolean(success), message: String(message), data });
}

export default toolReply;
