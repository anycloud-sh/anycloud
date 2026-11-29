import type { WorkloadEventMetadataInput } from '../workload-event-metadata.js';
import type { StoredWorkload } from '../workload-record.js';
import { WorkloadState, type EndReason } from '../../../shared/workload.js';
import { SETUP_RECOVERY_MAX_RETRIES } from '../../config.js';

/** The reads and the outcome write the VM Job's own retry cap needs. */
interface VmJobMaxRetriesPersistence {
  store: { lastVmPreempted(workloadId: string): Promise<boolean> };
  events: {
    countRecoveries(
      workloadId: string,
    ): Promise<{ disruptions: number; setup: number }>;
  };
  outcomes: {
    publishTerminalOutcome(
      workloadId: string,
      targetState: WorkloadState,
      expectedState: WorkloadState,
      options?: {
        metadata?: WorkloadEventMetadataInput;
        endReason?: EndReason;
        lastAttemptEndReason?: EndReason;
      },
    ): Promise<boolean>;
  };
}

/**
 * Why a VM Job is past its own --max-retries, or null: its disruptions exceed
 * the cap, or its setup was reclaimed or lost more than
 * SETUP_RECOVERY_MAX_RETRIES times.
 */
export async function pastMaxRetries(
  events: VmJobMaxRetriesPersistence['events'],
  { id, maxRetries }: Pick<StoredWorkload, 'id' | 'maxRetries'>,
): Promise<string | null> {
  if (maxRetries === null) return null;
  const { disruptions, setup } = await events.countRecoveries(id);
  if (disruptions > maxRetries) return `max retries (${maxRetries}) reached`;
  return setup > SETUP_RECOVERY_MAX_RETRIES
    ? `setup lost its VM more than ${SETUP_RECOVERY_MAX_RETRIES} times`
    : null;
}

/**
 * A VM Job's own `--max-retries` (RFC 0049 C3) caps its disruptions: each
 * reclaimed or lost host after its container started is one Recovering
 * transition. Past the cap it ends
 * the Job with what ended the attempt, so 0 ends a Spot Job as `reclaimed`.
 * Null while within the cap or with no cap; the system's budgets then apply.
 */
export async function endAtMaxRetries(
  { store, events, outcomes }: VmJobMaxRetriesPersistence,
  workload: Pick<StoredWorkload, 'id' | 'maxRetries'>,
  state: WorkloadState,
): Promise<{ disposition: 'completed' | 'stale' } | null> {
  const { id } = workload;
  const reason =
    state === WorkloadState.Recovering
      ? await pastMaxRetries(events, workload)
      : null;
  if (!reason) return null;
  const endReason: EndReason = (await store.lastVmPreempted(id))
    ? 'reclaimed'
    : 'lost';
  const published = await outcomes.publishTerminalOutcome(
    id,
    WorkloadState.Failed,
    state,
    // Both name what ended the last attempt, as on a pool.
    {
      endReason,
      lastAttemptEndReason: endReason,
      metadata: { reason },
    },
  );
  return { disposition: published ? 'completed' : 'stale' };
}
