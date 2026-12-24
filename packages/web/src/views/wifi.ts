// The words of the Wi-Fi of an Aruba Instant cluster (#85) and of a site of Aruba Central (#120), for
// the view and the Excel file.

import type { AccessPointLive, WifiSsid } from '@ncv/core';
import type { TFunction } from 'i18next';

/** The VLAN of the clients of an SSID, with the others they can get. */
export function ssidVlanText(s: WifiSsid, t: TFunction): string {
  const vlan = s.vlanId === undefined ? '' : String(s.vlanId);
  const others = s.otherVlans?.length
    ? t('wifi.otherVlans', { vlans: s.otherVlans.join(', ') })
    : '';
  return [vlan, others, s.inside ? t('wifi.inside') : ''].filter(Boolean).join(' · ');
}

/** What else an SSID has: hidden, with a captive portal. */
export function ssidOptions(s: WifiSsid, t: TFunction): string {
  return [
    s.hidden ? t('wifi.hidden') : '',
    s.captivePortal ? t('wifi.captivePortal', { kind: s.captivePortal }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Where the traffic of an SSID of Aruba Central goes (#120). */
export const ssidTraffic = (s: WifiSsid, t: TFunction): string =>
  s.localBridging ? t('wifi.bridging') : t('wifi.tunnelGateway');

/** The switch and the port an access point is on, as Aruba Central says (#120). */
export const apUplinkText = ({ uplink }: AccessPointLive): string =>
  [uplink?.device ?? uplink?.mac, uplink?.port].filter(Boolean).join(' ');

/** The state of an access point when "show aps" is loaded. */
export function apStatusText(ap: AccessPointLive, t: TFunction): string {
  if (!ap.live) return t('wifi.status.absent');
  return ap.live.leader ? t('wifi.status.leader') : t('wifi.status.up');
}
