// The devices read over SSH (#108): the address proposed from a configuration, and two people
// who change the same list.

import { describe, expect, it } from 'vitest';
import { analyzeText, buildModel, modelHints, splitLines } from '../src';
import { deviceFile, EMPTY_DEVICES, managementAddress, type LiveDevice } from '../src/live';
import { mergeDeviceFiles } from '../src/merge';
import { readSampleText } from './helpers';

const d = (id: string, more: Partial<LiveDevice> = {}): LiveDevice => ({
  id,
  name: id.toUpperCase(),
  host: `192.0.2.${id.length}`,
  port: 22,
  kind: 'cisco-ios',
  ...more,
});

describe('the address of a device', () => {
  it.each([
    ['cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt', '10.21.99.2'],
    ['cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt', '10.10.255.2'],
    ['cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt', '10.40.99.11'],
    ['cisco-sb/sw-br3-acc-cbs350-48p-3.4-stack.txt', '10.23.99.2'],
  ])('is the one it is managed at: %s', (sample, address) => {
    const text = readSampleText(sample);
    const { tree, detection } = analyzeText(text);
    expect(managementAddress(buildModel(splitLines(text), tree, modelHints(detection))!)).toBe(
      address,
    );
  });
});

describe('the list of the devices', () => {
  it('puts together what two people changed', () => {
    const base = deviceFile([d('a'), d('bb')]);
    const mine = deviceFile([d('a', { name: 'Core' }), d('bb'), d('ccc')]);
    const theirs = deviceFile([d('a', { oldAlgorithms: true })]);
    const { doc, conflicts } = mergeDeviceFiles(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.devices).toEqual([d('a', { name: 'Core', oldAlgorithms: true }), d('ccc')]);
    const both = mergeDeviceFiles(
      base,
      deviceFile([d('a', { host: '192.0.2.7' }), d('bb')]),
      deviceFile([d('a', { host: '192.0.2.8' }), d('bb')]),
      'mine',
    );
    expect(both.conflicts).toEqual([{ section: 'devices', name: 'A' }]);
    expect(both.doc.devices![0]!.host).toBe('192.0.2.7');
    expect(deviceFile([])).toBe(EMPTY_DEVICES);
  });
});
