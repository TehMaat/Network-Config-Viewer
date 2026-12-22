// An IPsec tunnel of the source as a tunnel on an interface of the FortiGate (#71): phase 1 and
// phase 2, with the proposals FortiOS knows. Weak algorithms become the nearest strong ones, and
// the key is never copied: a placeholder stands for it.

import type { FgtPhase2, FgtTunnel } from '../generate/fortios';
import { parsePrefix } from '../model/ip';
import type { IpsecTunnel } from '../model/types';
import { unique } from './interfaces';
import type { ItemReason } from './types';

const CIPHERS = new Set([
  'des',
  '3des',
  'aes128',
  'aes192',
  'aes256',
  'aes128gcm',
  'aes256gcm',
  'chacha20poly1305',
  'aria128',
  'aria192',
  'aria256',
  'seed',
  'null',
]);
const AEAD = new Set(['aes128gcm', 'aes256gcm', 'chacha20poly1305']);
const HASHES = new Set(['md5', 'sha1', 'sha256', 'sha384', 'sha512']);
/** What replaces a weak algorithm: the nearest strong one. */
const STRONG: Record<string, string> = {
  des: 'aes128',
  '3des': 'aes128',
  null: 'aes128',
  md5: 'sha256',
};
const WEAK_DH = new Set([1, 2, 5]);
const DH = new Set([1, 2, 5, 14, 15, 16, 17, 18, 19, 20, 21, 27, 28, 29, 30, 31, 32]);

/** The proposals as FortiOS writes them, with what was changed and what was not understood. */
function proposals(
  list: readonly string[],
  phase: 1 | 2,
): { out: string[]; weak: string[]; unknown: string[] } {
  const out: string[] = [];
  const weak: string[] = [];
  const unknown: string[] = [];
  for (const raw of list) {
    const text = raw.toLowerCase().trim();
    const [cipher, hash] = text.split('-', 2) as [string, string | undefined];
    if (!CIPHERS.has(cipher)) {
      unknown.push(raw);
      continue;
    }
    const c = STRONG[cipher] ?? cipher;
    let h = hash;
    if (AEAD.has(c)) {
      // Phase 1 needs the PRF; phase 2 is the cipher alone.
      if (phase === 1) h = h && /^prfsha(1|256|384|512)$/.test(h) ? h : 'prfsha256';
      else h = undefined;
    } else {
      if (h && h.startsWith('prf')) h = h.slice(3);
      if (!h || !HASHES.has(h)) {
        if (h) {
          unknown.push(raw);
          continue;
        }
        h = 'sha256';
      }
      h = STRONG[h] ?? h;
    }
    if (STRONG[cipher] || (hash && STRONG[hash.replace(/^prf/, '')])) weak.push(raw);
    const p = h ? `${c}-${h}` : c;
    if (!out.includes(p)) out.push(p);
  }
  return { out, weak, unknown };
}

function groups(list: readonly number[]): { out: number[]; weak: number[] } {
  const weak = list.filter((g) => WEAK_DH.has(g) || !DH.has(g));
  const strong = list.filter((g) => DH.has(g) && !WEAK_DH.has(g));
  return { out: strong.length ? [...new Set(strong)] : [14], weak };
}

const prefixOf = (text: string | undefined) => {
  const p = text ? parsePrefix(text) : null;
  return p && p.prefix > 0 ? p : undefined;
};

/** Phase 1 and phase 2 of a tunnel, with the reasons to review it. */
export function tunnelOf(
  t: IpsecTunnel,
  name: string,
  local: string,
  phase2Names: Set<string>,
  fortios = false,
): { tunnel: FgtTunnel; reasons: ItemReason[] } {
  const reasons: ItemReason[] = [];
  const weak: string[] = [];
  const unknown: string[] = [];
  const p1 = proposals(t.proposals, 1);
  weak.push(...p1.weak);
  unknown.push(...p1.unknown);
  const g1 = groups(t.dhgrp);
  weak.push(...g1.weak.map((g) => `DH ${g}`));
  const type: FgtTunnel['type'] =
    t.type === 'dynamic'
      ? 'dynamic'
      : t.type === 'ddns' || (!t.remoteGw && t.remoteGwDdns)
        ? 'ddns'
        : 'static';
  const tunnel: FgtTunnel = {
    name,
    interface: local,
    type,
    ikeVersion: t.ikeVersion === 1 ? 1 : 2,
    proposals: p1.out.length ? p1.out : ['aes256-sha256'],
    dhgrp: g1.out,
    authmethod: t.authMethod === 'signature' ? 'signature' : 'psk',
    phase2: [],
  };
  if (t.ikeVersion === 1) tunnel.mode = t.mode === 'aggressive' ? 'aggressive' : 'main';
  if (type === 'static' && t.remoteGw) tunnel.remoteGw = t.remoteGw;
  if (type === 'ddns' && t.remoteGwDdns) tunnel.remoteGwDdns = t.remoteGwDdns;
  if (t.dpd === 'disable' || t.dpd === 'on-idle' || t.dpd === 'on-demand') tunnel.dpd = t.dpd;
  if (t.natTraversal === 'enable' || t.natTraversal === 'disable' || t.natTraversal === 'forced')
    tunnel.natTraversal = t.natTraversal;
  if (t.keylife !== undefined) tunnel.keylife = Math.min(Math.max(t.keylife, 120), 172800);
  if (t.localId) tunnel.localId = t.localId;
  if (t.peerId) tunnel.peerId = t.peerId;
  const phases =
    t.phase2.length > 0
      ? t.phase2
      : [
          {
            name: t.name,
            proposals: t.proposals,
            dhgrp: t.dhgrp,
            pfs: true,
            autoNegotiate: true,
            src: t.src,
          },
        ];
  for (const p of phases) {
    const p2 = proposals(p.proposals.length ? p.proposals : t.proposals, 2);
    weak.push(...p2.weak);
    unknown.push(...p2.unknown);
    const g2 = groups(p.dhgrp.length ? p.dhgrp : t.dhgrp);
    if (p.pfs) weak.push(...g2.weak.map((g) => `DH ${g}`));
    const phase2: FgtPhase2 = {
      name: unique(
        (p.name || t.name).replace(/["\\]/g, '').trim().slice(0, 35) || name,
        phase2Names,
        35,
      ),
      phase1: name,
      proposals: p2.out.length ? p2.out : ['aes256-sha256'],
      dhgrp: g2.out,
      pfs: p.pfs,
      autoNegotiate: p.autoNegotiate,
    };
    if (p.keylifeSeconds !== undefined)
      phase2.keylifeSeconds = Math.min(Math.max(p.keylifeSeconds, 120), 172800);
    const src = prefixOf(p.srcSubnet);
    const dst = prefixOf(p.dstSubnet);
    if (src) phase2.srcSubnet = src;
    if (dst) phase2.dstSubnet = dst;
    tunnel.phase2.push(phase2);
  }
  // What a FortiGate as the source has and the tunnel does not carry.
  const extra = [
    t.advpn ? `auto-discovery-${t.advpn}` : '',
    t.networkId !== undefined ? 'network-id' : '',
    t.netDevice && fortios ? 'net-device' : '',
  ].filter((x) => x);
  if (extra.length) reasons.push({ code: 'not-carried', names: extra });
  if (t.phase2.length > 1)
    reasons.push({ code: 'vpn-selectors', names: [String(t.phase2.length)] });
  if (type === 'dynamic') reasons.push({ code: 'vpn-dialup' });
  if (weak.length) reasons.push({ code: 'vpn-weak', names: [...new Set(weak)] });
  if (unknown.length) reasons.push({ code: 'vpn-proposal', names: [...new Set(unknown)] });
  reasons.push({ code: tunnel.authmethod === 'signature' ? 'vpn-certificate' : 'vpn-psk' });
  return { tunnel, reasons };
}
