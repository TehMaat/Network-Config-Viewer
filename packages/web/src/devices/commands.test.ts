// The commands typed on the devices are those the app knows how to read (#108).

import { LIVE_KINDS, liveKindOf } from '@ncv/core';
import { describe, expect, it } from 'vitest';
import { commandId } from '../../../core/src/show/commands';
import { DEVICE_KINDS, SSH_KINDS, commandsOf, recipeOf } from '../../../server/src/live/commands';
import { FORTIGATE_CALLS } from '../../../server/src/live/fortinet';

describe('the commands of the readings', () => {
  it('are for the same systems in the app and on the server', () => {
    expect([...DEVICE_KINDS].sort()).toEqual([...LIVE_KINDS].sort());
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
