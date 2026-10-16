/**
 * TASK-108z · PDD §16 · CoreDNS one per node, kube-dns PreferSameNode, and the
 * Redis pods' resolver option (prod operator ruling 3 step 4 on #65).
 *
 * The change is gapless only because the pod template stays exactly what k3s
 * renders: k3s's coredns.yaml already spreads by hostname, so raising replicas
 * adds pods and replaces none. That is what the first block holds. It was
 * proved on k3s v1.36.4 (1 server + 2 agents in Docker): the running pod kept
 * its name, kube-proxy on each agent DNATed kube-dns to that node's CoreDNS
 * only, and lookups failed 0 times through the apply, a k3s restart, a changed
 * coredns.yaml, and a CoreDNS pod deleted under load.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';

const repo = resolve(import.meta.dirname, '../../../..');
const read = (path: string): string =>
  readFileSync(resolve(repo, path), 'utf8').replaceAll('\r\n', '\n');

interface Doc {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec: Record<string, unknown>;
}
const docs = parseAllDocuments(read('infra/k8s/bootstrap/manifests/25-coredns.yaml')).map(
  (doc) => doc.toJS() as Doc,
);
const byKind = (kind: string): Doc => {
  const found = docs.filter((doc) => doc.kind === kind);
  expect(found, kind).toHaveLength(1);
  return found[0] as Doc;
};

describe('manifests/25-coredns.yaml', () => {
  it('names only the three objects it changes, all in kube-system', () => {
    expect(docs.map((doc) => `${doc.kind}/${doc.metadata.name}`)).toEqual([
      'Deployment/coredns',
      'PodDisruptionBudget/coredns',
      'Service/kube-dns',
    ]);
    for (const doc of docs) expect(doc.metadata.namespace).toBe('kube-system');
  });

  it('runs one CoreDNS per node with the spread k3s already renders, and no other template field', () => {
    const deployment = byKind('Deployment');
    expect(deployment.spec['replicas']).toBe(3);
    const template = deployment.spec['template'] as {
      metadata: { labels: Record<string, string> };
      spec: Record<string, unknown>;
    };
    expect(template.metadata.labels).toEqual({ 'k8s-app': 'kube-dns' });
    // Any other field here would change the pod-template hash and roll the
    // running CoreDNS: the cutover would no longer be gapless.
    expect(Object.keys(template.spec)).toEqual(['topologySpreadConstraints']);
    expect(template.spec['topologySpreadConstraints']).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'kubernetes.io/hostname',
        whenUnsatisfiable: 'DoNotSchedule',
        labelSelector: { matchLabels: { 'k8s-app': 'kube-dns' } },
      },
    ]);
  });

  it('keeps two CoreDNS through any drain', () => {
    const budget = byKind('PodDisruptionBudget');
    expect(budget.spec).toEqual({
      minAvailable: 2,
      selector: { matchLabels: { 'k8s-app': 'kube-dns' } },
    });
  });

  it('prefers the same node, and keeps the cluster-wide fallback (no internalTrafficPolicy Local)', () => {
    const service = byKind('Service');
    expect(service.spec).toEqual({ trafficDistribution: 'PreferSameNode' });
  });
});

describe('the bootstrap applies it and checks it stays applied', () => {
  it('03-apply-cluster-config.sh applies it after the NetworkPolicies and waits for the rollout', () => {
    const script = read('infra/k8s/bootstrap/03-apply-cluster-config.sh');
    const policies = script.indexOf('manifests/20-network-policies.yaml');
    const coredns = script.indexOf('apply_manifest "${BOOTSTRAP_DIR}/manifests/25-coredns.yaml"');
    expect(policies).toBeGreaterThan(0);
    expect(coredns).toBeGreaterThan(policies);
    expect(script.indexOf('wait_rollout kube-system deployment/coredns')).toBeGreaterThan(coredns);
  });

  it('06-verify.sh fails when a k3s upgrade sets any of the three back', () => {
    const verify = read('infra/k8s/bootstrap/06-verify.sh');
    expect(verify).toContain('CoreDNS runs on all ${nodes} Ready nodes');
    expect(verify).toContain("-o 'jsonpath={.spec.trafficDistribution}'");
    expect(verify).toContain("-o 'jsonpath={.spec.minAvailable}'");
  });

  it('never disables or skips the packaged CoreDNS (that would freeze or uninstall it)', () => {
    for (const file of ['02-install-k3s.sh', '03-apply-cluster-config.sh', '06-verify.sh']) {
      const text = read(`infra/k8s/bootstrap/${file}`);
      expect(text, file).not.toMatch(/disable[= ]+coredns|coredns\.yaml\.skip/u);
    }
  });
});

describe('the Redis pods resolve A and AAAA one after the other', () => {
  const redis = parseAllDocuments(read('infra/k8s/data/base/redis/statefulset.yaml'))
    .map((doc) => doc.toJS() as Doc)
    .find((doc) => doc.kind === 'StatefulSet');
  const pod = (redis?.spec['template'] as { spec: Record<string, unknown> } | undefined)?.spec;

  it('sets single-request: no parallel pair, so no DNAT conntrack insert race', () => {
    expect(pod?.['dnsConfig']).toEqual({ options: [{ name: 'single-request' }] });
    // Cluster DNS stays the resolver; only the option is added.
    expect(pod?.['dnsPolicy']).toBeUndefined();
  });
});
