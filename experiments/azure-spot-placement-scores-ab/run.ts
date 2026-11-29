#!/usr/bin/env tsx
/**
 * A/B of Azure spot placement-score ordering: main's API against this
 * branch's, one anycloud spot Job each per round, interleaved; see README.md.
 *
 * `probe` reads the subscription's spot placement scores and low-priority
 * quota for 2-vCPU types in the US regions, to pick the run's type and
 * regions. `run --type=T --regions=a,b,c [--rounds=20] [--minutes=80]` builds
 * main's API (this branch with change.patch reversed) beside the branch's,
 * starts both and runs the rounds. `cleanup` terminates the run's Jobs
 * through both APIs and checks Azure for anything left.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ComputeManagementClient } from '@azure/arm-compute';
import { createPipelineRequest } from '@azure/core-rest-pipeline';
import { ClientSecretCredential } from '@azure/identity';
import { writeLocalApiToken } from '../../test/integration/helpers/local-api-token.js';

const root = join(import.meta.dirname, '..', '..');
const output = process.env.SPIKE_OUTPUT_DIR ?? 'spike-evidence';
const state = join(
  process.env.RUNNER_TEMP ?? tmpdir(),
  'azure-spot-placement-scores-ab',
);
const inventoryPath = join(state, 'inventory.json');
const ARMS = {
  today: { dir: join(state, 'today'), port: 18_461 },
  scores: { dir: root, port: 18_462 },
} as const;
type Arm = keyof typeof ARMS;

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const subscription = required('AZURE_SUBSCRIPTION_ID');
const compute = new ComputeManagementClient(
  new ClientSecretCredential(
    required('AZURE_TENANT_ID'),
    required('AZURE_CLIENT_ID'),
    required('AZURE_CLIENT_SECRET'),
  ),
  subscription,
);

interface Inventory {
  runId: string;
  jobs: Record<Arm, string[]>;
}

interface Trial {
  arm: Arm;
  round: number;
  /** Submission to the API recording the VM's IP. */
  acceptedS: number | null;
  /** Submission to the Job running on its VM. */
  runningS: number | null;
  region: string | null;
  /** Launch attempts that got no VM before the one that did. */
  refusals: number;
}

const LANDED_STATES = ['running', 'completed', 'failed', 'invalid'];

const home = (arm: Arm) => join(state, arm);
const apiUrl = (arm: Arm) => `http://127.0.0.1:${ARMS[arm].port}`;
const apiLog = (arm: Arm) => join(home(arm), 'api.log');

function evidence(name: string, value: unknown) {
  mkdirSync(output, { recursive: true });
  writeFileSync(
    join(output, name),
    typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
}

const execFileAsync = promisify(execFile);
async function cli(arm: Arm, args: string[], env: object = {}) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [join(root, 'dist/cli/index.js'), ...args],
    {
      cwd: root,
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ANYCLOUD_DIR: join(home(arm), 'cli'),
        API_URL: apiUrl(arm),
        IS_TEST: 'true',
        CI: 'true',
        GITHUB_TOKEN: 'dummy-token-for-test',
        NO_COLOR: '1',
        ...env,
      },
    },
  ).catch((error: { stderr?: string; stdout?: string; code?: unknown }) => {
    throw new Error(
      `${arm}: anycloud ${args[0]} failed (${String(error.code)}): ${(error.stderr || error.stdout || '').slice(-600)}`,
    );
  });
  return stdout;
}

async function query<T>(arm: Arm, sql: string): Promise<T[]> {
  return (
    JSON.parse(await cli(arm, ['db', 'query', '--json', sql])) as { rows: T[] }
  ).rows;
}

async function until<T>(
  what: string,
  timeoutMs: number,
  intervalMs: number,
  read: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(intervalMs);
  }
}

const shuffle = <T>(items: readonly T[]): T[] =>
  items
    .map((item) => ({ item, key: Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);

const PROBE_REGIONS = [
  'eastus',
  'eastus2',
  'centralus',
  'northcentralus',
  'southcentralus',
  'westcentralus',
  'westus',
  'westus2',
  'westus3',
];
const PROBE_TYPES = [
  'Standard_D2s_v5',
  'Standard_D2as_v5',
  'Standard_D2s_v6',
  'Standard_D2as_v6',
  'Standard_D2ps_v6',
  'Standard_D2pls_v6',
  'Standard_E2s_v5',
  'Standard_F2s_v2',
  'Standard_D2ads_v5',
  'Standard_E2as_v5',
];

/** Azure's regional scores for up to 5 types in up to 8 regions. */
async function scores(types: string[], regions: string[]) {
  const request = createPipelineRequest({
    url: `${compute.$host}/subscriptions/${subscription}/providers/Microsoft.Compute/locations/${regions[0]}/placementScores/spot/generate?api-version=2025-06-05`,
    method: 'POST',
    body: JSON.stringify({
      desiredLocations: regions,
      desiredSizes: types.map((sku) => ({ sku })),
      desiredCount: 1,
      availabilityZones: false,
    }),
  });
  request.headers.set('Content-Type', 'application/json');
  const response = await compute.sendRequest(request);
  if (response.status !== 200)
    throw new Error(`${response.status}: ${response.bodyAsText}`);
  return (
    JSON.parse(response.bodyAsText!) as {
      placementScores: { sku: string; region: string; score: string }[];
    }
  ).placementScores;
}

const chunks = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

/** Scores and low-priority quota, to choose the run's type and regions. */
async function probe() {
  const read: { sku: string; region: string; score: string }[] = [];
  for (const types of chunks(PROBE_TYPES, 5)) {
    for (const regions of chunks(PROBE_REGIONS, 8)) {
      read.push(...(await scores(types, regions)));
    }
  }
  const quota: Record<string, { used?: number; limit?: number }> = {};
  for (const region of PROBE_REGIONS) {
    for await (const usage of compute.usageOperations.list(region)) {
      if (usage.name?.value === 'lowPriorityCores')
        quota[region] = { used: usage.currentValue, limit: usage.limit };
    }
  }
  const table = [
    `| Type | ${PROBE_REGIONS.join(' | ')} |`,
    `| --- | ${PROBE_REGIONS.map(() => '---').join(' | ')} |`,
    ...PROBE_TYPES.map(
      (sku) =>
        `| ${sku} | ${PROBE_REGIONS.map(
          (region) =>
            read.find((s) => s.sku === sku && s.region === region)?.score ??
            '-',
        ).join(' | ')} |`,
    ),
    `| low-priority vCPUs used/limit | ${PROBE_REGIONS.map((region) => `${quota[region]?.used ?? '?'}/${quota[region]?.limit ?? '?'}`).join(' | ')} |`,
  ].join('\n');
  evidence('probe.json', { scores: read, quota });
  evidence('probe.md', `${table}\n`);
  console.log(table);
}

/** today's tree: this commit with the change's source diff reversed. */
function build() {
  const { dir } = ARMS.today;
  if (!existsSync(dir)) {
    execFileSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], {
      cwd: root,
      stdio: 'inherit',
    });
    execFileSync(
      'git',
      [
        'apply',
        '-R',
        join(root, 'experiments/azure-spot-placement-scores-ab/change.patch'),
      ],
      { cwd: dir, stdio: 'inherit' },
    );
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  }
  for (const cwd of [dir, root]) {
    if (!existsSync(join(cwd, 'dist/api/server.js'))) {
      execFileSync('yarn', ['build'], { cwd, stdio: 'inherit' });
    }
  }
}

async function startApi(arm: Arm): Promise<void> {
  mkdirSync(home(arm), { recursive: true });
  const token = randomBytes(32).toString('hex');
  writeLocalApiToken(home(arm), token);
  writeLocalApiToken(join(home(arm), 'cli'), token);
  const log = openSync(apiLog(arm), 'a');
  const api = spawn(
    process.execPath,
    [join(ARMS[arm].dir, 'dist/api/server.js')],
    {
      cwd: ARMS[arm].dir,
      detached: true,
      stdio: ['ignore', log, log],
      env: {
        ...process.env,
        ANYCLOUD_DIR: home(arm),
        SQLITE_PATH: join(home(arm), 'api.db'),
        CIPHER_KEY: '',
        IS_TEST: 'true',
        PORT: String(ARMS[arm].port),
        GITHUB_TOKEN: 'dummy-token-for-test',
      },
    },
  );
  api.unref();
  process.on('exit', () => {
    api.kill('SIGTERM');
    evidence(`api-${arm}.log`, readFileSync(apiLog(arm), 'utf8'));
  });
  await until(`${arm}'s API`, 60_000, 1_000, () =>
    fetch(`${apiUrl(arm)}/health`)
      .then((response) => (response.ok ? true : undefined))
      .catch(() => undefined),
  );
  await cli(arm, ['credentials', 'new', 'azure-spike', '--provider', 'azure'], {
    AZURE_APPLICATION_ID: required('AZURE_CLIENT_ID'),
    AZURE_SECRET: required('AZURE_CLIENT_SECRET'),
    AZURE_SUBSCRIPTION_ID: subscription,
    AZURE_DIRECTORY_ID: required('AZURE_TENANT_ID'),
  }).catch((e: unknown) => {
    // cleanup restarts the API on the same database
    if (!String(e).includes('CREDENTIAL_NAME_EXISTS')) throw e;
  });
}

function record(inventory: Inventory, arm: Arm, jobId: string) {
  inventory.jobs[arm].push(jobId);
  writeFileSync(inventoryPath, JSON.stringify(inventory));
}

/** One spot Job of the type in any of the regions. */
async function trial(
  inventory: Inventory,
  arm: Arm,
  round: number,
  type: string,
  regions: string[],
): Promise<Trial> {
  const jobId = `ab-${inventory.runId}-${arm}-r${round}`;
  record(inventory, arm, jobId);
  const submitted = Date.now();
  await cli(arm, [
    'job',
    'alpine:3.20',
    '--id',
    jobId,
    '--credentials',
    'azure-spike',
    '--regions',
    regions.join(','),
    '--vm-type',
    type,
    '--spot',
    '--max-retries',
    '0',
    '--no-checkpoint',
    '--',
    'sleep',
    '900',
  ]);
  const vm = (sql: string) =>
    `SELECT w.state, v.region, (SELECT COUNT(*) FROM vms f WHERE f.workload_id = w.id AND f.ip IS NULL) AS refused FROM workloads w LEFT JOIN vms v ON v.workload_id = w.id AND v.ip IS NOT NULL WHERE w.id = '${jobId}'${sql}`;
  type Row = { state: string; region: string | null; refused: number };
  const row = await until(`${jobId}'s VM`, 15 * 60_000, 1_000, async () => {
    const [r] = await query<Row>(arm, vm(''));
    return r?.region || ['failed', 'invalid'].includes(r?.state ?? '')
      ? r
      : undefined;
  }).catch(() => undefined);
  const accepted = Date.now();
  const running = row?.region
    ? await until(`${jobId} to run`, 10 * 60_000, 1_000, async () => {
        const [r] = await query<Row>(arm, vm(''));
        return LANDED_STATES.includes(r?.state ?? '') ? Date.now() : undefined;
      }).catch(() => undefined)
    : undefined;
  const [last] = await query<Row>(arm, vm('')).catch(() => [undefined]);
  await cli(arm, ['terminate', jobId]).catch((e: unknown) =>
    console.warn(String(e)),
  );
  // Spot quota is a few vCPUs a region: wait for the VM to go before the next
  // trial, so neither arm meets the other's VM in the quota.
  await until(`${jobId}'s VM to end`, 10 * 60_000, 5_000, async () => {
    const [left] = await query<{ n: number }>(
      arm,
      `SELECT COUNT(*) AS n FROM vms WHERE workload_id = '${jobId}' AND ended_at IS NULL AND ip IS NOT NULL`,
    );
    return left?.n === 0 ? true : undefined;
  }).catch((e: unknown) => console.warn(String(e)));
  return {
    arm,
    round,
    acceptedS: row?.region ? (accepted - submitted) / 1000 : null,
    runningS: running ? (running - submitted) / 1000 : null,
    region: row?.region ?? null,
    refusals: last?.refused ?? row?.refused ?? 0,
  };
}

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
};

function report(trials: Trial[]): string {
  const lines = [
    '| Arm | n | Landed | Accepted s, median (p90) | Running s, median (p90) | Refused attempts per launch, median (total) | Regions |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  const cell = (xs: number[]) =>
    `${quantile(xs, 0.5).toFixed(1)} (${quantile(xs, 0.9).toFixed(1)})`;
  for (const arm of Object.keys(ARMS) as Arm[]) {
    const mine = trials.filter((t) => t.arm === arm);
    const landed = mine.filter((t) => t.acceptedS !== null);
    const regions = new Map<string, number>();
    for (const t of landed)
      regions.set(t.region!, (regions.get(t.region!) ?? 0) + 1);
    lines.push(
      `| ${arm} | ${mine.length} | ${landed.length} | ${cell(landed.map((t) => t.acceptedS!))} | ${cell(landed.flatMap((t) => (t.runningS === null ? [] : [t.runningS])))} | ${quantile(
        mine.map((t) => t.refusals),
        0.5,
      )} (${mine.reduce((n, t) => n + t.refusals, 0)}) | ${[...regions].map(([r, n]) => `${r} ${n}`).join(', ')} |`,
    );
  }
  // The scores arm keeps the price order when Azure refuses the read.
  const unread = readFileSync(apiLog('scores'), 'utf8')
    .split('\n')
    .filter((line) =>
      line.includes('Failed to read Azure spot placement scores'),
    ).length;
  return `${lines.join('\n')}\n\nScore reads that failed: ${unread}\n`;
}

async function run(
  type: string,
  regions: string[],
  rounds: number,
  minutes: number,
) {
  mkdirSync(state, { recursive: true });
  const inventory: Inventory = {
    runId: randomBytes(3).toString('hex'),
    jobs: { today: [], scores: [] },
  };
  writeFileSync(inventoryPath, JSON.stringify(inventory));
  build();
  await Promise.all((Object.keys(ARMS) as Arm[]).map(startApi));
  const trials: Trial[] = [];
  const deadline = Date.now() + minutes * 60_000;
  // Each round runs both arms once, in random order, so drift in capacity
  // hits both alike. One trial at a time: the quota holds one VM a region.
  for (let round = 1; round <= rounds && Date.now() < deadline; round++) {
    for (const arm of shuffle(Object.keys(ARMS) as Arm[])) {
      const t = await trial(inventory, arm, round, type, regions);
      console.log(
        `r${round} ${arm}: ${t.region ?? 'no VM'}, accepted ${t.acceptedS ?? '-'} s, running ${t.runningS ?? '-'} s, ${t.refusals} refused`,
      );
      trials.push(t);
    }
    evidence('trials.json', trials);
    evidence('report.md', report(trials));
  }
  await verifyClean(inventory, regions);
  console.log(report(trials));
}

/** Ends the run's Jobs through both APIs, and checks Azure for what's left. */
async function verifyClean(inventory: Inventory, regions?: string[]) {
  for (const arm of Object.keys(ARMS) as Arm[]) {
    const jobs = inventory.jobs[arm];
    if (!jobs.length) continue;
    await cli(arm, ['terminate', ...jobs]).catch((e: unknown) =>
      console.warn(String(e)),
    );
    const list = jobs.map((id) => `'${id}'`).join(',');
    await until(`${arm}'s API to clean up`, 15 * 60_000, 10_000, async () => {
      const [left] = await query<{ n: number }>(
        arm,
        `SELECT COUNT(*) AS n FROM workloads w WHERE w.id IN (${list}) AND (w.cleaned_at IS NULL OR EXISTS (SELECT 1 FROM vms v WHERE v.workload_id = w.id AND v.ended_at IS NULL))`,
      );
      return left?.n === 0 ? true : undefined;
    });
  }
  const jobs = new Set(Object.values(inventory.jobs).flat());
  const left: { vms: string[]; disks: string[] } = { vms: [], disks: [] };
  for await (const vm of compute.virtualMachines.listAll()) {
    if (jobs.has(vm.tags?.anycloud_deployment ?? '')) left.vms.push(vm.id!);
  }
  for await (const disk of compute.disks.list()) {
    if (jobs.has(disk.tags?.anycloud_deployment ?? ''))
      left.disks.push(disk.id!);
  }
  evidence('cleanup.json', { jobs: jobs.size, regions, left });
  if (left.vms.length || left.disks.length) {
    throw new Error(`Azure resources remain: ${JSON.stringify(left)}`);
  }
}

const [command = 'run', ...rest] = process.argv.slice(2);
const flag = (name: string, fallback: string) =>
  rest.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
if (command === 'probe') {
  await probe();
} else if (command === 'run') {
  await run(
    flag('type', 'Standard_D2s_v5'),
    flag('regions', 'eastus2,centralus,eastus').split(','),
    Number(flag('rounds', '20')),
    Number(flag('minutes', '80')),
  );
} else if (command === 'cleanup') {
  if (!existsSync(inventoryPath)) {
    evidence('cleanup.json', { note: 'no inventory: run created nothing' });
  } else {
    build();
    await Promise.all((Object.keys(ARMS) as Arm[]).map(startApi));
    await verifyClean(
      JSON.parse(readFileSync(inventoryPath, 'utf8')) as Inventory,
    );
  }
} else {
  throw new Error(`Unknown command ${command}`);
}
process.exit();
