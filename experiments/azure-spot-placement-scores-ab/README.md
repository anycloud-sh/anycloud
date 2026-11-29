# Azure spot placement-score A/B

- Status: running.
- Decision record: the A/B for ordering Azure spot candidates by Azure's spot
  placement score, the Azure counterpart of
  [AWS's](../spot-placement-scores-ab/README.md).
- Run: `experiments/azure-spot-placement-scores-ab/run.ts` through the
  [Spike workflow](../../.github/workflows/spike.yml) with `azure_subscription`
  `own`. `["probe"]` reads scores and low-priority quota to choose the type and
  regions; `["run", "--type=T", "--regions=a,b,c"]` with `cleanup_arguments`
  `["cleanup"]` runs the A/B. `--rounds=N` (default 20) and `--minutes=M`
  (default 80, when no new round starts) bound it.

## What it does

The run builds two APIs from the dispatched commit: `scores`, the commit
itself, and `today`, a worktree of it with [`change.patch`](change.patch)
(the change's `src/` diff against main) reversed. Both start on the runner
with our subscription's key.

Each round runs both arms once, in random order: a spot Job of one 2-vCPU
type allowed in the run's regions. Our subscription's spot quota is 3 vCPUs a
region, so trials run one at a time and each waits for its VM to be deleted.
A trial records the time from submitting the Job to the API recording its
VM's IP (accepted) and to the Job running (running), the region it landed
in, and how many launch attempts got no VM first. The Job is terminated once
it runs. The report counts the `scores` API's failed score reads, after
which it keeps the price order.

Cleanup terminates every Job of the run through its API, waits for both APIs
to finish cleaning up, and fails if any VM or disk tagged with one of the
run's Jobs is left.

## Results

Pending.

## Promotion criteria

None: the unit tests in `test/unit/services/gateways/azure.spec.ts` (Azure
candidate region filter) cover the ordering.

## Deletion criteria

Delete once the change has merged and these results are in its pull request.
