# VM boot marks

- Status: Run 45099715079 (`2f01caa2d`, 2026-11-23) split the time. Run
  45170484343 (`5b8adaed5`) measured the first cuts against it, and run
  45179926574 (`095d1965a`) added a snapd mask. Run 45186881279 (`2ca4bab54`)
  compared the branch with its baseline, interleaved, ten Jobs per arm on AWS
  and GCP. Diagnose runs 45239655498, 45240676652 and 45241630793 traced
  GCP's stall to its serial console, and run 45242641541 (`aed67c660`)
  measured that cut, interleaved, ten Jobs per arm. Runs 46196339373 and
  46198124284 (2026-11-28) re-measured on today's runner types, with the
  launch. Runs 46232792188 and 46235597993 (`a7560a9b6`, 2026-11-29) measured Azure's
  launch cut against its baseline and a 1 TB disk for the pull, interleaved,
  ten Jobs per arm. Runs 46281482581, 46284616309, 46287616113 and 46290753401
  (2026-11-29) tried Azure's local-disk Cobalt type and launched nothing. Every
  run gave marks from all its Jobs, or launched none, and confirmed cleanup.
  The results are below.
- Decision record: backmesh/backmesh#97, row C14. A backmesh runner's
  queued→first step is 44 s against GitHub's 4 s; 18–22 s of it is between
  the runner VM's kernel start and its container's start, and nothing split
  that time. This run splits it on every cloud, so the cuts go to the largest
  pieces.
- Run: `experiments/vm-boot-marks/run.ts` through the
  [Spike workflow](../../.github/workflows/spike.yml), with `arguments` `[]`
  and `cleanup_arguments` `["cleanup"]`. `["run", "<target>", ...]` runs only
  the named targets (in the table below); `--count=N` sets the Jobs per
  target (default 5). `--rounds=R` runs R rounds of them, and `--serial` runs
  one target at a time in each round, for a small quota. `--baseline` also builds this checkout with `baseline.patch`
  applied, which removes the cut under test: now Azure's launch cut
  (`f4f23ec87`). It runs that API beside the branch's and alternates each
  round's submissions between the two, so both arms meet the same cloud at
  the same time. Regenerate the patch for each cut:
  `git diff HEAD <cut>~1 -- <the cut's files>`.
  `["diagnose", "gcp"]` holds three `ubuntu:24.04` Jobs running and saves
  each host's systemd ordering, critical chains, journal, pressure and disk
  counters, PID 1's counters and what writes to the serial console
  (`diagnose-<id>.txt`), then cleans up.

## What it measures

The run builds the branch, starts its API and uses its CLI. For each target it
starts five VM Jobs at once, shaped like backmesh's 4-vCPU runners: the
runner image of backmesh v0.7.3-rc.3, with Rust preinstalled (1,000 MB of
zstd layers for amd64, 863 MB for arm64, pinned by digest), `--host-docker`,
100 GB disk, `--max-retries 0`.

| Target         | VM types, in order                                       | Regions                         | Disk                                 |
| -------------- | -------------------------------------------------------- | ------------------------------- | ------------------------------------ |
| `aws`          | spot `m8a`, `m8i`, `m7a`, `m7i`, `m6a` (`xlarge`)        | us-east-1, us-east-2, us-west-2 | gp3, 4,000 IOPS, 500 MiB/s           |
| `aws-od`       | on-demand `m8a.xlarge`                                   | us-east-1, us-east-2, us-west-2 | gp3, 4,000 IOPS, 500 MiB/s           |
| `gcp`          | spot `c4d-standard-4`, `n2-standard-4`, `n2d-standard-4` | us-east4, us-central1           | Hyperdisk, 3,000 IOPS, 750 MiB/s     |
| `azure`        | on-demand `Standard_D4s_v5`                              | centralus                       | Premium SSD P10                      |
| `cobalt`       | on-demand `Standard_D4ps_v6` (arm64)                     | eastus2                         | Premium SSD P10                      |
| `ap20`, `ap30` | as `azure`                                               | centralus                       | Premium SSD P20 (512 GB), P30 (1 TB) |
| `cp30`         | as `cobalt`                                              | eastus2                         | Premium SSD P30 (1 TB)               |
| `cpc`, `cpd`   | on-demand `Standard_D4ps_v6`, `Standard_D4pds_v6`        | centralus                       | P10; `cpd` with a local NVMe disk    |
| `cs2`, `cd2`   | spot `Standard_D2ps_v6`, `Standard_D2pds_v6`             | centralus                       | P10; `cd2` with a local NVMe disk    |
| `ads`          | on-demand `Standard_D4ads_v5`                            | centralus                       | P10, with a local SCSI disk          |

Azure runs on our own subscription (`azure_subscription` `own`), whose quota
allows these: 10 vCPUs of `DSv5` in centralus, 32 of `DPSv6` in eastus2 and
centralus, 10 of `Dpdsv6` in eastus, eastus2 and centralus, 3 spot vCPUs,
and none for `Dadsv5` (support ticket 2611290010000075). The Job's argument is
`timings`, which the runner's entrypoint answers at once and exits 0 when it
has no job, so each Job boots exactly as a runner does and then completes.

The branch keeps each host's boot marks on the Job's Running event
(`bootMarks`): seconds since the kernel started, from the user data, systemd,
the API's SSH steps and Docker. `summary.json` gives each target's median per
piece, and per mark:

| Piece                        | From → to                             |
| ---------------------------- | ------------------------------------- |
| launch                       | `submit` → kernel                     |
| kernel and initrd            | kernel → `userspace`                  |
| systemd to cloud-init        | `userspace` → `cloud-init-local`      |
| cloud-init local stage       | `cloud-init-local` → `network-online` |
| network online to user data  | `network-online` → `prepare-start`    |
| Docker install and start     | `prepare-start` → `docker-ready`      |
| image pull (user data)       | `pull-start` → `pull-end`             |
| kernel to sshd               | kernel → `sshd`                       |
| sshd to the API reaching SSH | `sshd` → `api-ssh`                    |
| cloud-init status --wait     | `api-ssh` → `cloud-init-done`         |
| API host setup               | `cloud-init-done` → `api-pull`        |
| pull wait to docker run      | `api-pull` → `container-run`          |
| docker run to start          | `container-run` → `container-started` |
| kernel to container start    | kernel → `container-started`          |

The user data's pieces and the API's run side by side; `container-run` waits
for both. `marks-read` is the uptime at which the API read the marks, just
before it wrote the Running event, so `run.ts` puts the API's times on the
kernel's clock: `submit` is the Job's first event and `vm-request` the API's
record of the launch request that landed, each as the uptime less its seconds
before the Running event. `jobs.json` has every Job's marks, the bytes its pull fetched
(`pull-bytes`), its image-pull telemetry and the API's step times. The run
fails unless every target has marks from all its Jobs.

## Result: today's runner types, 2026-11-28

Run 46196339373 (`8e49a9448`, `["run", "--count=2", "--rounds=5"]`, Azure on
our own subscription) ran ten Jobs each on `aws`, `gcp`, `azure` and
`cobalt`, two of each target per round, submitted interleaved. Run
46198124284 (`1c67f06d5`, `["run", "aws-od", "--count=5", "--rounds=2"]`)
added on-demand `m8a`, because AWS refused spot `m8a.xlarge` in all three
us-east-2 zones on every Job of the first run, so its spot Jobs landed on
`m8i.xlarge`. Every Job gave marks and completed, and cleanup left 0 VMs.
GCP's landed on `c4d-standard-4` in us-central1.

Median (range) of ten Jobs, in seconds. AWS spot ran in us-east-2 (EC2 refused `m8a` there, so it landed on `m8i`); AWS `m8a` is on demand in us-east-1, from a separate, later run:

| Piece                         | AWS spot `m8i`   | AWS `m8a`        | GCP spot `c4d`   | Azure `D4s_v5`      | Azure `D4ps_v6`   |
| ----------------------------- | ---------------- | ---------------- | ---------------- | ------------------- | ----------------- |
| **launch** (submit→kernel)    | 10.4 (9.0–14.0)  | 6.2 (5.7–6.5)    | 17.8 (16.6–18.8) | 42.8 (41.5–45.5)    | 41.9 (40.3–45.8)  |
| of which to launch request    | 5.2              | 1.1              | 1.3              | 29.5                | 29.1              |
| kernel to user data           | 5.8 (5.3–6.8)    | 5.3 (4.3–6.5)    | 6.4 (5.6–7.5)    | 8.8 (7.8–13.1)      | 6.9 (6.1–7.7)     |
| Docker install and start      | 4.0 (3.9–4.2)    | 3.2 (3.1–3.4)    | 3.7 (3.5–4.2)    | 7.7 (5.7–21.9)      | 11.9 (6.3–26.6)   |
| image pull                    | 11.0 (10.7–14.6) | 10.6 (9.8–13.1)  | 17.2 (14.4–23.7) | 51.8 (49.8–54.1)    | 32.6 (29.7–52.2)  |
| of which the final `sync`     | 4.1              | 4.4              | 6.2              | 16.9                | 7.9               |
| pull end to container start   | 0.6 (0.4–0.8)    | 0.5 (0.2–0.6)    | 0.7 (0.5–0.9)    | 1.0 (0.6–1.1)       | 0.6 (0.4–1.4)     |
| kernel to container start     | 20.6 (19.7–25.1) | 19.3 (18.0–20.9) | 27.5 (24.5–33.5) | 68.3 (65.2–73.6)    | 45.0 (41.4–63.7)  |
| **submit to container start** | 33.6 (30.1–35.3) | 25.4 (24.5–27.3) | 45.2 (43.1–50.4) | 110.5 (107.5–118.8) | 88.3 (83.0–109.4) |

The critical path is the same on every Job of every cloud: launch, kernel to
user data, Docker's archive, containerd's start (the pull starts then, at
8–15 s across the targets' medians), the pull, then `docker run`. Docker's own start, sshd and the API's
SSH steps (done at 10.5–22.6 s, medians) run beside the pull and finish before it. The
pulls fetched 1,035–1,067 MB (medians) on amd64 and 902 MB on arm64. `submit` is the
API's first event for the Job, which leaves out the CLI's own call.

- **AWS (25.4 s on `m8a`, 33.6 s on spot).** The launch is 6.2 s on demand.
  Spot, in another region and run, took 4.2 s longer: EC2 refuses `m8a` in each us-east-2 zone in turn (2.9 s),
  and the API takes 0.8 s more to move to `m8i`. The pull runs at about 100 MB/s and is
  the largest piece. Kernel to container start went from 18.3 s with v0.5.6's
  724 MB image to 19.3–20.6 s with this 1,000 MB one.
- **GCP (45.2 s).** The kernel starts 16.4 s after the launch request,
  against about 5 s on AWS. The pull runs at 60 MB/s on the spot Hyperdisk.
  Kernel to container start is 27.5 s, against 36.1 s on `n2` with
  `pd-standard` and the smaller image.
- **Azure (110.5 s on `D4s_v5`, 88.3 s on Cobalt).** Two pieces dominate.
  The API spends about 29 s between the Job's first event and recording its
  launch request, against 1 s elsewhere, in steps that don't log their time;
  splitting them is a follow-up. Then the pull: with no resource disk, it
  writes to the 100 GB Premium SSD (P10: 500 IOPS, 100 MB/s), at 21 MB/s on
  `D4s_v5`, with a 17 s `sync`. That is well under P10's throughput cap, so the limit is likely its 500 IOPS, which this run didn't measure (Cobalt on the same P10 pulls at 28 MB/s). Kernel to container start is 68.3 s, against
  30.7 s on `D4ads_v5`, whose resource disk took the image stores. Cobalt is
  quicker: 45.0 s to the container (Mann–Whitney U=100, exact p<0.0001) and a
  32.6 s pull (U=94, p=0.0003), but it ran in eastus2 and `D4s_v5` in
  centralus, with a smaller image, so this doesn't separate the type from the
  region. The launch doesn't differ (42.8 s and 41.9 s, U=56, p=0.68).
- Not run: `Standard_D4ads_v5`, backmesh's first Azure type, because our
  subscription has no `Dadsv5` quota. With quota, its resource disk should
  take the pull off the P10.

## Result, 2026-11-23: the old types

Run 45099715079 (`2f01caa2d`, 2026-11-23). Each value is the median of five
Jobs, in seconds; the marks are seconds after the kernel started.

| Piece                         | AWS  | GCP  | Azure |
| ----------------------------- | ---- | ---- | ----- |
| kernel to user data           | 5.5  | 7.8  | 8.1   |
| Docker install and start      | 5.1  | 17.3 | 8.5   |
| image pull (user data)        | 8.9  | 19.7 | —     |
| kernel to sshd                | 7.8  | 10.7 | 14.5  |
| sshd to the API reaching SSH  | 1.5  | 14.6 | 2.5   |
| cloud-init status --wait      | 2.5  | 2.7  | 1.2   |
| API host setup                | 1.2  | 2.0  | 2.9   |
| pull wait to docker run       | 5.0  | 15.6 | 16.5  |
| docker run to start           | 0.1  | 0.1  | 2.2   |
| **kernel to container start** | 20.1 | 47.7 | 38.6  |

The pulls fetched 777 MB on AWS and 753 MB on GCP.

- **AWS (20.1 s): the user data is the critical path.** It starts at 5.5 s,
  then installs and starts Docker (5.1 s, of which 4.4 s is the static
  archive's download and unpack) and pulls the image (8.9 s). The API's
  steps end at 16.0 s and then wait for the pull.
- **GCP (47.7 s): something stalls for about 15 s.** Docker's archive lands at
  11.2 s, but `start_docker` doesn't finish until 25.8 s. The API's first SSH
  command runs at 25.4 s, although sshd was up at 10.7 s. On every Job the two
  land within 0.6 s of each other, which points to one blocker for both. After
  it, the pull takes 19.7 s, twice AWS's time for the same bytes.
- **Azure (38.6 s): the pull is on the API's path.** `Standard_D4ads_v5` has a
  resource disk, so the user data skips its pull (initializeVM moves the image
  stores there). The pull then runs over SSH from `api-pull` (20.7 s) and takes
  16.5 s. The boot itself is slow: the network is online at 14.5 s.
- `cloud-init status --wait` and the API's host setup are off the critical
  path on AWS and GCP, where the API waits for the pull anyway. On Azure they
  matter only until the pull moves into the user data.

### A/B: the pull starts once containerd is up

`5b8adaed5` starts containerd as soon as Docker's archive is in and pulls
while iptables installs and dockerd starts. On Azure it first binds the image
stores onto the resource disk, so the pull runs from the user data there too.
Run 45170484343 against run 45099715079, medians in seconds:

| Piece                         | AWS         | GCP         | Azure       |
| ----------------------------- | ----------- | ----------- | ----------- |
| Docker archive to containerd  | — → 0.4     | — → 9.9     | — → 6.8     |
| image pull (user data)        | 8.9 → 8.3   | 19.7 → 20.2 | — → 13.3    |
| of which the final `sync`     | — → 2.8     | — → 5.3     | — → 3.8     |
| pull wait to docker run       | 5.0 → 5.3   | 15.6 → 6.4  | 16.5 → 7.9  |
| docker run to start           | 0.1 → 0.1   | 0.1 → 0.1   | 2.2 → 0.05  |
| **kernel to container start** | 20.1 → 18.3 | 47.7 → 48.2 | 38.6 → 30.7 |

- **AWS −1.8 s** and **Azure −7.9 s**. The Azure pull no longer waits for the
  API's SSH steps, so `cloud-init status --wait` and rclone's install are off
  the critical path on every cloud. Azure's containerd waits 6.8 s for
  cloud-init to mount the resource disk (17.2 s).
- **GCP: sshd waits for Google's guest agent.** `ssh.socket` listens at about
  10 s, but `ssh.service` becomes active 0.5–2 s after
  `google-guest-agent.service`, which becomes active at 17–26 s. The delay
  comes from that ordering, not from the API's 2 s polling or from firewall
  propagation. On three of five Jobs, containerd's start in the user data
  (`daemon-reload` and `systemctl start`) also stalled until about the same
  time, and those three took 48–49 s. On the other two, containerd was up at
  13–14 s, and they took 33.5 s and 36.6 s.
- The GCP pull itself is slow: 15–19 s to fetch and unpack 758 MB and 5 s to
  sync, against AWS's 5.5 s and 2.8 s.

### GCP's stall, and snapd masked

`diagnose` (runs 45174806678 and 45181016123) held three GCP Jobs running
and read each host's systemd evidence:

- `google-guest-agent.service` declares `Before=sshd.service`, Ubuntu's alias
  for `ssh.service`, so sshd starts only after the guest agent (about 19 s).
  Connections wait in `ssh.socket` until then. This ordering is by design: the
  agent regenerates the host keys.
- From 10 s to 30 s, systemd started about one unit every 0.67 s.
  `snapd.seeded` took 20 s seeding the `google-cloud-cli` snap, and
  `cloud-config.service` waits for it. containerd's start sat in that queue.

`095d1965a` masks snapd from bootcmd, as apt's timers already are. In run
45179926574, every Azure VM's uptime jumped about 54 minutes between
`cloud-init-local` and the network stage, as a pre-provisioned VM's does. So
this table counts from `cloud-init-network` to the container's start, in
seconds (medians of five):

| Run                   | AWS  | GCP  | Azure |
| --------------------- | ---- | ---- | ----- |
| 45099715079 (before)  | 14.9 | 40.0 | 31.5  |
| 45170484343 (pull)    | 12.5 | 40.6 | 23.4  |
| 45179926574 (+ snapd) | 12.6 | 35.4 | 23.1  |

Masking snapd cut GCP by 5 s and changed nothing on AWS or Azure. GCP still
lags: with snapd masked, a second `diagnose` shows every unit slow from 10 s
to 30 s. `setvtrgb` took 3.5 s, containerd 7–11 s and sshd 4–9 s. That points
to the whole host being saturated, by I/O or CPU, rather than to one unit.

### Interleaved A/B, ten Jobs per arm

Run 45186881279 (`2ca4bab54`) ran the branch beside its baseline
(`baseline.patch`: no early pull, Azure's user data skips its pull, and no
snapd mask). It alternated submissions in two rounds of five per arm, on AWS
and GCP. Every Job landed on `m8i.xlarge` or `n2-standard-4` and gave marks.
Cleanup left 0 VMs. Network stage to container start, in seconds:

| Target | Baseline median (range) | Branch median (range) | Mann-Whitney  |
| ------ | ----------------------- | --------------------- | ------------- |
| AWS    | 13.3 (11.8–57.2)        | 12.1 (11.6–19.3)      | U=15, p=0.008 |
| GCP    | 43.4 (27.0–56.1)        | 38.2 (27.2–55.4)      | U=49, p=0.94  |

- **AWS: faster.** The branch arm ran at `2ca4bab54`, with the snapd mask
  still in, but run 45179926574 showed the mask changes nothing on AWS, so
  this gain is the early pull's. It starts about 0.8 s sooner on every Job.
  Slow GHCR pulls made the tails (three baseline Jobs at 29–62 s to
  `pull-end`, one branch Job at 23.5 s), so the median's 1.2 s overstates the
  typical gain a little.
- **GCP: no measured change**, either from the early pull or from masking
  snapd, so `524c38acd` drops the mask. GCP's stall goes to a follow-up.
- Azure's cut stands on runs 45099715079 and 45170484343. Per Job, network
  stage to container start went from 26.5–32.9 s to 21.6–24.4 s.

### GCP's serial console

The diagnose runs read each host's counters from boot. GCP's I/O and CPU
pressure stalls matched AWS's (about 2 s and 1 s in all), so the host was not
saturated. The serial console was: it had sent about 370 KB, against AWS's
30 KB, which takes about 32 s at 115200 baud. GCP's Ubuntu image has
`/etc/rsyslog.d/90-google.conf` copy `daemon,kern.*` to `/dev/console`, and
systemd writes each unit's status line to the same console. Once
`secureboot-db`'s `sbkeysync --verbose` logs 75 KB at about 11 s, systemd
waits on the console and starts about one unit every 0.7 s. containerd's
start, the guest agent and so sshd all waited in that queue.

The user data's bootcmd now removes that rule before rsyslog starts; the
journal keeps every message. Run 45242641541 ran it beside `baseline.patch`
(the same branch without the cut), alternating submissions in two rounds of
five per arm. Every Job landed on `n2-standard-4`, gave marks and completed,
and cleanup left 0 VMs. Network stage to container start, in seconds:

| Target | Baseline median (range) | Branch median (range) | Mann-Whitney  |
| ------ | ----------------------- | --------------------- | ------------- |
| GCP    | 40.4 (28.3–47.1)        | 29.1 (24.2–37.6)      | U=14, p=0.007 |

Medians of the marks, seconds after the kernel started:

| Mark               | Baseline | Branch |
| ------------------ | -------- | ------ |
| `containerd-ready` | 21.4     | 11.3   |
| `guest-agent`      | 19.0     | 11.9   |
| `ssh-service`      | 23.1     | 11.6   |
| `api-ssh`          | 28.3     | 12.8   |
| `pull-end`         | 46.6     | 35.3   |
| container started  | 47.3     | 36.1   |

The pull, 24 s from `pull-start` to `pull-end`, is now GCP's critical path.
It is bound by the `pd-standard` disk, whose default is a separate decision.
The rule exists only in GCP's image, so on AWS and Azure the `rm -f` finds
nothing and the run leaves them out.

## Result: Azure's launch and pull, 2026-11-29

Run 46232792188 (`a7560a9b6`, `["run", "azure", "cobalt", "cp30",
"--count=1", "--rounds=10", "--baseline"]`, our own subscription) ran each
target beside `baseline.patch`, alternating submissions, ten rounds of one
Job per arm. `cp30` is `cobalt` on a 1 TB Premium SSD (P30: 5,000 IOPS, 200
MB/s) instead of 100 GB (P10: 500 IOPS, 100 MB/s). Every Job landed on its
type, gave marks and completed, and cleanup left 0 VMs. Both arms log each
launch step's seconds (`Azure launch step` in `api.log`).

### The launch

The cut (`f4f23ec87`) caps a long-running operation's poll interval at 1 s
for the Network client, prepares a Job's NSG and VNet together, and keeps the
region's resource group, provider registrations and shared NSG for 15 minutes
across Jobs. Medians (range) of ten Jobs, in seconds:

| Step                        | `D4s_v5` baseline  | `D4s_v5` cut     | Cobalt baseline   | Cobalt cut       |
| --------------------------- | ------------------ | ---------------- | ----------------- | ---------------- |
| NSG (regional reads)        | 2.3 (1.7–3.6)      | 0.0 (0–2.8)      | 2.6 (1.9–3.5)     | 0.0 (0–3.3)      |
| VNet                        | 21.3 (21.2–21.4)   | 3.8 (2.8–6.3)    | 21.5 (21.1–21.9)  | 6.0 (4.5–9.0)    |
| public IP                   | 3.1                | 3.4              | 3.2               | 2.2              |
| NIC                         | 2.8                | 1.4              | 1.1               | 1.2              |
| **submit → launch request** | 29.8 (27.7–31.0)   | 9.3 (7.9–10.9)   | 29.9 (28.0–31.3)  | 10.6 (8.7–13.1)  |
| launch request → kernel     | 12.5               | 12.8             | 13.0              | 15.4             |
| **submit → container**      | 106.9 (93.9–110.0) | 90.0 (83.9–97.1) | 91.5 (77.9–102.5) | 73.0 (62.5–91.6) |

- **The VNet was the 29 s.** It took 21.3–21.5 s on every Job, ranges
  under 1 s wide, as if the SDK's poller waited out two 10 s `Retry-After`s
  from the Network resource provider for a VNet ready in 2–4 s (the run
  didn't log the headers). Each Job's gateway also read the resource group, two
  provider registrations and the shared NSG again (2.3 s).
- Submit → launch request fell by 20.5 s on `D4s_v5` and 19.3 s on Cobalt
  (Mann–Whitney U=0, p=0.0002 each), and submit → container by 16.9 s and
  18.5 s (U=1, p=0.0002; U=8, p=0.0015). `cp30`, with the same cut, fell from
  86.4 to 67.7 s (U=0).
- Not cut: the VNet's 4–6 s and then the public IP's 2–3 s run one after the
  other; the VNet is still one per Job, which keeps Jobs' VMs apart.
  `D4s_v5`'s kernel to container start was 2.6 s slower in the cut's arm
  (U=9, p=0.002) with no change in its pull's fetch or sync, and Cobalt's
  launch request to kernel 2.4 s slower (U=9, p=0.002); neither step changed
  code.

### The pull and the disk

A temporary change in `a7560a9b6`, not shipped, recorded the stores' disk
counters over the pull. Medians over both arms' 20 Jobs, in seconds or as
labelled:

| Target               | Pull (s) | Written | Write MB/s | Writes/s | Disk busy | Kernel to container |
| -------------------- | -------- | ------- | ---------- | -------- | --------- | ------------------- |
| `D4s_v5`, P10        | 51.1     | 4.5 GB  | 89         | 650      | 96%       | 66.6                |
| Cobalt, P10          | 33.9     | 4.4 GB  | 127        | 430      | 97%       | 46.4                |
| Cobalt, P30 (`cp30`) | 24.9     | 4.4 GB  | 177        | 500      | 94%       | 42.2                |

- **The pull is bound by the disk's throughput, not its IOPS.** It fetches
  1.0 GB (0.9 GB on arm64) but writes 4.4–4.5 GB: the compressed layers into
  containerd's content store and the unpacked files into the snapshots, then
  `sync`. Writes average 140–360 KB, so 430–650 a second fill the disk at
  89 MB/s on `D4s_v5` (P10's cap is 100 MB/s) and 177 MB/s on P30 (cap 200),
  busy 94–97% of the pull.
- P30 cut Cobalt's pull by 9.0 s (U=4, p<0.0001) but its kernel to
  container start only by 4.2 s (U=82, p=0.001): the pull now ends nearer
  the user data's other steps. Cobalt's P10 already writes at 127 MB/s,
  above P10's 100 MB/s cap, likely its credit-based burst.
- **`D4s_v5` on P30.** Run 46235597993 (`a7560a9b6`, `["run", "azure",
"ap30", "--count=1", "--rounds=10"]`, with the launch cut, no baseline)
  ran `azure` and `ap30` interleaved, ten rounds; our `DSv5` quota fits two
  of these VMs at once. Every Job gave marks and completed, and cleanup left
  0 VMs. P30 wrote at 164 MB/s against P10's 96 and cut the pull from 45.3
  to 27.3 s (U=0, p=0.0002), kernel to container start from 60.6 to 47.6 s
  (U=7, p=0.001) and submit to container start from 82.5 to 70.6 s (U=9,
  p=0.002).

## Azure's local-disk types, 2026-11-29: not run

The plan: `Standard_D4ps_v6` against `Standard_D4pds_v6` (the same Cobalt
type with a 220 GB local NVMe disk), ten interleaved Jobs each in one region,
and `D4s_v5` against `D4ads_v5` once `Dadsv5` has quota. Run 46232792188
showed the pull bound by the P10 OS disk's writes. `D4ads_v5`, whose local
disk takes the image stores, went from kernel to container start in 30.7 s
in run 45170484343, with v0.5.6's smaller image; `D4s_v5` took 68.3 s in run 46196339373.

Azure refused every `D4pds_v6` create on our subscription, with 409
`Following SKUs have failed for Capacity Restrictions` and no zone requested:

| Run         | Type, offer              | Region    | Attempts |
| ----------- | ------------------------ | --------- | -------- |
| 46281482581 | `D4pds_v6`, on demand    | eastus2   | 8        |
| 46284616309 | `D4pds_v6`, on demand    | centralus | 6        |
| 46287616113 | `D4pds_v6`, on demand    | eastus    | 8        |
| 46290753401 | `D2pds_v6`, spot (`cd2`) | centralus | 1        |

Those are all the regions where we have `Dpdsv6` quota, over 90 minutes. That
points to a restriction on the subscription, not a passing shortage. The API
read the spot refusal as quota or access and stopped (`invalid`). No VM was
created, and each cleanup confirmed 0 VMs.

### Where the stores go

`D4ads_v5`'s local disk is SCSI. cloud-init mounts it at `/mnt`, and the
user data binds `/var/lib/docker` and `/var/lib/containerd` onto it before
containerd starts. A v6 type's local disk is NVMe, which Azure leaves raw, and
the probe looks only for the SCSI disk's links. So on `D4pds_v6` the stores
would stay on the P10, and the type would pull no faster than `D4ps_v6`. Run
45279526845 (#40) showed the same on `D4ads_v6` and `D4ads_v7`. #84 formats
and mounts the NVMe disk at `/mnt` and binds the stores there; this run
should measure it. `/workspace`, which a `--host-docker` Job such as a
backmesh runner mounts from the host, stays on the OS disk on every type,
`D4ads_v5` included.

### Price

Azure's list prices, Linux, by the hour, from the Retail Prices API on
2026-11-29, and a 10-minute Job with its P10 disk ($0.027 an hour):

| Type       | Region    | On demand | Spot    | 10-minute Job, on demand | 10-minute Job, spot |
| ---------- | --------- | --------- | ------- | ------------------------ | ------------------- |
| `D4ps_v6`  | centralus | $0.158    | $0.0337 | $0.031                   | $0.010              |
| `D4pds_v6` | centralus | $0.208    | $0.0443 | $0.039                   | $0.012              |
| `D4ps_v6`  | eastus2   | $0.140    | $0.0259 | $0.028                   | $0.009              |
| `D4pds_v6` | eastus2   | $0.184    | $0.0340 | $0.035                   | $0.010              |
| `D4s_v5`   | centralus | $0.217    | $0.0401 | $0.041                   | $0.011              |
| `D4ads_v5` | centralus | $0.233    | $0.0430 | $0.043                   | $0.012              |

The local disk adds 31–32% on Cobalt and 7% on x86. At those prices a faster
boot doesn't pay for the disk: cutting 20 s off a 10-minute `D4pds_v6` Job
saves $0.001, and the disk costs $0.008 more. It buys latency, not cost.

### To run it

Once Azure lifts the restriction, with #84 at the commit (its merge, or a
branch carrying both), one dispatch measures the Cobalt pair:
`["run", "cpc", "cpd", "--count=1", "--rounds=10"]`, with `cleanup_arguments`
`["cleanup"]` and `azure_subscription` `own`. `["diagnose", "cpd",
"--count=1"]` lists the devices and the stores' mounts (`== disks` in
`diagnose-<id>.txt`). Once `Dadsv5` has quota, `["run", "azure", "ads",
"--count=1", "--rounds=10"]` measures the x86 pair; both fit the quota at
once. `jobs.json` gives each Job's `pull-bytes` and pull marks, for its MB/s,
and its `vmSeconds`, the VM's billed time.

## Cost

About $1 a run of fifteen 4-vCPU VMs, each up for 2–5 minutes, at on-demand
prices of $0.17–0.20 an hour. The interleaved run's 40 VMs cost about $3,
the serial-console A/B's 20 about $1.50, and the diagnose runs' 10 under $1.
The 2026-11-28 runs' 50 VMs, each up for 2–4 minutes, cost under $1. Run
46232792188's 60 VMs, each up for 2–4 minutes, cost about $1, and its P30
disks about $3 more, as Azure bills a managed disk by the hour. Run
46235597993's 20 VMs cost under $1 and its P30s about $2. The local-disk
runs created no VM.

A Job's disk, at Azure's list prices (East US 2, pay as you go, by the hour): P10
(100 GB) $0.027 an hour, P20 (512 GB) $0.10, P30 (1 TB) $0.185, against $0.19
for a `D4s_v5`. P30 would add about $0.16 to a Job of up to an hour.

## Cleanup

The API's database, the inventory and the API log live in
`$RUNNER_TEMP/vm-boot-marks`. `run` waits until every Job has ended, then
terminates them and waits until the API has ended every VM. `cleanup` restarts
the API from the same state and does the same for the inventory's Jobs. If the
runner is lost with its state, the run's Job IDs
(`boot-marks-<target>-<run>-<n>`) are in the run log: delete their VMs by
those names.

## Promotion criteria

None. The unit tests cover the marks; this run reads them on real hosts.

## Deletion criteria

Delete this directory once the cuts it informs are measured.
