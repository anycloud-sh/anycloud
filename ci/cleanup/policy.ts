import { TEST_API_IDENTITY_PREFIX } from '../../src/api/services/api-identity.js';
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

/** `--check`: sweep as a dry run and fail on anything it would reclaim. */
export const CI_RESOURCE_SWEEP_CHECK = process.argv.includes('--check');
