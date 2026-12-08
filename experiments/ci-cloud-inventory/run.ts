#!/usr/bin/env tsx
/**
 * Inventory of every live VM in CI's AWS account, across all enabled regions,
 * with its anycloud tags and age. With no arguments it changes nothing.
 *
 * `terminate <region>:<instance-id> ...` terminates exactly those instances,
 * after re-reading each one and refusing the batch unless each carries a test
 * API's owner-API stamp. The account also runs the Orca machine and backmesh,
 * so nothing is selected by pattern. (The 2026-12-07 cleanup predated the
 * stamp and matched `d-j-`/`d-svup-` names tagged `anycloud_user=local`.)
 *
 * `azure` lists the VMs a test API stamped in cloud-e2e's Azure subscription;
 * `azure delete <resource-group>/<vm> ...` deletes exactly those VMs with
 * their disks, network interfaces and public IPs. That subscription is
 * another organization's, which runs anycloud too, so both use the test
 * owner-API stamp, never names or user tags, and the log names nothing else.
 *
 * Usage (through spike.yml): yarn tsx experiments/ci-cloud-inventory/run.ts
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_API_IDENTITY_PREFIX } from '../../src/api/services/api-identity.js';

const isTestStamped = (tags: Record<string, string> | undefined) =>
  (tags?.anycloud_owner_api ?? '').startsWith(TEST_API_IDENTITY_PREFIX);

interface Row {
  region: string;
  id: string;
  type: string;
  state: string;
  launched: string;
  ageHours: number;
  name: string;
  tags: Record<string, string>;
}

function aws(args: string[]): any {
  return JSON.parse(
    execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8' }),
  );
}

const [mode, ...targets] = process.argv.slice(2);
if (mode === 'azure') {
  // cloud-e2e's default Azure subscription is shared with another
  // organization, and this log is public: print only VMs anycloud tagged.
  execFileSync(
    'az',
    [
      'login',
      '--service-principal',
      '--username',
      process.env.AZURE_CLIENT_ID ?? '',
      '--password',
      process.env.AZURE_CLIENT_SECRET ?? '',
      '--tenant',
      process.env.AZURE_TENANT_ID ?? '',
      '--output',
      'none',
    ],
    { stdio: 'inherit' },
  );
  const subscription = process.env.AZURE_SUBSCRIPTION_ID ?? '';
  const az = (args: string[]): any => {
    const out = execFileSync(
      'az',
      [...args, '--subscription', subscription, '--output', 'json'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    return out.trim() ? JSON.parse(out) : null;
  };
  if (targets[0] === 'delete') {
    // Exact `<resource-group>/<vm-name>` pairs only. Refuse the whole batch
    // unless each carries a test API's owner-API stamp, so the subscription's
    // other workloads are never touched.
    const plans = targets.slice(1).map((target) => {
      const [group, name] = target.split('/');
      const vm = az(['vm', 'show', '--resource-group', group, '--name', name]);
      if (!isTestStamped(vm.tags)) {
        throw new Error(`Not a test API's VM: ${target}`);
      }
      const nics: string[] = vm.networkProfile.networkInterfaces.map(
        (nic: { id: string }) => nic.id,
      );
      const publicIps: string[] = nics.flatMap((id) =>
        az(['network', 'nic', 'show', '--ids', id]).ipConfigurations.flatMap(
          (ip: { publicIPAddress?: { id: string } }) =>
            ip.publicIPAddress ? [ip.publicIPAddress.id] : [],
        ),
      );
      const disks: string[] = [
        vm.storageProfile.osDisk.managedDisk.id,
        ...vm.storageProfile.dataDisks.map(
          (disk: { managedDisk: { id: string } }) => disk.managedDisk.id,
        ),
      ];
      return {
        target,
        id: vm.id,
        dependents: [...nics, ...publicIps, ...disks],
      };
    });
    for (const plan of plans) {
      az(['vm', 'delete', '--ids', plan.id, '--yes']);
      for (const id of plan.dependents) {
        // A resource created with deleteOption=Delete went with its VM.
        try {
          az(['resource', 'delete', '--ids', id]);
        } catch (error) {
          if (!/ResourceNotFound|NotFound/.test((error as Error).message))
            throw error;
        }
      }
      console.log(
        `deleted ${plan.target} and ${plan.dependents.length} dependents`,
      );
    }
    process.exit(0);
  }
  const vms: any[] = JSON.parse(
    execFileSync(
      'az',
      [
        'vm',
        'list',
        '--subscription',
        process.env.AZURE_SUBSCRIPTION_ID ?? '',
        '--show-details',
        '--output',
        'json',
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    ),
  );
  const ours = vms.filter((vm) => isTestStamped(vm.tags));
  console.log(
    `Azure: ${vms.length} VMs, ${ours.length} stamped by a test API, ${vms.length - ours.length} others not shown`,
  );
  for (const vm of ours) {
    const tags = Object.fromEntries(
      Object.entries(vm.tags as Record<string, string>).filter(([key]) =>
        key.startsWith('anycloud'),
      ),
    );
    console.log(
      [
        vm.location,
        vm.resourceGroup,
        vm.name,
        vm.hardwareProfile?.vmSize,
        vm.powerState,
        vm.timeCreated,
        JSON.stringify(tags),
      ].join(' | '),
    );
  }
  process.exit(0);
}
if (mode === 'terminate') {
  const refused: string[] = [];
  const byRegion = new Map<string, string[]>();
  for (const target of targets) {
    const [region, id] = target.split(':');
    const instance = aws([
      'ec2',
      'describe-instances',
      '--region',
      region,
      '--instance-ids',
      id,
    ]).Reservations[0].Instances[0];
    const tags: Record<string, string> = Object.fromEntries(
      (instance.Tags ?? []).map((t: { Key: string; Value: string }) => [
        t.Key,
        t.Value,
      ]),
    );
    if (!isTestStamped(tags)) {
      refused.push(`${target} ${tags.Name ?? ''}`);
      continue;
    }
    byRegion.set(region, [...(byRegion.get(region) ?? []), id]);
  }
  if (refused.length)
    throw new Error(`Not e2e test VMs: ${refused.join(', ')}`);
  for (const [region, ids] of byRegion) {
    const result = aws([
      'ec2',
      'terminate-instances',
      '--region',
      region,
      '--instance-ids',
      ...ids,
    ]);
    for (const change of result.TerminatingInstances)
      console.log(`${region} ${change.InstanceId} ${change.CurrentState.Name}`);
  }
  process.exit(0);
}

const regions: string[] = aws([
  'ec2',
  'describe-regions',
  '--region',
  'us-east-1',
]).Regions.map((r: { RegionName: string }) => r.RegionName);

if (mode === 'delete-buckets') {
  // Exact names only, each refused unless it is named like an e2e Job's
  // bucket, so backmesh's and other buckets in this account stay. It matches
  // names, not the test stamp, because the 2026-12-08 leftovers predate #79.
  const pattern =
    /^(j-input-d-j-|j-output-d-j-|d-j-|d-svup-|ckpt-d-j-|anycloud-tok2?-)/;
  const refused = targets.filter((name) => !pattern.test(name));
  if (refused.length)
    throw new Error(`Not e2e test buckets: ${refused.join(', ')}`);
  for (const name of targets) {
    const region =
      aws(['s3api', 'get-bucket-location', '--bucket', name])
        .LocationConstraint ?? 'us-east-1';
    execFileSync(
      'aws',
      ['s3', 'rb', `s3://${name}`, '--force', '--region', region],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    console.log(`deleted bucket ${name}`);
  }
  process.exit(0);
}

if (mode === 'resources') {
  // Read-only: unattached EBS volumes, unassociated Elastic IPs and S3
  // buckets, each with its anycloud tags.
  const anycloudTags = (tags: { Key: string; Value: string }[] = []) =>
    JSON.stringify(
      Object.fromEntries(
        tags
          .filter((t) => /anycloud|backmesh/i.test(t.Key))
          .map((t) => [t.Key, t.Value]),
      ),
    );
  for (const region of regions) {
    try {
      const volumes = aws([
        'ec2',
        'describe-volumes',
        '--region',
        region,
        '--filters',
        'Name=status,Values=available',
      ]).Volumes;
      for (const v of volumes)
        console.log(
          `volume | ${region} | ${v.VolumeId} | ${v.Size} GiB ${v.VolumeType} | ${v.CreateTime} | ${anycloudTags(v.Tags)}`,
        );
      const addresses = aws([
        'ec2',
        'describe-addresses',
        '--region',
        region,
      ]).Addresses.filter((a: { AssociationId?: string }) => !a.AssociationId);
      for (const a of addresses)
        console.log(
          `address | ${region} | ${a.AllocationId} | ${a.PublicIp} | ${anycloudTags(a.Tags)}`,
        );
    } catch (error) {
      console.log(
        `error ${region}: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }
  for (const bucket of aws(['s3api', 'list-buckets']).Buckets) {
    let tags = '{}';
    try {
      tags = anycloudTags(
        aws(['s3api', 'get-bucket-tagging', '--bucket', bucket.Name]).TagSet,
      );
    } catch {
      // No tags.
    }
    console.log(`bucket | ${bucket.Name} | ${bucket.CreationDate} | ${tags}`);
  }
  process.exit(0);
}

const rows: Row[] = [];
const errors: string[] = [];
for (const region of regions) {
  try {
    const result = aws([
      'ec2',
      'describe-instances',
      '--region',
      region,
      '--filters',
      'Name=instance-state-name,Values=pending,running,stopping,stopped',
    ]);
    for (const reservation of result.Reservations ?? []) {
      for (const instance of reservation.Instances ?? []) {
        const tags: Record<string, string> = Object.fromEntries(
          (instance.Tags ?? []).map((t: { Key: string; Value: string }) => [
            t.Key,
            t.Value,
          ]),
        );
        rows.push({
          region,
          id: instance.InstanceId,
          type: instance.InstanceType,
          state: instance.State.Name,
          launched: instance.LaunchTime,
          ageHours: Math.round(
            (Date.now() - Date.parse(instance.LaunchTime)) / 3_600_000,
          ),
          name: tags.Name ?? '',
          tags: Object.fromEntries(
            Object.entries(tags).filter(([key]) =>
              /anycloud|backmesh/i.test(key),
            ),
          ),
        });
      }
    }
  } catch (error) {
    errors.push(`${region}: ${(error as Error).message.split('\n')[0]}`);
  }
}

rows.sort((a, b) => b.ageHours - a.ageHours);
const report = { regions: regions.length, instances: rows, errors };
writeFileSync(
  join(process.env.SPIKE_OUTPUT_DIR ?? '.', 'aws-inventory.json'),
  `${JSON.stringify(report, null, 2)}\n`,
);
console.log(
  `AWS: ${rows.length} live instances across ${regions.length} regions`,
);
for (const row of rows) {
  console.log(
    [
      row.region,
      row.id,
      row.type,
      row.state,
      `${row.ageHours}h`,
      row.name,
      JSON.stringify(row.tags),
    ].join(' | '),
  );
}
for (const error of errors) console.log(`error ${error}`);
