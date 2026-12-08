import {
  TEST_API_IDENTITY_PREFIX,
  testRunIdentityPrefix,
} from '../../src/api/services/api-identity.js';
import type { ResourceSweepPolicy } from '../../src/api/services/gateways/resource-sweeper';
import {
  TEST_USER_ID,
  TEST_USERNAMES,
} from '../../src/api/services/test-identity.js';

export const CI_RESOURCE_SWEEP_MIN_AGE_MS = 3 * 60 * 60 * 1000;

/**
 * CI shares its cloud accounts with other installations, so it reclaims only
 * test APIs' and test users' resources (old or end-marked) and old unstamped
 * ones. The e2e harness's local API stamps its own owner (`local:<identity>`),
 * so its resources are known by the test identity prefix; the test username
 * and id are what a test-authentication API stamps.
 */
export const CI_RESOURCE_SWEEP_POLICY = {
  reclaimableUserIds: [...TEST_USERNAMES, TEST_USER_ID],
  reclaimableOwnerApiPrefix: TEST_API_IDENTITY_PREFIX,
  includeUnowned: true,
  minAgeMs: CI_RESOURCE_SWEEP_MIN_AGE_MS,
  reclaimMarkedEnded: true,
} satisfies ResourceSweepPolicy;

/**
 * The hourly CI Resource Sweep's: only what a test API stamped. It runs with
 * no test beside it, so nothing proves an old unstamped resource is CI's.
 */
export const CI_TEST_API_SWEEP_POLICY = {
  reclaimableUserIds: [],
  reclaimableOwnerApiPrefix: TEST_API_IDENTITY_PREFIX,
  includeUnowned: false,
  minAgeMs: CI_RESOURCE_SWEEP_MIN_AGE_MS,
  reclaimMarkedEnded: true,
} satisfies ResourceSweepPolicy;

/**
 * One CI run's post-cleanup: exactly what that run's test APIs stamped, at any
 * age, so a test whose runner died leaves nothing past the end of its run.
 */
export function ciRunSweepPolicy(runId: string): ResourceSweepPolicy {
  return {
    reclaimableUserIds: [],
    reclaimableOwnerApiPrefix: testRunIdentityPrefix(runId),
    includeUnowned: false,
    minAgeMs: 0,
    reclaimMarkedEnded: true,
  };
}

/**
 * How a cleanup script runs. `--test-apis-only` sweeps with the hourly policy
 * and skips the scripts' extra passes; `--check` also makes the sweep a dry
 * run that fails on anything it would reclaim; `--run-id <id>` sweeps only
 * that run's resources and also skips the extra passes.
 */
const check = process.argv.includes('--check');
const runIdIndex = process.argv.indexOf('--run-id');
const runPolicy =
  runIdIndex === -1
    ? undefined
    : ciRunSweepPolicy(process.argv[runIdIndex + 1] ?? '');
const testApisOnly =
  check || !!runPolicy || process.argv.includes('--test-apis-only');
export const CI_CLEANUP = {
  check,
  testApisOnly,
  policy:
    runPolicy ??
    (testApisOnly ? CI_TEST_API_SWEEP_POLICY : CI_RESOURCE_SWEEP_POLICY),
};
