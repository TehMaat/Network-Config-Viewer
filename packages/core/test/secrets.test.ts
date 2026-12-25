import { describe, expect, it } from 'vitest';
import { findSecrets, splitLines } from '../src';
import { readSampleText, sampleFiles } from './helpers';

/** What is covered in each line, one after the other. */
const covered = (text: string) => {
  const lines = splitLines(text);
  return findSecrets(lines).map((s) => lines[s.line - 1]!.slice(s.from, s.to));
};

describe('the secrets of a configuration', () => {
  it.each([
    // Cisco IOS, NX-OS, ASA and those that look like them
    ['enable password level 15 encrypted 5357', ['5357']],
    ['username rossi password Segreta1', ['Segreta1']],
    ['username rossi privilege 15 secret 9 $9$abc$def/ghi', ['$9$abc$def/ghi']],
    ['enable password Segreta1 encrypted', ['Segreta1']],
    ['crypto isakmp key 6 Segreta1 address 192.0.2.1', ['Segreta1']],
    ['radius-server host 192.0.2.1 auth-port 1812 key 7 0822', ['0822']],
    ['tacacs-server key Segreta1', ['Segreta1']],
    [' key 7 0822455D', ['0822455D']],
    ['  key-string 7 0822', ['0822']],
    [' ip ospf message-digest-key 1 md5 7 0822', ['0822']],
    [' ip ospf authentication-key 7 0822', ['0822']],
    [' neighbor 192.0.2.1 password 7 0822', ['0822']],
    ['ntp authentication-key 1 md5 0822 7', ['0822']],
    [' ppp chap password 0 Segreta1', ['Segreta1']],
    [' standby 1 authentication md5 key-string 7 0822', ['0822']],
    ['snmp-server community "due parole" RO 10', ['due parole']],
    ['snmp-server host 192.0.2.1 traps version 2c Comunita udp-port 162', ['Comunita']],
    ['snmp-server host inside 192.0.2.1 community Comunita version 2c', ['Comunita']],
    ['snmp-server user u g v3 auth sha Segreta1 priv aes 128 Segreta2', ['Segreta1', 'Segreta2']],
    ['snmp-server user u g auth md5 0xAB priv 0xCD localizedkey', ['0xAB', '0xCD']],
    [' ikev1 pre-shared-key Segreta1', ['Segreta1']],
    [' security wpa psk set-key ascii 0 Segreta1', ['Segreta1']],
    // Aruba and HPE
    ['password manager user-name "admin" sha1 "0a1b2c"', ['0a1b2c']],
    ['radius-server host 192.0.2.1 encrypted-key "abc="', ['abc=']],
    ['super password level 3 cipher $c$3$abcdefgh', ['$c$3$abcdefgh']],
    ['snmp-agent community write simple Comunita', ['Comunita']],
    [' key authentication cipher $c$3$abcdefgh', ['$c$3$abcdefgh']],
    // Fortinet
    ['        set password ENC AbC=', ['AbC=']],
    ['        set psksecret Segreta1', ['Segreta1']],
    ['        set passphrase "due parole"', ['due parole']],
    ['config system snmp community\n    edit 1\n        set name "public"\nend', ['public']],
    // Juniper, EdgeRouter
    ['set security ike policy P pre-shared-key ascii-text "$9$abcdefg"', ['$9$abcdefg']],
    ['set system radius-server 192.0.2.1 secret "$9$abcdefg"', ['$9$abcdefg']],
    ["set interfaces ethernet eth0 pppoe 0 password 'Segreta1'", ['Segreta1']],
    // JSON and XML
    [
      '{"psk":"Segreta \\"1\\"","name":"Ospiti","x_authkey":"Segreta2"}',
      ['Segreta \\"1\\"', 'Segreta2'],
    ],
    ['  "communityString": "Comunita",', ['Comunita']],
    ['<SharedSecret>Segreta1</SharedSecret>', ['Segreta1']],
    ['<Password hashform="mode1">$sfos$7$0$abc</Password>', ['$sfos$7$0$abc']],
  ])('are found in %j', (text, secrets) => {
    expect(covered(text)).toEqual(secrets);
  });

  it.each([
    'service password-encryption',
    'no password strength-check',
    'ip ssh password-auth',
    'username admin password ***** pbkdf2',
    'key chain ROUTING',
    ' key 1',
    'ssh key-exchange group dh-group14-sha256',
    ' description password del wifi in cassaforte',
    'SW1#show running-config | include password',
    'ip community-list standard CLIENTI permit 65000:100',
    ' set community 65000:100',
    'snmp-server host 192.0.2.1 version 3 auth rossi',
    '        set password-policy enable',
    '        set psksecret CHANGE-ME',
    ' set name "Password"',
    '"wpa_mode": "wpapsk", "keyType": "PSK", "key": "ntp", "psk": ""',
    '<passwordauth>1</passwordauth><auth>psk</auth><key>ntp</key>',
    'Port    Status    Key     Key',
  ])('are not in %j', (text) => {
    expect(covered(text)).toEqual([]);
  });

  it('are the lines of a private key, and not those of a certificate', () => {
    const block = (what: string) =>
      `set x "-----BEGIN ${what}-----\nQUJD\nREVG\n-----END ${what}-----"\nset y 1`;
    expect(covered(block('ENCRYPTED PRIVATE KEY'))).toEqual(['QUJD', 'REVG']);
    expect(covered(block('CERTIFICATE'))).toEqual([]);
  });

  it('are all found in the samples', () => {
    let found = 0;
    for (const path of sampleFiles()) {
      // A certificate is public.
      const text = readSampleText(path).replace(/-BEGIN CERT.*?-END CERT|<crt>.*?<\/crt>/gs, '');
      const secrets = covered(text);
      found += secrets.length;
      const rest = findSecrets(splitLines(text)).reduceRight((lines, s) => {
        const l = lines[s.line - 1]!;
        lines[s.line - 1] = l.slice(0, s.from) + l.slice(s.to);
        return lines;
      }, splitLines(text));
      // Every secret of the samples says that it is not a real one.
      expect(
        rest.filter((l) => /REALE|SOLO-DATI|EXAMPLE-?ONLY|ESEMPIO-RO|RVNFTVBJ/.test(l)),
        path,
      ).toEqual([]);
    }
    expect(found).toBeGreaterThan(100);
  });
});
