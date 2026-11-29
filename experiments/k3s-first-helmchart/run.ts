#!/usr/bin/env tsx
/**
 * Local measurement on the spike runner (anycloud-sh/anycloud#57): how often
 * a fresh K3s server loses the cluster's first HelmChart, the API's Traefik,
 * so helm-controller never makes its install Job. That is kine#731 (#770 for
 * the first create): K3s v1.35.5's kine (v0.15.0) can send a watch progress
 * notification before an event, and the apiserver's watch cache then drops
 * the event for good. K3s v1.35.10 carries kine v0.16.5, with kine#746's fix.
 *
 * `run [--iterations=N] [--load]` (default 40) alternates the two K3s builds, N
 * servers each. Every iteration starts a fresh server with the management
 * VM's disables and no agent, writes ConfigMaps in the background as a boot
 * does, creates the boot's own ingress HelmChart right after readyz, and
 * waits 90 s for its install Job. `--load` pins the server to one CPU that
 * three busy loops share, so kine's watcher lags as on a busy small VM. Nothing leaves the runner; every server is
 * stopped and its data removed before the next. `summary.json` and
 * `iterations.json` in SPIKE_OUTPUT_DIR hold the counts and each iteration.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  API_INGRESS_RELEASE,
  apiIngressHelmChart,
  helmJobName,
} from '../../src/shared/api-ingress.js';

const BUILDS = [
  {
    version: 'v1.35.5+k3s1',
    sha256: '267d18da7b3c837d82283f0588fb9031a8a6ff3c0dac772c260c40852ce515f6',
  },
  {
    version: 'v1.35.10+k3s1',
    sha256: '5cd49f0faca5b2ea4355d4761e7b1445b8aa05cd50e612fd9c370551db49e5e2',
  },
] as const;
const JOB_WAIT_MS = 90_000;
/** With `--load`, the server shares one CPU with busy loops, as on a busy small VM. */
const load = process.argv.includes('--load');
const LOAD_LOOPS = 3;
const output = process.env.SPIKE_OUTPUT_DIR ?? 'spike-evidence';
const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'k3s-hc-'));

function run(command: string, args: string[], input?: string) {
  return spawnSync(command, args, { encoding: 'utf8', input });
}

function download(build: (typeof BUILDS)[number]): string {
  const path = join(work, `k3s-${build.version}`);
  const url = `https://github.com/k3s-io/k3s/releases/download/${encodeURIComponent(build.version)}/k3s`;
  const got = run('curl', ['-sSfL', '--retry', '5', url, '-o', path]);
  if (got.status !== 0) throw new Error(`download ${url}: ${got.stderr}`);
  const sum = run('sha256sum', [path]).stdout.split(' ')[0];
  if (sum !== build.sha256) throw new Error(`${build.version}: sha256 ${sum}`);
  run('chmod', ['755', path]);
  return path;
}

interface Iteration {
  version: string;
  index: number;
  readySeconds: number | null;
  jobSeconds: number | null;
  listed: boolean;
  consistencyFailures: number;
}

async function iteration(
  binary: string,
  version: string,
  index: number,
): Promise<Iteration> {
  const dir = join(work, `server-${index}`);
  mkdirSync(dir, { recursive: true });
  const kubeconfig = join(dir, 'kubeconfig');
  const log = join(dir, 'k3s.log');
  const server: ChildProcess = spawn(
    'sudo',
    [
      ...(load ? ['taskset', '-c', '0'] : []),
      binary,
      'server',
      '--disable-agent',
      `--data-dir=${join(dir, 'data')}`,
      `--write-kubeconfig=${kubeconfig}`,
      '--write-kubeconfig-mode=644',
      '--disable=traefik,servicelb,metrics-server',
      `--log=${log}`,
    ],
    { stdio: 'ignore' },
  );
  const kubectl = (args: string[], input?: string) =>
    run(
      'sudo',
      [binary, 'kubectl', `--kubeconfig=${kubeconfig}`, ...args],
      input,
    );
  const started = Date.now();
  let churn: ChildProcess | undefined;
  let result: Iteration | undefined;
  try {
    let readySeconds: number | null = null;
    while (Date.now() - started < 120_000) {
      if (kubectl(['get', '--raw=/readyz']).stdout === 'ok') {
        readySeconds = (Date.now() - started) / 1000;
        break;
      }
      await sleep(500);
    }
    if (readySeconds === null)
      return (result = {
        version,
        index,
        readySeconds,
        jobSeconds: null,
        listed: false,
        consistencyFailures: 0,
      });
    // A boot's write churn: Nodes, Pods and Leases change while it creates the chart.
    churn = spawn(
      'bash',
      [
        '-c',
        `for i in $(seq 1 100000); do sudo ${binary} kubectl --kubeconfig=${kubeconfig} -n default create configmap churn-$i --from-literal=i=$i >/dev/null 2>&1; done`,
      ],
      { stdio: 'ignore' },
    );
    // As the boot does: the CRD first, then the chart.
    while (
      kubectl([
        'wait',
        '--for=condition=established',
        'crd/helmcharts.helm.cattle.io',
        '--timeout=10s',
      ]).status !== 0
    )
      await sleep(500);
    const created = kubectl(
      ['create', '-f', '-'],
      JSON.stringify(apiIngressHelmChart()),
    );
    if (created.status !== 0) throw new Error(`create: ${created.stderr}`);
    const createdAt = Date.now();
    let jobSeconds: number | null = null;
    while (Date.now() - createdAt < JOB_WAIT_MS) {
      if (
        kubectl([
          '-n',
          'kube-system',
          'get',
          `job/${helmJobName(API_INGRESS_RELEASE)}`,
        ]).status === 0
      ) {
        jobSeconds = (Date.now() - createdAt) / 1000;
        break;
      }
      await sleep(1000);
    }
    // What helm-controller's informer would list: the watch cache.
    const listed = kubectl([
      'get',
      '--raw',
      '/apis/helm.cattle.io/v1/helmcharts?resourceVersion=0',
    ]).stdout.includes(`"name":"${API_INGRESS_RELEASE}"`);
    const consistencyFailures = run('sudo', [
      'grep',
      '-c',
      'Cache consistency check failed',
      log,
    ]).stdout.trim();
    return (result = {
      version,
      index,
      readySeconds,
      jobSeconds,
      listed,
      consistencyFailures: Number(consistencyFailures) || 0,
    });
  } finally {
    churn?.kill('SIGKILL');
    // sudo relays the signal to this iteration's server alone.
    const exited = new Promise((resolve) =>
      server.exitCode === null ? server.once('exit', resolve) : resolve(null),
    );
    run('sudo', ['kill', '-TERM', String(server.pid)]);
    await exited;
    // A lost chart's server log, for the cause.
    if (result?.jobSeconds === null)
      run('sudo', ['cp', log, join(output, `lost-${version}-${index}.log`)]);
    run('sudo', ['rm', '-rf', dir]);
  }
}

async function main(): Promise<void> {
  const [phase, ...flags] = process.argv.slice(2);
  if ((phase ?? 'run') !== 'run')
    throw new Error('Usage: run [--iterations=N] [--load]');
  const iterations = Number(
    flags.find((flag) => flag.startsWith('--iterations='))?.split('=')[1] ?? 40,
  );
  mkdirSync(output, { recursive: true });
  const binaries = BUILDS.map((build) => download(build));
  const loops = load
    ? Array.from({ length: LOAD_LOOPS }, () =>
        spawn(
          'bash',
          ['-c', 'exec taskset -c 0 bash -c "while :; do :; done"'],
          {
            stdio: 'ignore',
          },
        ),
      )
    : [];
  const results: Iteration[] = [];
  for (let index = 0; index < iterations * BUILDS.length; index++) {
    const which = index % BUILDS.length;
    const result = await iteration(
      binaries[which]!,
      BUILDS[which]!.version,
      index,
    );
    results.push(result);
    console.log(JSON.stringify(result));
    writeFileSync(
      join(output, 'iterations.json'),
      `${JSON.stringify(results, null, 2)}\n`,
    );
  }
  const summary = BUILDS.map(({ version }) => {
    const mine = results.filter((result) => result.version === version);
    const ready = mine.filter((result) => result.readySeconds !== null);
    return {
      version,
      servers: mine.length,
      ready: ready.length,
      lost: ready.filter((result) => result.jobSeconds === null).length,
      unlisted: ready.filter((result) => !result.listed).length,
      withConsistencyFailures: ready.filter(
        (result) => result.consistencyFailures > 0,
      ).length,
    };
  });
  for (const loop of loops) loop.kill('SIGKILL');
  writeFileSync(
    join(output, 'summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
  rmSync(work, { recursive: true, force: true });
}

await main();
