import { describe, expect, it, vi } from 'vitest';
import { endAtMaxRetries } from '../../../../src/api/services/workload-workflows/vm-job-max-retries.js';
import { WorkloadState } from '../../../../src/shared/workload.js';

function persistence(recoveries: number, preempted: boolean, setup = 0) {
  return {
    store: { lastVmPreempted: vi.fn(async () => preempted) },
    events: {
      countRecoveries: vi.fn(async () => ({ disruptions: recoveries, setup })),
    },
    outcomes: { publishTerminalOutcome: vi.fn(async () => true) },
  };
}

describe('endAtMaxRetries', () => {
  it('ends a Spot VM Job at its first reclaim with --max-retries 0', async () => {
    const deps = persistence(1, true);
    await expect(
      endAtMaxRetries(
        deps,
        { id: 'job-a', maxRetries: 0 },
        WorkloadState.Recovering,
      ),
    ).resolves.toEqual({ disposition: 'completed' });
    expect(deps.events.countRecoveries).toHaveBeenCalledWith('job-a');
    expect(deps.outcomes.publishTerminalOutcome).toHaveBeenCalledWith(
      'job-a',
      WorkloadState.Failed,
      WorkloadState.Recovering,
      {
        endReason: 'reclaimed',
        lastAttemptEndReason: 'reclaimed',
        metadata: { reason: 'max retries (0) reached' },
      },
    );
  });

  it('names a lost host lost', async () => {
    const deps = persistence(3, false);
    await endAtMaxRetries(
      deps,
      { id: 'job-a', maxRetries: 2 },
      WorkloadState.Recovering,
    );
    expect(deps.outcomes.publishTerminalOutcome).toHaveBeenCalledWith(
      'job-a',
      WorkloadState.Failed,
      WorkloadState.Recovering,
      expect.objectContaining({ endReason: 'lost' }),
    );
  });

  it('leaves the system budgets to a Job within its cap, without one, or retrying a deploy', async () => {
    for (const [maxRetries, state] of [
      [1, WorkloadState.Recovering],
      [null, WorkloadState.Recovering],
      [0, WorkloadState.Retrying],
    ] as const) {
      const deps = persistence(1, true);
      await expect(
        endAtMaxRetries(deps, { id: 'job-a', maxRetries }, state),
      ).resolves.toBeNull();
      expect(deps.outcomes.publishTerminalOutcome).not.toHaveBeenCalled();
    }
  });

  it('ends a capped Job whose setup lost its VM more than five times', async () => {
    for (const [setup, ends] of [
      [5, false],
      [6, true],
    ] as const) {
      const deps = persistence(0, true, setup);
      await endAtMaxRetries(
        deps,
        { id: 'job-a', maxRetries: 0 },
        WorkloadState.Recovering,
      );
      expect(deps.outcomes.publishTerminalOutcome).toHaveBeenCalledTimes(
        ends ? 1 : 0,
      );
    }
    const deps = persistence(0, true, 6);
    await endAtMaxRetries(
      deps,
      { id: 'job-a', maxRetries: 0 },
      WorkloadState.Recovering,
    );
    expect(deps.outcomes.publishTerminalOutcome).toHaveBeenCalledWith(
      'job-a',
      WorkloadState.Failed,
      WorkloadState.Recovering,
      expect.objectContaining({
        endReason: 'reclaimed',
        metadata: { reason: 'setup lost its VM more than 5 times' },
      }),
    );
    // Without --max-retries, the system's budgets bound it.
    const uncapped = persistence(0, true, 50);
    await expect(
      endAtMaxRetries(
        uncapped,
        { id: 'job-a', maxRetries: null },
        WorkloadState.Recovering,
      ),
    ).resolves.toBeNull();
  });

  it('reports a lost race as stale', async () => {
    const deps = persistence(1, true);
    deps.outcomes.publishTerminalOutcome.mockResolvedValue(false);
    await expect(
      endAtMaxRetries(
        deps,
        { id: 'job-a', maxRetries: 0 },
        WorkloadState.Recovering,
      ),
    ).resolves.toEqual({ disposition: 'stale' });
  });
});
