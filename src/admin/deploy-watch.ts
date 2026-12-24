/**
 * What a failed request for the deploy status means for the watch that
 * made it. Framework-free so it is unit-tested in Node.
 */

/** Consecutive failed requests after which the watch gives up. */
export const MAX_FAILED_POLLS = 5;

/**
 * - "no-permission": the token can't read Actions; asking again won't help.
 * - "stop": the token is no longer valid, or the status has been out of
 *   reach for too long.
 * - "retry": a dropped connection, a 5xx or a rate limit. The watch lasts
 *   minutes, often on a phone; one of these must not end it.
 *
 * `status` is the HTTP status (0: no answer in time, -1: no connection),
 * `message` the error as shown to the author: GitHub answers 403 both for
 * a missing permission and for a rate limit, and only the message tells.
 */
export function afterFailedPoll(status: number, message: string, failures: number, timedOut: boolean): "no-permission" | "stop" | "retry" {
  if (status === 404 || (status === 403 && message.startsWith("권한이 없습니다"))) return "no-permission";
  if (status === 401 || failures >= MAX_FAILED_POLLS || timedOut) return "stop";
  return "retry";
}
