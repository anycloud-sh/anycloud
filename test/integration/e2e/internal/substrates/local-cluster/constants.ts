export const clusterLocalClusterName = 'e2e-cluster-local';
export const clusterLocalClusterId = 'e2e-cluster-local-cluster';
/** The pinned K3s image of the management server. */
export const clusterLocalK3sImage =
  'mirror.gcr.io/rancher/k3s:v1.35.10-k3s1@sha256:8262ca99a558dca0c0437443421986480b2359f9118f2371359f88a41514522f';
export const clusterLocalDockerLabel = 'com.anycloud.e2e-cluster-local';

/** The K3s server container: the management node. */
export function localClusterServerContainer(runId: string): string {
  return `anycloud-cluster-${runId}`;
}
