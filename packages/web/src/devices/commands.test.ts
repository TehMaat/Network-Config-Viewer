// The commands typed on the devices are those the app knows how to read (#108).

import {
  CENTRAL_HOSTS,
  isApiKind,
  isTokenOnly,
  LIVE_KINDS,
  liveKindOf,
  MERAKI_HOSTS,
  OMADA_CLOUD_HOSTS,
  UNIFI_CLOUD_HOST,
} from '@ncv/core';
import { describe, expect, it } from 'vitest';
import { commandId } from '../../../core/src/show/commands';
import {
  DEVICE_KINDS,
  isApi,
  SSH_KINDS,
  commandsOf,
  recipeOf,
  tokenOnly,
} from '../../../server/src/live/commands';
import { FORTIGATE_CALLS } from '../../../server/src/live/fortinet';
import {
  CENTRAL_CLOUD,
  MERAKI_CLOUD,
  OMADA_CLOUD,
  UNIFI_CLOUD,
} from '../../../server/src/live/devices';

describe('the commands of the readings', () => {
  it('are for the same systems in the app and on the server', () => {
    expect([...DEVICE_KINDS].sort()).toEqual([...LIVE_KINDS].sort());
    expect(DEVICE_KINDS.filter(isApi)).toEqual(LIVE_KINDS.filter(isApiKind));
    expect(DEVICE_KINDS.filter(tokenOnly)).toEqual(LIVE_KINDS.filter(isTokenOnly));
    expect(UNIFI_CLOUD.host).toBe(UNIFI_CLOUD_HOST);
    expect(OMADA_CLOUD.hosts).toEqual(OMADA_CLOUD_HOSTS);
    expect(MERAKI_CLOUD.hosts).toEqual(MERAKI_HOSTS);
    expect(CENTRAL_CLOUD.hosts).toEqual(CENTRAL_HOSTS);
    expect(liveKindOf('aruba-central')).toBe('aruba-central');
    expect(liveKindOf('meraki')).toBe('meraki');
    expect(liveKindOf('meraki-switch')).toBeNull();
    expect(liveKindOf('omada')).toBe('omada-api');
    expect(liveKindOf('omada-switch')).toBeNull();
    expect(liveKindOf('unifi')).toBe('unifi-api');
    expect(liveKindOf('fortios')).toBe('fortios');
    expect(liveKindOf('sfos')).toBeNull();
  });
  it.each(SSH_KINDS)('are all understood: %s', (kind) => {
    for (const command of commandsOf(kind)) {
      if (command !== recipeOf(kind).config) expect(commandId(command), command).toBeTruthy();
    }
  });
  it('are all understood: the API of a FortiGate', () => {
    const { status, device, vdom } = FORTIGATE_CALLS;
    for (const path of [status, ...device, ...vdom]) {
      expect(commandId(`GET ${path}?vdom=OFFICE`), path).toBeTruthy();
    }
  });
});
