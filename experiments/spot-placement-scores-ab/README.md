# Spot placement-score A/B

- Status: complete. Run 46194238674 (`b83fd2c`, 2026-11-28 13:59–14:09
  PST) ran 24 rounds, and its cleanup found nothing left.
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

[Run 46194238674](https://github.com/anycloud-sh/anycloud/actions/runs/46194238674):
48 trials, n = 24 per arm, all of which landed a VM. Medians, with p90 in
parentheses (nearest rank). Both include the driver's 1 s polling and the
CLI's start, about 4.5 s for a launch no zone refuses.

| Arm    | On m8a | Accepted s | Running s   | Refused zones per launch, median |
| ------ | ------ | ---------- | ----------- | -------------------------------- |
| today  | 8/24   | 9.5 (9.6)  | 24.8 (27.3) | 2                                |
| scores | 24/24  | 4.6 (5.9)  | 19.8 (22.3) | 0                                |

The `scores` API read every score it asked for.

- **today** started with m8a in us-east-2, its first region. In 16 rounds
  us-east-2's zones refused m8a, and the region-first order then took m8i
  in us-east-2a, after 8.3–12.2 s. In rounds 15–22 us-east-2a had m8a, and
  it landed there in 4.5 s.
- **scores** put us-east-1 first, whose zones scored best for m8a, and
  landed m8a in us-east-1b or 1c every time, in 4.5–6.2 s. In 8 rounds the
  zone it tried first refused it once.
- The run doesn't separate the two parts: type-first ranking alone would
  also have landed m8a, after us-east-2's refusals.

This is one 10-minute window on a Saturday afternoon (PST); capacity varies
by hour.

## Promotion criteria

None: the unit tests in `test/unit/services/gateways/aws.spec.ts` (AWS
candidate region filter › spot placement scores) and
`test/unit/services/launch-targets.spec.ts` cover the ordering.

## Deletion criteria

Delete once the change has merged and these results are in its pull request.
