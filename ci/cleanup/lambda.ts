#!/usr/bin/env node
/**
 * Cleanup orphaned Lambda resources
 *
 * This script is called by CI before and after Lambda integration test suites
 * to clean up any orphaned resources from previous failed test runs. Lambda
 * has one fixed endpoint, so the runner has a single unit.
 *
 * Usage: npx tsx ci/cleanup/lambda.ts (see ./policy.ts for --test-apis-only
 *        and --check)
 */

import { Lambda } from '../../src/api/services/gateways/lambda';
import { completeCloudConfig } from '../../src/shared/cloud-config.js';
import { CloudConfig, CloudType } from '../../src/shared/cloud.js';
import { CI_CLEANUP } from './policy';
import { runCloudCleanup } from './runner';

async function main() {
  if (!process.env.LAMBDA_API_KEY) {
    console.error(
      'Lambda credentials not found in environment. Please set LAMBDA_API_KEY',
    );
    process.exit(1);
  }

  const region = process.env.LAMBDA_REGION || 'us-east-2';
  const testConfig: CloudConfig = {
    cloudProvider: CloudType.Lambda,
    credentials: {
      apiKey: process.env.LAMBDA_API_KEY,
    },
    region,
    vmType: 'cpu_4x_general',
  };

  await runCloudCleanup({
    cloud: 'Lambda',
    units: [region],
    cleanupUnit: () =>
      new Lambda(completeCloudConfig(testConfig)).sweeper().sweepResources({
        policy: CI_CLEANUP.policy,
        dryRun: CI_CLEANUP.check,
      }),
    check: CI_CLEANUP.check,
  });
}

main().catch((error) => {
  console.error('Cleanup failed:', error);
  process.exit(1);
});
