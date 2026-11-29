import type { CommonClientOptions } from '@azure/core-client';
import type { PipelinePolicy } from '@azure/core-rest-pipeline';
import { retryAfterMs } from '../../shared/retry-after.js';

// ARM requests carry no default timeout, so a stalled connection holds its
// promise tree (and everything it closes over) in memory indefinitely. This
// is a hang backstop per HTTP attempt, not a latency control; caller-level
// timeouts stay in charge of user-facing timing, and the SDK retry policy
// still retries failed attempts.
const ARM_REQUEST_TIMEOUT_MS = 60_000;

const requestTimeoutPolicy: PipelinePolicy = {
  name: 'anycloudArmRequestTimeout',
  sendRequest: (request, next) => {
    if (!request.timeout) {
      request.timeout = ARM_REQUEST_TIMEOUT_MS;
    }
    return next(request);
  },
};

/**
 * Options for ARM management clients (`@azure/arm-*`): every request gets a
 * timeout so no Azure read can hang forever. Pass as (or spread into) the
 * trailing options argument of the client constructor.
 */
export function armClientOptions(): CommonClientOptions {
  return {
    additionalPolicies: [{ policy: requestTimeoutPolicy, position: 'perCall' }],
  };
}

/**
 * The longest a long-running operation's poll waits, in seconds. The SDK's
 * poller sleeps for each poll response's `Retry-After`, and the Network
 * resource provider's waits held each Job's VNet create for 21 s, for a
 * VNet ready in 2 to 4 (experiments/vm-boot-marks). A throttled (429) response keeps its own: the retry policy reads it.
 */
const LRO_POLL_RETRY_AFTER_CAP_SECONDS = 1;

const lroPollIntervalCapPolicy: PipelinePolicy = {
  name: 'anycloudArmLroPollIntervalCap',
  sendRequest: async (request, next) => {
    const response = await next(request);
    const waitMs = retryAfterMs(response.headers, Date.now());
    if (
      response.status < 300 &&
      waitMs !== undefined &&
      waitMs > LRO_POLL_RETRY_AFTER_CAP_SECONDS * 1000
    ) {
      response.headers.set(
        'retry-after',
        String(LRO_POLL_RETRY_AFTER_CAP_SECONDS),
      );
    }
    return response;
  },
};

/** armClientOptions, with each long-running operation polled at least once a second. */
export function armFastPollClientOptions(
  options: CommonClientOptions,
): CommonClientOptions {
  return {
    ...options,
    additionalPolicies: [
      ...(options.additionalPolicies ?? []),
      { policy: lroPollIntervalCapPolicy, position: 'perCall' },
    ],
  };
}
