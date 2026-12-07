# CI cloud inventory

Read-only list of every live EC2 instance in CI's AWS account, across all
enabled regions, with its anycloud tags and age. It changes nothing.

It was written on 2026-12-07 after five leaked Lambda A10s and six leaked GCP
Job VMs were found running for days. Both leaks came from e2e runs from before
the hourly sweep could recognize test resources (#79). This run checks whether
AWS has the same leftovers.

Run it through `spike.yml` with experiment `ci-cloud-inventory` and no
arguments. The report is `aws-inventory.json` in the run's evidence artifact.
