#!/usr/bin/env tsx
/**
 * Read-only inventory of every live VM in CI's AWS account, across all enabled
 * regions, with its anycloud tags and age. It changes nothing.
 *
 * Usage (through spike.yml): yarn tsx experiments/ci-cloud-inventory/run.ts
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

const regions: string[] = aws([
  'ec2',
  'describe-regions',
  '--region',
  'us-east-1',
]).Regions.map((r: { RegionName: string }) => r.RegionName);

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
