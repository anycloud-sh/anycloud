# K3s first HelmChart

- Status: written for anycloud-sh/anycloud#57; results below once run.
- Decision record: anycloud-sh/anycloud#57. A GCP management VM's boot looped
  on `ingressroutes.traefik.io not Established in 3 minutes` while K3s logged
  `Cache consistency check failed group="helm.cattle.io" resource="helmcharts"`:
  helm-controller never saw the cluster's first HelmChart, the API's Traefik,
  so it never made the install Job. That is kine#731 (reported for a first
  create as kine#770): the pinned K3s v1.35.5's kine v0.15.0 can send a watch
  progress notification ahead of an event, and the apiserver's watch cache
  then drops the event for good. K3s v1.35.9 and later carry kine v0.16.5,
  which has the fix (kine#746, backported to kine's release-0.16). This
  measures how often each build loses the chart, to justify the bump.
- Run: `experiments/k3s-first-helmchart/run.ts` through the
  [Spike workflow](../../.github/workflows/spike.yml), with `arguments`
  `["run", "--iterations=40"]` (`"--load"` added pins each server to one CPU shared with three busy loops) and no `cleanup_arguments`: it runs only on
  the spike runner, and every server stops and its data goes before the next.

## What it measures

Each iteration, alternating v1.35.5+k3s1 and v1.35.10+k3s1, starts a fresh
`k3s server --disable-agent` with the management VM's disables (`traefik`,
`servicelb`, `metrics-server`), so the chart is the cluster's first. It
writes ConfigMaps in the background as a boot's Nodes, Pods and Leases do,
creates the boot's own ingress HelmChart (`apiIngressHelmChart()`) once the
CRD is Established, and waits 90 s for `job/helm-install-anycloud-api-ingress`.
`summary.json` counts, per build, the servers that came up, the charts lost
(no Job), the charts missing from the watch cache's list
(`resourceVersion=0`) and the servers that logged a cache consistency
failure; `iterations.json` has each one, and `lost-*.log` a lost chart's
server log.

## Promotion and deletion

Nothing is promoted: the fix is the K3s pin. Delete this directory once the
pin moves past v1.35.10 or the result is recorded on #57.
