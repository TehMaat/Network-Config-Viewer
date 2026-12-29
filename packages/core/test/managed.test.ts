import { describe, expect, it } from 'vitest';
import {
  analyzeText,
  buildModel,
  correlate,
  formatVlanSet,
  hasMacTable,
  isStripe,
  managedSwitchModel,
  managedSwitchState,
  modelHints,
  portsWithoutMac,
  portVlanRole,
  readShowFile,
  splitLines,
  vlanGateways,
  vlanSetIds,
} from '../src';
import { layer2 } from '../src/convert-switch/layer2';
import { readSampleText, sampleClient, sampleModel } from './helpers';

// FortiSwitches and FortiAPs managed by a FortiGate (#15, part 4): read from the configuration
// of the FortiGate, with their state from its shows, and in the infrastructure of the client.
// The shows are synthetic: their formats are to be confirmed with real outputs.

const campus = sampleModel('fortigate/fgt-campus-200f-fortios-7.6.conf');
const shows = readShowFile(splitLines(readSampleText('show/fgt-campus_sessione.txt'))).state;

describe('managed FortiSwitches', () => {
  it('reads every switch with its ports, trunks and VLANs as numbers', () => {
    expect(
      campus.managedSwitches?.map((s) => `${s.serial} ${s.name} ${s.model} ${s.fortilink}`),
    ).toEqual([
      'S248EPTF20000001 FSW-CAMPUS-01 FortiSwitch 248E-POE fortilink',
      'S248EPTF20000002 FSW-CAMPUS-02 FortiSwitch 248E-POE fortilink',
    ]);
    const sw = campus.managedSwitches![0]!;
    expect(sw.ports).toHaveLength(55);
    // Native VLAN and tagged VLANs, from the names of the VLAN interfaces of the FortiGate.
    const port1 = sw.ports.find((p) => p.name === 'port1')!;
    expect(port1).toMatchObject({
      kind: 'physical',
      poe: { mode: 'auto' },
      position: { member: 1, slot: 0, port: 1, uplink: false },
      switchport: { mode: 'trunk', nativeVlan: 10 },
    });
    expect(vlanSetIds(port1.switchport!.allowed!)).toEqual([20]);
    // A port that allows only its native VLAN carries it alone, untagged: an access port.
    expect(sw.ports.find((p) => p.name === 'port5')?.switchport).toEqual({
      mode: 'access',
      accessVlan: 20,
      quarantine: 4093,
    });
    expect(sw.ports.find((p) => p.name === 'port52')).toMatchObject({
      shutdown: true,
      position: { uplink: true },
    });
    // The trunks: the inter-chassis link of the MCLAG pair, FortiLink, a trunk to the classrooms.
    expect(
      sw.ports.filter((p) => p.kind === 'lag').map((p) => `${p.name} ${p.trunkRole} ${p.members}`),
    ).toEqual([
      'ICL-CAMPUS icl port47,port48',
      'FL-FGT-CAMPUS fortilink port49',
      'TRUNK-AULE mclag port45',
    ]);
    expect(sw.ports.find((p) => p.name === 'port47')?.lag).toEqual({
      group: 'ICL-CAMPUS',
      mode: 'active',
    });
    expect(campus.features).toEqual(expect.arrayContaining(['fortiswitch', 'mclag', 'fortiap']));
  });

  it('reads the FortiAPs, their profile and the SSIDs', () => {
    expect(campus.wireless?.ssids).toMatchObject([
      {
        name: 'WIFI-CORP',
        ssid: 'ESEMPIO-CORP',
        security: 'wpa2-only-enterprise',
        radiusServer: 'RADIUS-NPS',
        vlanId: 70,
        localBridging: true,
      },
      { name: 'WIFI-GUEST', ssid: 'ESEMPIO-OSPITI', vlanId: 71, localBridging: true },
    ]);
    expect(campus.wireless?.profiles).toMatchObject([
      {
        name: 'FAP231F-CAMPUS',
        platform: '231F',
        radios: [
          { radio: 1, band: '802.11ax,n,g-only', ssids: ['WIFI-CORP', 'WIFI-GUEST'] },
          { radio: 2, band: '802.11ax-5G', ssids: ['WIFI-CORP', 'WIFI-GUEST'] },
          { radio: 3, mode: 'monitor', ssids: [] },
        ],
      },
    ]);
    expect(campus.wireless?.accessPoints.map((a) => `${a.name} ${a.model} ${a.profile}`)).toEqual(
      [1, 2, 3, 4].map((n) => `AP-CAMPUS-0${n} FortiAP 231F FAP231F-CAMPUS`),
    );
    // The passphrase is a secret: read on purpose, left out of the model.
    expect(JSON.stringify(campus.wireless)).not.toContain('passphrase');
  });

  it('reads the status of the switches and the MACs on their ports from the shows', () => {
    expect(shows.managedSwitches).toMatchObject([
      {
        serial: 'S248EPTF20000001',
        name: 'FSW-CAMPUS-01',
        version: 'v7.6.2 (1103)',
        status: 'up',
        statusText: 'Authorized/Up',
        address: '10.255.250.2',
      },
      { serial: 'S248EPTF20000002', status: 'up' },
    ]);
    expect(shows.switchMacs).toHaveLength(11);
    expect(shows.switchMacs[3]).toMatchObject({
      switch: 'S248EPTF20000001',
      mac: '00:00:5e:00:53:34',
      port: 'port12',
      vlan: 60,
      type: 'dynamic',
    });
  });

  it('makes every switch a device of its own, with the VLANs of its FortiGate', () => {
    const sw = campus.managedSwitches![1]!;
    const model = managedSwitchModel(campus, sw);
    expect(model).toMatchObject({
      vendor: 'fortinet',
      os: 'fortiswitchos',
      hostname: 'FSW-CAMPUS-02',
      model: 'FortiSwitch 248E-POE',
    });
    // The same VLANs, so the same colours, on every switch of the FortiGate.
    expect(model.vlans.map((v) => v.id)).toEqual([1, 10, 20, 60, 70, 71, 99, 4093]);
    expect(model.vlans).toEqual(managedSwitchModel(campus, campus.managedSwitches![0]!).vlans);
    const state = managedSwitchState(shows, sw)!;
    expect(state.macs.map((m) => `${m.port} ${m.vlan}`)).toEqual([
      'port1 10',
      'port10 20',
      'port12 60',
      'port24 60',
    ]);
    expect(state.serials).toEqual(['S248EPTF20000002']);
    // The table of the switches is the MAC table of the switch, not of the FortiGate: the
    // configured ports without a MAC are marked on the switch only.
    expect(hasMacTable(state)).toBe(true);
    expect(hasMacTable(shows)).toBe(false);
    expect(portsWithoutMac(model, state)).toContain('port2');
    expect(portsWithoutMac(model, state)).not.toContain('port1');
    expect(portsWithoutMac(campus, shows)).toEqual([]);
    expect(managedSwitchState(null, sw)).toBeNull();
  });
});

describe('a managed switch with a name of its own (FortiOS 7.4 and later, #137)', () => {
  const text = `#config-version=FGT60F-7.6.4-FW-build3596-250820:opmode=0:vdom=0:user=admin
config system global
    set hostname "FGT-A"
end
config system interface
    edit "fortilink"
        set vdom "root"
        set fortilink enable
        set type aggregate
    next
    edit "UFFICI"
        set vdom "root"
        set ip 198.51.100.1 255.255.255.0
        set dhcp-relay-service enable
        set dhcp-relay-ip "203.0.113.5" "203.0.113.6"
        set interface "fortilink"
        set vlanid 10
    next
    edit "VOCE"
        set vdom "root"
        set interface "fortilink"
        set vlanid 20
    next
end
config switch-controller lldp-profile
    edit "telefoni"
        set med-tlvs inventory-management network-policy
        config med-network-policy
            edit "voice"
                set status enable
                set vlan-intf "VOCE"
            next
        end
    next
end
config switch-controller security-policy 802-1X
    edit "accesso"
        set security-mode 802.1X-mac-based
        set user-group "RADIUS"
        set mac-auth-bypass enable
    next
    edit "stampanti"
        set security-mode 802.1X-mac-based
        set user-group "RADIUS"
        set mac-auth-bypass enable
        set auth-order mab
    next
end
config switch-controller managed-switch
    edit "SW-PIANO-1"
        set sn "S124FFTF00000001"
        set fsw-wan1-peer "fortilink"
        set fsw-wan1-admin enable
        config ports
            edit "port1"
                set vlan "UFFICI"
                set allowed-vlans "VOCE"
                set edge-port enable
                set stp-bpdu-guard enabled
                set lldp-profile "telefoni"
                set port-security-policy "accesso"
            next
            edit "port2"
                set vlan "UFFICI"
                set port-security-policy "stampanti"
                set lldp-status tx-only
            next
            edit "port3"
                set vlan "UFFICI"
                set speed 100full
                set learning-limit 2
                set sticky-mac enable
            next
            edit "port4"
                set discard-mode all-untagged
                set allowed-vlans "UFFICI" "VOCE"
            next
        end
        config static-mac
            edit 1
                set type sticky
                set vlan "UFFICI"
                set mac 00:00:5e:00:53:01
                set interface "port3"
            next
        end
    next
end
`;
  const model = buildModel(
    splitLines(text),
    analyzeText(text).tree,
    modelHints(analyzeText(text).detection),
  )!;
  const sw = model.managedSwitches![0]!;
  const port = (name: string) => sw.ports.find((p) => p.name === name)!;

  it('takes the model from the serial number, not from the name', () => {
    expect(sw).toMatchObject({ name: 'SW-PIANO-1', serial: 'S124FFTF00000001' });
    expect(sw.model).toContain('124F');
  });

  it('reads the voice VLAN, 802.1X, port security and the rest of a port', () => {
    expect(port('port1')).toMatchObject({
      stp: { portfast: true, bpduguard: true },
      switchport: { voiceVlan: 20 },
      dot1x: { mab: true },
    });
    expect(port('port2').discovery).toMatchObject({ lldpTransmit: true, lldpReceive: false });
    expect(port('port3')).toMatchObject({
      portSecurity: { maximum: 2, sticky: true, macs: [{ mac: '00:00:5e:00:53:01', vlan: 10 }] },
    });
    // Nothing without a tag goes in: no native VLAN.
    expect(port('port4').switchport).toMatchObject({ mode: 'trunk' });
    expect(port('port4').switchport?.nativeVlan).toBeUndefined();
  });

  it('reads the relay and the FortiLink interface', () => {
    const own = (name: string) => model.interfaces.find((i) => i.name === name)!;
    expect(own('UFFICI').helperAddresses).toEqual(['203.0.113.5', '203.0.113.6']);
    expect(own('fortilink').fortilink).toBe(true);
    expect(own('UFFICI').fortilink).toBeUndefined();
  });
});

describe('the quarantine VLAN on the ports of a managed switch (#143)', () => {
  const read = (ports: string, name = 'quarantine') => {
    const text = `#config-version=FGT60F-7.4.4-FW-build2662-240514:opmode=0:vdom=0:user=admin
config system global
    set hostname "FGT-TEST"
end
config system interface
    edit "UFFICI"
        set vdom "root"
        set interface "fortilink"
        set vlanid 10
    next
    edit "VOCE"
        set vdom "root"
        set interface "fortilink"
        set vlanid 20
    next
    edit "OSPITI"
        set vdom "root"
        set interface "fortilink"
        set vlanid 30
    next
    edit "${name}"
        set vdom "root"
        set interface "fortilink"
        set vlanid 4093
    next
end
config switch-controller managed-switch
    edit "S124FFTF00000001"
        config ports
            edit "port1"
${ports
  .split('\n')
  .map((line) => `                ${line}`)
  .join('\n')}
            next
        end
    next
end
`;
    const { tree, detection } = analyzeText(text);
    const model = buildModel(splitLines(text), tree, modelHints(detection))!;
    const sw = managedSwitchModel(model, model.managedSwitches![0]!);
    return { sw, port: sw.interfaces.find((i) => i.name === 'port1')! };
  };
  const quarantine = 'set allowed-vlans "quarantine"\nset untagged-vlans "quarantine"';

  it('leaves an access port an access port, and says the quarantine', () => {
    const { sw, port } = read(`set vlan "UFFICI"\n${quarantine}`);
    expect(port.switchport).toEqual({ mode: 'access', accessVlan: 10, quarantine: 4093 });
    expect(portVlanRole(port, 4093)).toBeNull();
    // The conversion does not carry it.
    expect(layer2(sw, port)).toMatchObject({ untagged: 10, others: [], tagged: { ranges: [] } });
  });

  it('knows the names it has with more FortiLink interfaces and in the older versions', () => {
    for (const name of ['quarantine.39', 'qtn.fortilink']) {
      const { port } = read(
        `set vlan "UFFICI"\n${quarantine.replaceAll('quarantine', name)}`,
        name,
      );
      expect(port.switchport, name).toEqual({ mode: 'access', accessVlan: 10, quarantine: 4093 });
    }
  });

  it('is not among the VLANs of a trunk, where the others stay', () => {
    const { port } = read(
      'set vlan "UFFICI"\nset allowed-vlans "quarantine" "VOCE"\nset untagged-vlans "quarantine"',
    );
    expect(port.switchport).toMatchObject({ mode: 'trunk', nativeVlan: 10, quarantine: 4093 });
    expect(formatVlanSet(port.switchport!.allowed!)).toBe('20');
    expect(port.switchport!.untagged).toBeUndefined();
  });

  it('is a VLAN like the others with a tag next to them, or when the port is in it', () => {
    const trunk = read('set vlan "UFFICI"\nset allowed-vlans "quarantine" "VOCE"').port.switchport!;
    expect(formatVlanSet(trunk.allowed!)).toBe('20,4093');
    expect(trunk.quarantine).toBeUndefined();
    expect(read(`set vlan "quarantine"\n${quarantine}`).port.switchport).toEqual({
      mode: 'access',
      accessVlan: 4093,
    });
  });

  it('reads the other VLANs that leave without a tag', () => {
    const { port } = read(
      'set vlan "UFFICI"\nset allowed-vlans "VOCE" "OSPITI" "quarantine"\nset untagged-vlans "OSPITI" "quarantine"',
    );
    expect(formatVlanSet(port.switchport!.allowed!)).toBe('20');
    expect(formatVlanSet(port.switchport!.untagged!)).toBe('30');
    expect([10, 20, 30].map((v) => portVlanRole(port, v))).toEqual([
      'untagged',
      'tagged',
      'untagged',
    ]);
    // Every VLAN besides the native one has a stripe on the panel.
    expect([10, 20, 30, 4093].filter((v) => isStripe(port, v))).toEqual([20, 30]);
  });
});

describe('managed devices in the infrastructure', () => {
  const infra = correlate(sampleClient());

  it('puts the switches in the site of their FortiGate, linked through FortiLink', () => {
    const switches = infra.devices.filter((d) => d.managedBy && d.vendor === 'fortinet');
    expect(
      switches.map((d) => `${d.hostname} ${d.type} ${d.site} ${d.managedBy} ${d.serial}`),
    ).toEqual([
      'FSW-CAMPUS-01 switch campus fgt-campus S248EPTF20000001',
      'FSW-CAMPUS-02 switch campus fgt-campus S248EPTF20000002',
    ]);
    // The configuration of a managed switch is the one of its FortiGate.
    expect(switches[0]!.file).toBe(infra.devices.find((d) => d.key === 'fgt-campus')!.file);
    expect(infra.links.filter((l) => l.kind === 'fortilink')).toMatchObject([
      { verified: true, state: { b: { status: 'up', text: 'Authorized/Up' } } },
      { verified: true },
    ]);
  });

  it('follows a VLAN of a managed switch up to its FortiGate', () => {
    const models = new Map(sampleClient().map((i) => [i.hostname.toLowerCase(), i.model]));
    const modelOf = (key: string) =>
      models.get(key) ??
      (key.startsWith('fsw-')
        ? managedSwitchModel(
            models.get('fgt-campus')!,
            models.get('fgt-campus')!.managedSwitches!.find((s) => s.name.toLowerCase() === key)!,
          )
        : null);
    expect(vlanGateways(infra, modelOf, 'fsw-campus-01', 10)).toMatchObject([
      {
        hostname: 'FGT-CAMPUS',
        interface: 'VL10-DATA',
        ip: '10.30.10.1',
        path: ['fsw-campus-01', 'fgt-campus'],
      },
    ]);
  });
});
