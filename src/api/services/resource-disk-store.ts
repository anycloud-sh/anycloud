import { log } from './logger.js';
import type { VmTransport } from './gateways/transport-contract.js';
import { PULL_CONTROL_TIMEOUT_MS } from '../config.js';

// The Premium_LRS OS disk caps Azure GPU pulls at about 70 MB/s while each
// pull writes about 21 GB. Azure's local resource disk has no
// such cap, so on a type that has one the Docker and containerd stores are
// bind-mounted onto it. A SCSI one is mounted at /mnt by cloud-init; a type
// whose only local disk is NVMe gets it raw, so LOCAL_NVME_MOUNT formats and
// mounts it there. A deallocation or redeploy hands the VM a fresh, empty
// resource disk; the boot unit below re-creates the store directories there
// before either daemon starts, and the resumed Job re-pulls its image. Node
// pool Nodes bind kubelet and K3s's containerd the same way.
const STORE_UNIT = 'anycloud-image-store.service';
/** Each store's directory on the resource disk and the path bound onto it. */
const VM_HOST_STORES = {
  docker: '/var/lib/docker',
  containerd: '/var/lib/containerd',
};

const LOCAL_DISK_SCRIPT = '/usr/local/sbin/anycloud-local-disk';

/** The model of Azure's local NVMe disks (`... v2` on newer types). */
export const AZURE_LOCAL_NVME_MODEL = 'Microsoft NVMe Direct Disk';

/**
 * Formats Azure's first local NVMe disk if it is raw (a new or deallocated
 * VM's is) and mounts it at /mnt. It does nothing on a host with a SCSI
 * resource disk, which cloud-init mounts at /mnt later in boot, or without a
 * local NVMe disk, and it leaves a partitioned disk alone. Later local disks
 * on larger sizes stay unused.
 */
export const LOCAL_NVME_MOUNT = [
  'for l in /dev/disk/cloud/azure_resource* /dev/disk/azure/resource*; do',
  '  [ -e "$l" ] && exit 0',
  'done',
  'for b in /sys/block/nvme*; do',
  `  grep -qs "${AZURE_LOCAL_NVME_MODEL}" "$b/device/model" || continue`,
  '  for p in "$b/${b##*/}"p*; do [ -e "$p" ] && continue 2; done',
  '  mountpoint -q /mnt && exit 0',
  '  dev=/dev/${b##*/}',
  // 2: no filesystem or partition table; anything else is left alone.
  '  blkid -p "$dev" >/dev/null 2>&1; rc=$?',
  '  [ "$rc" = 2 ] && { mkfs.ext4 -q -F -E nodiscard "$dev" || exit 1; }',
  '  [ "$rc" = 0 ] || [ "$rc" = 2 ] || exit 1',
  '  mkdir -p /mnt && mount "$dev" /mnt',
  '  exit',
  'done',
].join('\n');

/** Prints `<mountpoint> <KiB> <root KiB>` when the resource disk is mounted,
 * mounting a local NVMe disk first. Azure's udev rules name a SCSI one under
 * /dev/disk/cloud (cloud-init) or /dev/disk/azure (WALinuxAgent,
 * azure-vm-utils); no other cloud has them or Azure's NVMe model. */
export const RESOURCE_DISK_PROBE = [
  `(\n${LOCAL_NVME_MOUNT}\n) || exit 0`,
  'target=',
  'findmnt -n -o SOURCE /mnt | grep -q ^/dev/nvme && target=/mnt',
  'for link in /dev/disk/cloud/azure_resource-part1 /dev/disk/azure/resource-part1; do',
  '  [ -z "$target" ] && [ -e "$link" ] || continue',
  '  target=$(findmnt -n -o TARGET --source "$(readlink -f "$link")" | head -n 1)',
  '  [ -n "$target" ] || exit 0',
  'done',
  '[ -n "$target" ] || exit 0',
  `echo "$target $(df -Pk "$target" | awk 'NR==2 {print $2}') $(df -Pk / | awk 'NR==2 {print $2}')"`,
].join('\n');

/** The resource disk's mount point, or null when the stores stay on the OS
 * disk: no resource disk, an unmounted one, or one smaller than the root
 * filesystem (a requested large OS disk must keep its capacity). */
export function resourceDiskStoreMount(probe: string): string | null {
  const [mount, size, rootSize] = probe.trim().split(/\s+/);
  if (!mount?.startsWith('/') || mount === '/') return null;
  return Number(size) >= Number(rootSize) ? mount : null;
}

export function resourceDiskStoreUnit(mount: string): string {
  const binds = Object.entries(VM_HOST_STORES)
    .map(
      ([store, path]) =>
        `install -d -m 0711 ${mount}/anycloud/${store} ${path} && ` +
        `{ mountpoint -q ${path} || mount --bind ${mount}/anycloud/${store} ${path}; }`,
    )
    .join(' && ');
  return [
    '[Unit]',
    'Description=AnyCloud image stores on the Azure resource disk',
    `RequiresMountsFor=${mount}`,
    // Ubuntu's walinuxagent writes a read-only, immutable warning file to a
    // fresh disk's mount point, which it reads from /proc/mounts. Once the
    // stores are bound, that lookup also returns them, and the warning makes
    // /var/lib/docker immutable.
    'After=ephemeral-disk-warning.service',
    'Before=containerd.service docker.service',
    '',
    '[Service]',
    'Type=oneshot',
    'RemainAfterExit=yes',
    // A deallocated VM's local NVMe disk comes back raw.
    `ExecStartPre=-/bin/sh ${LOCAL_DISK_SCRIPT}`,
    // An unmounted disk leaves the daemons on the OS disk instead of failing them.
    `ExecStart=/bin/sh -c 'mountpoint -q ${mount} || exit 0; ${binds}'`,
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n');
}

/** Wants, not Requires: a failed store unit must not stop the daemons. */
const DAEMON_DROP_IN = `[Unit]\nWants=${STORE_UNIT}\nAfter=${STORE_UNIT}`;

export function resourceDiskStoreInstallCommand(mount: string): string {
  return [
    'set -eu',
    `systemctl is-active --quiet ${STORE_UNIT} && exit 0`,
    `cat > ${LOCAL_DISK_SCRIPT} << 'SCRIPT_EOF'\n${LOCAL_NVME_MOUNT}\nSCRIPT_EOF`,
    `cat > /etc/systemd/system/${STORE_UNIT} << 'UNIT_EOF'\n${resourceDiskStoreUnit(mount)}\nUNIT_EOF`,
    ...Object.keys(VM_HOST_STORES).flatMap((store) => [
      `mkdir -p /etc/systemd/system/${store}.service.d`,
      `cat > /etc/systemd/system/${store}.service.d/anycloud-image-store.conf << 'UNIT_EOF'\n${DAEMON_DROP_IN}\nUNIT_EOF`,
    ]),
    'systemctl daemon-reload',
    `systemctl enable ${STORE_UNIT}`,
    // The stores must be bound before a daemon opens them; restart what ran.
    'active=$(for s in containerd docker; do systemctl is-active --quiet "$s" && echo "$s"; done || true)',
    'for s in docker.socket docker.service containerd.service; do systemctl stop "$s" 2>/dev/null || true; done',
    `rc=0; systemctl start ${STORE_UNIT} || rc=$?`,
    'if [ -n "$active" ]; then systemctl start $active; fi',
    'exit $rc',
  ].join('\n');
}

/**
 * Move the Docker and containerd stores to the Azure resource disk when the
 * VM type has one. Best-effort: on any failure the stores stay on the OS disk.
 */
export async function moveImageStoresToResourceDisk(
  ssh: VmTransport,
  workloadId: string,
  vmIp: string,
): Promise<void> {
  try {
    const { stdout } = await ssh.exec(
      RESOURCE_DISK_PROBE,
      2,
      false,
      PULL_CONTROL_TIMEOUT_MS,
    );
    const mount = resourceDiskStoreMount(stdout);
    if (!mount) return;
    await ssh.exec(
      resourceDiskStoreInstallCommand(mount),
      1,
      false,
      PULL_CONTROL_TIMEOUT_MS,
    );
    log.info('Image stores on the resource disk', {
      id: workloadId,
      ip: vmIp,
      mount,
      probe: stdout.trim(),
    });
  } catch (error) {
    log.warn('Resource disk store setup failed; stores stay on the OS disk', {
      id: workloadId,
      ip: vmIp,
      error,
    });
  }
}
