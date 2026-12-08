# CI cloud inventory

- Status: run 47870006564 listed AWS, run 47871515077 terminated 25 leaked
  e2e VMs there, and runs 48075623949 and 48076208276 listed and deleted 15 in
  cloud-e2e's Azure subscription (2026-12-07 and 08). The results are below.
- Decision record: the owner's request on 2026-12-07 to find and stop CI test
  VMs left running in our cloud accounts, recorded in the handbook postmortem
  `postmortems/2026-12-07-ci-test-vm-leaks.md`.
- Run: `experiments/ci-cloud-inventory/run.ts` through the
  [Spike workflow](../../.github/workflows/spike.yml), with `arguments` `[]`
  (AWS list), `["terminate", "<region>:<id>", ...]`, `["resources"]`,
  `["delete-buckets", "<name>", ...]`, `["azure"]` or
  `["azure", "delete", "<group>/<vm>", ...]`, and no `cleanup_arguments`.

Lists every live EC2 instance in CI's AWS account, across all enabled regions,
with its anycloud tags and age. With no arguments it changes nothing.
`terminate <region>:<instance-id> ...` terminates exactly the named instances.
It first re-reads each one and refuses the whole batch unless each carries a
test API's owner-API stamp (#79). The account also runs the Orca machine and
backmesh, so nothing is selected by pattern.

`azure` lists only the VMs a test API stamped in cloud-e2e's default Azure
subscription. That subscription belongs to another organization that also runs
anycloud, so names and user tags can't tell its VMs from ours, and the public
log must not name them. `azure delete <resource-group>/<vm> ...` deletes exactly
those VMs with their disks, network interfaces and public IPs, under the same
stamp refusal.

The 2026-12-07 and 08 cleanup below predated these guards: its leaks had no
stamp, so it matched `d-j-`, `d-svup-` and `c-manage-` names on exact IDs, and
the first Azure listing printed the other organization's VM names. Those runs'
logs were deleted on 2026-12-08.

Run it through `spike.yml` with experiment `ci-cloud-inventory`. The inventory
report is `aws-inventory.json` in the run's evidence artifact.

## Result (2026-12-07)

On 2026-12-07, Lambda's account had five A10s that e2e runs leaked on Nov 23 and
Nov 28, about $155/day. GCP's CI project had six leaked Job VMs from Nov 7 to
Nov 28. Their teardown never ran: one run was cancelled, and in another the
runners were shut down mid-test. The hourly sweep could not see them because e2e
APIs only began stamping the test identity in #79 (Nov 29). Both sets were
deleted by hand.

[Run 47870006564](https://github.com/anycloud-sh/anycloud/actions/runs/47870006564)
found 30 live instances in AWS across 17 regions:

- 25 leaked e2e VMs (`d-j-*`, `d-svup-*`, `anycloud_user=local`, no test
  stamp) in us-east-1, us-east-2 and us-west-2, about $55/day. All were built
  by anycloud 0.1.74 to 0.1.84, so they predate #79 too. Some launch times read
  Dec 3 because spot VMs that stop and restart get a new EC2 launch time.
- The Orca machine (`orca-aws-2`), backmesh's cluster node, and backmesh's
  runners (`bml-*`, `bmxusdj-*`), which are not CI's.

[Run 47871515077](https://github.com/anycloud-sh/anycloud/actions/runs/47871515077)
terminated the 25.

No leaked resource found on any cloud was created after #79. Because the AWS
account also holds the Orca machine and backmesh, an alarm on any old instance
only works for Lambda, whose account only CI and spikes use. The CI Resource
Sweep now runs that alarm for Lambda.

On 2026-12-08,
[run 48075623949](https://github.com/anycloud-sh/anycloud/actions/runs/48075623949)
found 15 of our VMs in that Azure subscription: 9 e2e VMs from Nov 9 to 28,
and 6 VMs from three managed-cluster tests on Sep 2 to 4.
[Run 48076208276](https://github.com/anycloud-sh/anycloud/actions/runs/48076208276)
deleted them, and a re-list showed only the other organization's VMs left.

## Promotion criteria

None planned. The CI Resource Sweep reclaims stamped test resources every
hour, and each e2e run's post-cleanup removes its own. Promote a periodic
account-wide inventory only if a leak outside those stamps is found again.

## Deletion criteria

Delete this experiment once a month of CI Resource Sweep runs and one more
inventory find no leaked e2e VMs on any cloud.

On 2026-12-08 `resources` listed AWS's unattached EBS volumes, unassociated
Elastic IPs and S3 buckets
([run 48140273072](https://github.com/anycloud-sh/anycloud/actions/runs/48140273072)).
There were no volumes or idle IPs, and 34 e2e buckets from Nov 9 to 28 without
a test stamp. `delete-buckets`, which refuses any name not shaped like an e2e
Job's bucket, deleted them
([run 48142355771](https://github.com/anycloud-sh/anycloud/actions/runs/48142355771)),
and a re-list
([run 48142959539](https://github.com/anycloud-sh/anycloud/actions/runs/48142959539))
showed only backmesh's buckets and two experiment buckets left. GCP's CI project
had no unattached disks or reserved IPs; its 30 test buckets (51.5 GB) were
deleted with gcloud.
