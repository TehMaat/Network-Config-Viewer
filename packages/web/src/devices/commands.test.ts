// The commands typed on the devices are those the app knows how to read (#108).

import { LIVE_KINDS, liveKindOf } from '@ncv/core';
import { describe, expect, it } from 'vitest';
import { commandId } from '../../../core/src/show/commands';
import { DEVICE_KINDS, commandsOf } from '../../../server/src/live/commands';

describe('the commands of the readings', () => {
  it('are for the same systems in the app and on the server', () => {
    expect([...DEVICE_KINDS].sort()).toEqual([...LIVE_KINDS].sort());
    expect(liveKindOf('fortios')).toBeNull();
  });
  it.each(DEVICE_KINDS)('are all understood: %s', (kind) => {
    for (const command of commandsOf(kind)) {
      if (command !== 'show running-config') expect(commandId(command), command).toBeTruthy();
    }
  });
});
