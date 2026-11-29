# Azure spot placement-score A/B

- Status: complete. Probe run 46287719135 (`5faeec7`) and A/B run
  46288424238 (`9f4057d`, 2026-11-29 09:15–10:18 PST, 20 rounds); the run's
  check found nothing left. Its separate cleanup step then failed on a
  re-saved credential, since fixed.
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
VM's IP (accepted), the region it landed in, and how many launch attempts
got no VM first. The Job is terminated once its VM is accepted. The report counts the `scores` API's failed score reads, after
which it keeps the price order.

Cleanup terminates every Job of the run through its API, waits for both APIs
to finish cleaning up, and fails if any VM or disk tagged with one of the
run's Jobs is left.

## Results

[Probe 46287719135](https://github.com/anycloud-sh/anycloud/actions/runs/46287719135):
our subscription's service principal can read scores, and every one of 10
2-vCPU types (D2s_v5, D2as_v5, D2s_v6, D2as_v6, D2ps_v6, D2pls_v6, E2s_v5,
F2s_v2, D2ads_v5, E2as_v5) in all 9 US regions scored
`RestrictedSkuNotAvailable`, with `isQuotaAvailable` true and 0 of 3
low-priority vCPUs used in each region. The scores arm therefore ranks every
candidate 0 and keeps the price order, so on this subscription the A/B can
only show the read's cost and that spot launches still land, not a gain.

[A/B 46288424238](https://github.com/anycloud-sh/anycloud/actions/runs/46288424238):
a spot `Standard_D2s_v5` Job in `eastus2,centralus,eastus`, n = 20 per arm,
interleaved. Medians, with p90 (nearest rank); both include the driver's 1 s
polling and the CLI's start.

| Arm    | Landed | Accepted s  | Range s   | Refused attempts | Region       |
| ------ | ------ | ----------- | --------- | ---------------- | ------------ |
| today  | 20/20  | 26.0 (31.7) | 22.2–32.8 | 0                | centralus 20 |
| scores | 20/20  | 26.4 (30.3) | 23.4–30.8 | 0                | centralus 20 |

The `scores` API read every score it asked for (0 failed reads). A two-sided
Mann–Whitney test finds no difference (U = 167, p ≈ 0.37, normal
approximation): the read, beside the quota reads, costs no measurable time.
Both arms took centralus, the cheapest, every time, and no region refused a
launch, so this window had nothing for scores to fix.

A run that shows a gain needs a subscription where Azure scores the type, or
a type with scarce spot capacity, which needs more than 3 spot vCPUs a region.

## Promotion criteria

None: the unit tests in `test/unit/services/gateways/azure.spec.ts` (Azure
candidate region filter) cover the ordering.

## Deletion criteria

Delete once the change has merged and these results are in its pull request.
