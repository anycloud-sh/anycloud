# Spot placement-score A/B

- Status: running.
- Decision record: the A/B for ordering AWS spot candidates by
  `GetSpotPlacementScores` and ranking repeated `--vm-type` by type before
  region, the proposal of the
  [spot launch strategies spike](https://github.com/anycloud-sh/anycloud/pull/34)
  (run 45259208859), whose arm (e) accepted spot in 1.3 s against 4.8 s for
  fail fast alone.
- Run: `experiments/spot-placement-scores-ab/run.ts` through the
  [Spike workflow](../../.github/workflows/spike.yml), with `arguments`
  `["run"]` and `cleanup_arguments` `["cleanup"]`. `--rounds=N` (default 24),
  `--workers=W` (default 2) and `--minutes=M` (default 70, when no new round
  starts) bound the run.

## What it does

The run builds two APIs from the dispatched commit: `scores`, the commit
itself, and `today`, a worktree of it with [`change.patch`](change.patch)
(the change's `src/` diff against main) reversed. Both start on the runner
with CI's AWS key, and an on-demand Job per region through each makes sure
the Jobs VPC exists before the trials.

Each round runs both arms once, in random order: the spike's arm (a), a spot
Job with
`--vm-type m8a.xlarge --vm-type m8i.xlarge --regions us-east-2,us-east-1,us-west-2`.
A trial records the time from submitting the Job to the API recording its
VM's zone (accepted) and to the Job running (running), the type and zone it
landed on, and how many zones refused it (the gateway's "EC2 refused the
launch in this zone" log lines). The Job is terminated once it runs. The
report counts the `scores` API's failed score reads, after which it keeps
today's order.

Cleanup terminates every Job of the run through its API, waits for both APIs
to finish cleaning up, and fails if any instance or volume tagged with one of
the run's Jobs is left. The inventory (run ID and Job IDs per arm) is in the
runner's temp directory; re-run `["cleanup"]` from the same job to resume.

## Results

Pending.

## Promotion criteria

None: the unit tests in `test/unit/services/gateways/aws.spec.ts` (AWS
candidate region filter › spot placement scores) and
`test/unit/services/launch-targets.spec.ts` cover the ordering.

## Deletion criteria

Delete once the change has merged and these results are in its pull request.
