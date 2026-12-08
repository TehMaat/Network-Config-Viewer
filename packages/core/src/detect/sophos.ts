// Sophos Firewall (#54): the "Entities.xml" of the export of the configuration (Backup &
// firmware → Import export), on its own or in the API-<serial>.tar the export gives.

import type { Detection } from './types';
import { detected, findLine } from './util';

/** Entities that only an export of Sophos Firewall has. */
const SOPHOS_ENTITIES =
  /<(?:FirewallRule|FirewallRuleGroup|NATRule|IPHost|IPHostGroup|FQDNHost|ServiceGroup|Zone|AdminSettings|VPNIPSecConnection|VPNProfile|UnicastRoute|LocalServiceACL)[\s>]/;

/** The XML of the export: "<Configuration APIVersion=…>" with the entities of Sophos. */
export function detectSophos(lines: string[]): Detection | null {
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first < 0 || !/^\s*(?:\uFEFF)?</.test(lines[first]!)) return null;
  // Only the beginning: the export can be one line.
  const root = findLine(lines, /<Configuration\b[^>]*\bAPIVersion\s*=\s*["']([\d.]+)["']/, 0, 20);
  if (!root) return null;
  let head = '';
  for (let i = root.index; i < lines.length && head.length < 50000; i++)
    head += `${lines[i]!.slice(0, 50000)}\n`;
  if (!SOPHOS_ENTITIES.test(head)) return null;
  const result: Detection = {
    kind: detected('config', 'sophos.xml', root.index, lines),
    vendor: detected('sophos', 'sophos.xml', root.index, lines),
    os: detected('sfos', 'sophos.xml', root.index, lines),
    syntax: 'indent',
  };
  // APIVersion 2000.1 is SFOS 20.0, 1905.1 is 19.5: major and minor in the first four digits.
  const api = /^(\d{2})(\d)(\d)\.\d+$/.exec(root.match[1]!);
  if (api) {
    const minor = api[2] === '0' ? api[3]! : `${api[2]}${api[3]}`;
    result.version = detected(
      `${Number(api[1])}.${Number(minor)}`,
      'sophos.api-version',
      root.index,
      lines,
    );
  }
  const host = findLine(lines, /<HostName>\s*([^<\s][^<]*?)\s*<\/HostName>/);
  if (host) result.hostname = detected(host.match[1]!, 'sophos.hostname', host.index, lines);
  return result;
}
