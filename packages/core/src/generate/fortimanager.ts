// CLI scripts for FortiManager (#71), from the configuration written for the FortiGate.
// FortiManager runs a CLI script on the "Policy Package or ADOM Database" (objects, services,
// VIPs, IP pools, policies, central NAT) or on the "Device Database" (interfaces, zones, SD-WAN,
// routing, VPN, local-in): the same FortiOS commands, without the header of a backup.

/** The sections that go to the policy package and to the objects of the ADOM. */
const POLICY_PACKAGE = new Set([
  'firewall address',
  'firewall addrgrp',
  'firewall service custom',
  'firewall service group',
  'firewall vip',
  'firewall ippool',
  'firewall policy',
  'firewall central-snat-map',
]);

export interface FortimanagerScripts {
  /** To run on "Policy Package or ADOM Database". */
  policyPackage: string;
  /** To run on "Device Database". */
  deviceDatabase: string;
}

/** Splits a configuration written by writeFortios into the two scripts of FortiManager. */
export function fortimanagerScripts(config: string): FortimanagerScripts {
  const policy: string[] = [];
  const device: string[] = [];
  let into: string[] | null = null;
  for (const line of config.split('\n')) {
    if (line.startsWith('#') || line === '') continue;
    if (into === null) {
      const m = /^config (.+?)\s*$/.exec(line);
      if (!m) continue;
      into = POLICY_PACKAGE.has(m[1]!) ? policy : device;
    }
    into.push(line);
    if (line === 'end') into = null;
  }
  const text = (lines: string[]) => (lines.length ? `${lines.join('\n')}\n` : '');
  return { policyPackage: text(policy), deviceDatabase: text(device) };
}
