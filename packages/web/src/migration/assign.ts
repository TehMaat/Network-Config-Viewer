// The ports moved by hand in the conversion of a switch (#96), from its table, from the fronts
// and from the rack (#98).

import { portId, type PortChoice, type SwitchConversion, type SwitchPlan } from '@ncv/core';

/** The plan with the choice of a port changed; null gives it back to the proposal. */
export function withPort(
  ports: SwitchPlan['ports'],
  device: string,
  port: string,
  choice: PortChoice | null,
): SwitchPlan['ports'] {
  const own = { ...ports[device] };
  if (choice) own[port] = choice;
  else delete own[port];
  return { ...ports, [device]: own };
}

/** A port on another one of the new switch: what was there goes where this one was. */
export function assignPort(
  result: SwitchConversion,
  chosen: SwitchPlan['ports'],
  id: string,
  target: string,
): SwitchPlan['ports'] {
  const placeOf = (key: string) => {
    const c = result.choices[key];
    return c?.skip ? undefined : c?.port;
  };
  const port = result.ports.find((p) => portId(p.device, p.port) === id);
  if (!port || placeOf(id) === target) return chosen;
  let ports = withPort(chosen, port.device, port.port, { port: target });
  let free = placeOf(id);
  for (const p of result.ports) {
    const other = portId(p.device, p.port);
    if (other === id || placeOf(other) !== target) continue;
    ports = withPort(ports, p.device, p.port, free ? { port: free } : null);
    free = undefined;
  }
  return ports;
}

/** The lines of an interface in a configuration, as they are written. */
export function interfaceLines(config: string, name: string): string {
  const lines = config.split('\n');
  const from = lines.findIndex((l) => l.trim() === `interface ${name}`);
  if (from < 0) return '';
  const to = lines.findIndex((l, i) => i > from && !l.startsWith(' '));
  return lines.slice(from, to < 0 ? undefined : to).join('\n');
}
