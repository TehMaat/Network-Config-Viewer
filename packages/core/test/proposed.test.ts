import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  convertToFortigate,
  correlate,
  emptyPlan,
  hostKey,
  lookupPath,
  modelHints,
  splitLines,
  type CorrelationInput,
  type Flow,
} from '../src';
import { sampleClient } from './helpers';

// A proposed version in the lookup across the sites (#72): the FortiGate converted from the ASA
// of branch 4 in its place, with the rest of the client as it is.

const flow = (source: string, destination: string, port: number): Flow => ({
  source,
  destination,
  protocol: 6,
  port,
});

function withProposal() {
  const client = sampleClient();
  const asa = client.find((c) => c.hostname === 'FW-BR4')!;
  const r = convertToFortigate(asa.model, {
    ...emptyPlan(),
    target: { model: 'FG-100F', version: '7.4' },
  });
  const analysis = analyzeText(r.config);
  const model = buildModel(splitLines(r.config), analysis.tree, modelHints(analysis.detection))!;
  // The proposal goes with its device: the hostname of the ASA.
  const proposal: CorrelationInput = { hostname: 'FW-BR4', file: 'FGT-BR4.conf', model };
  const inputs = client.map((c) => (c === asa ? proposal : c));
  const infra = correlate(inputs);
  const deviceOf = (key: string) => {
    const d = inputs.find((x) => hostKey(x.hostname) === key);
    return d ? { model: d.model, state: d.state ?? null } : null;
  };
  return { infra, deviceOf, model };
}

describe('a proposed version in the lookup across the sites (#72)', () => {
  it('reads the placeholder of the key of a converted tunnel, never a real key', () => {
    const { model } = withProposal();
    const tunnels = model.contexts[0]!.ipsec;
    expect(tunnels).toHaveLength(1);
    expect(tunnels[0]!.pskPlaceholder).toBe(true);
  });

  it('follows a flow from the branch to the head office through the converted FortiGate', () => {
    const { infra, deviceOf } = withProposal();
    const device = infra.devices.find((d) => d.key === hostKey('FW-BR4'))!;
    expect(device.file).toBe('FGT-BR4.conf');
    const r = lookupPath(infra, deviceOf, flow('10.24.10.20', '10.10.10.5', 445));
    const route = r.routes[0]!;
    const hosts = route.forward.hops.map((h) => h.hostname);
    expect(hosts[0]).toBe('FW-BR4');
    expect(route.forward.hops[0]!.file).toBe('FGT-BR4.conf');
    expect(hosts).toContain('FGT-HQ');
    // The tunnel cannot come up with the placeholder: the lookup says so, and is not sure.
    const through = route.forward.hops.find((h) => h.link?.kind === 'ipsec')!;
    expect(through.notes).toContainEqual({ code: 'psk-placeholder', names: ['FW-BR4'] });
    expect(route.certain).toBe(false);
  });
});
