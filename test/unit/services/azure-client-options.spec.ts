import { afterEach, describe, it, expect, vi } from 'vitest';
import { NetworkManagementClient } from '@azure/arm-network';
import {
  createPipelineRequest,
  createHttpHeaders,
  type PipelineRequest,
  type PipelineResponse,
  type SendRequest,
} from '@azure/core-rest-pipeline';
import {
  armClientOptions,
  armFastPollClientOptions,
} from '../../../src/api/services/azure-client-options';

function timeoutPolicyConfig() {
  const { additionalPolicies } = armClientOptions();
  if (!additionalPolicies || additionalPolicies.length !== 1) {
    throw new Error('expected exactly one additional policy');
  }
  return additionalPolicies[0];
}

function makeNext(): SendRequest {
  return vi.fn(
    async (request): Promise<PipelineResponse> => ({
      request,
      status: 200,
      headers: createHttpHeaders(),
    }),
  );
}

describe('armClientOptions', () => {
  it('registers the timeout policy per call', () => {
    const config = timeoutPolicyConfig();
    expect(config.position).toBe('perCall');
    expect(config.policy.name).toBe('anycloudArmRequestTimeout');
  });

  it('applies a timeout to requests that have none', async () => {
    const request = createPipelineRequest({ url: 'https://example.com' });
    expect(request.timeout).toBe(0);

    await timeoutPolicyConfig().policy.sendRequest(request, makeNext());

    expect(request.timeout).toBe(60_000);
  });

  it('preserves an explicit request timeout', async () => {
    const request = createPipelineRequest({
      url: 'https://example.com',
      timeout: 1234,
    });

    await timeoutPolicyConfig().policy.sendRequest(request, makeNext());

    expect(request.timeout).toBe(1234);
  });
});

describe('armFastPollClientOptions', () => {
  const vnet =
    '/subscriptions/s/resourceGroups/g/providers/Microsoft.Network/virtualNetworks/v';
  const operation = 'https://management.azure.com/operations/op-1';

  /**
   * A real Network client against ARM's answers to a VNet create: 201 and
   * then the operation's status, each asking for a poll in 10 s.
   */
  function createVNet(options: ReturnType<typeof armClientOptions>) {
    let polls = 0;
    const httpClient = {
      sendRequest: vi.fn(async (request: PipelineRequest) => {
        const json = (status: number, body: object, headers = {}) => ({
          request,
          status,
          headers: createHttpHeaders({
            'content-type': 'application/json',
            ...headers,
          }),
          bodyAsText: JSON.stringify(body),
        });
        if (request.method === 'PUT')
          return json(
            201,
            { id: vnet, properties: { provisioningState: 'Updating' } },
            { 'azure-asyncoperation': operation, 'retry-after': '10' },
          );
        if (request.url.startsWith(operation))
          return json(
            200,
            { status: ++polls < 3 ? 'InProgress' : 'Succeeded' },
            { 'retry-after': '10' },
          );
        return json(200, {
          id: vnet,
          properties: { provisioningState: 'Succeeded' },
        });
      }),
    };
    const client = new NetworkManagementClient(
      { getToken: async () => ({ token: 't', expiresOnTimestamp: 2e12 }) },
      's',
      { ...options, httpClient },
    );
    return client.virtualNetworks.beginCreateOrUpdateAndWait('g', 'v', {
      location: 'eastus2',
    });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls a long-running operation each second, not at ARM's Retry-After", async () => {
    vi.useFakeTimers();
    let done = false;
    const created = createVNet(armFastPollClientOptions(armClientOptions()));
    void created.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2_500);
    expect(done).toBe(true);
    await expect(created).resolves.toMatchObject({ id: vnet });
  });

  it("waits out ARM's Retry-After without it", async () => {
    vi.useFakeTimers();
    let done = false;
    const created = createVNet(armClientOptions());
    void created.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2_500);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(created).resolves.toMatchObject({ id: vnet });
  });

  it("keeps a throttled response's Retry-After for the retry policy", async () => {
    const { additionalPolicies } = armFastPollClientOptions({});
    const policy = additionalPolicies!.at(-1)!.policy;
    const request = createPipelineRequest({ url: 'https://example.com' });
    const response = await policy.sendRequest(request, async () => ({
      request,
      status: 429,
      headers: createHttpHeaders({ 'retry-after': '30' }),
    }));
    expect(response.headers.get('retry-after')).toBe('30');
  });
});
