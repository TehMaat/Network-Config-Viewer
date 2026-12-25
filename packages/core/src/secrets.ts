// Where the secrets of a configuration are (#134): passwords, keys and SNMP communities, also when
// they are encrypted, because many of them can be read back. The app covers them on the screen; the
// text is never changed.
//
// What a line is says itself: a JSON or XML field with the name of a secret, or a command with one of
// the words that come before it. A format nobody thought of can leave one in sight.

import { PSK_PLACEHOLDER } from './generate/fortios';

/** Characters of a line, as columns from 0. */
export interface SecretRange {
  line: number;
  from: number;
  to: number;
}

/** Without one of these a line has no secrets: most lines stop here. */
const HINT =
  /pass|pwd|secret|psk|key|community|cipher|auth|priv|token|shadow|bindpw|<prv>|hash|securityname|version|\$\w{1,8}\$| ENC /i;

/** The fields of the APIs and of the backups. */
const FIELD =
  /(?:pass(?:word|wd|phrase|code)?|pwd|secret|psk|shadow|token|bindpw|community(?:_?string)?|(?:private|shared|preshared|pre_shared|pre-shared|security|wep|radius|auth|api|iapp|host|encryption)[_-]?key|^prv|(?:password|bcrypt|sha512|secret)[_-]?hash|^tls)$/i;
const JSON_FIELD = /"([\w.-]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
const XML_FIELD = /<([\w.-]+)(?:\s[^<>]*)?>([^<>]+)<\/\1>/g;
/** "key" is also the name of a setting: a key is longer. */
const KEY_LENGTH = 8;

/** A word of a command, or a text in quotes. */
const WORD = String.raw`(?:"(?:[^"\\]|\\.)*"?|'[^']*'?|[^\s"']+)`;
/** What can be between the name and the secret: how it is written, whose it is. */
const BETWEEN = String.raw`(?:\s+(?:level\s+\d+|\d{1,3}|ENC|encrypted|cipher(?:text)?|plain(?:text)?|simple|hash(?:ed)?|clear(?:-text)?|ascii(?:-text)?|hexadecimal|hex|local|remote|manager|operator|user-name\s+${WORD}|read(?:-only|-write)?|write|authentication|accounting|authorization|auth|acct|md5|sha\d*(?:-\d+)?|hmac-\S+|"?\d+(?:\.\d+){3}"?)(?=\s))*`;
const NAME = String.raw`(?:[\w-]*(?:password(?:-l?\d)?|passwd\d?|passphrase|pwd|psksecret(?:-remote)?|secret|secret-key|pre-shared-key|shared-key|private-key|preshared-key|key-string|authentication-key|encrypted-key|set-key|password-hash|passphrase-hashed|passcode|virtual-controller-key)|(?:message-digest-key\s+\d+\s+md5)|auth-token|securityname)`;
const after = (names: string) => new RegExp(`(?:^|[\\s"])(?:${names})${BETWEEN}\\s+(${WORD})`, 'g');
const NAMED = after(NAME);
/**
 * Only with a server, a peer or a protocol: " key 7 0822…" under a server, "crypto isakmp key …".
 * " key 1" is a number of a key chain.
 */
const KEY = after('key');
const KEY_LINE =
  /^\s*key\s+(?!chain\b|\d+\s*$)|\b(?:radius|tacacs|hwtacacs|isakmp|ldap|ntp|primary|secondary|auth-server)\b/;
const COMMUNITY = after('community');
const COMMUNITY_LINE = /\bsnmp|^\s*community\s+\S+\s*\{/;
/** "snmp-server host 192.0.2.1 version 2c public". */
const TRAPS = new RegExp(`\\bsnmp-server\\s+host\\s.*\\bversion\\s+(?:1|2c)\\s+(${WORD})`, 'g');
/** The keys of an SNMPv3 user: "auth md5 … priv aes 128 …". */
const SNMP_USER = new RegExp(
  `\\s(?:auth|priv|authentication-mode|privacy-mode)\\s+(?:(?:md5|sha|aes|des|3des)[\\w-]*\\s+|(?=0x))(?:\\d{3}\\s+)?(?:cipher(?:text)?\\s+|plaintext\\s+|simple\\s+|encrypted\\s+)?(${WORD})`,
  'g',
);
/** What is always one, wherever it is. */
const ALWAYS = [
  new RegExp(`\\sENC\\s+(${WORD})`, 'g'),
  new RegExp(`\\bciphertext\\s+(${WORD})`, 'g'),
  /(\$[\w.-]{1,8}\$[^\s"']{6,})/g,
];
const TEXT = /^\s*(?:!|(?:set\s+)?(?:description|remark|comments?|alias|banner|name)\b)/;
/** A command typed in a session: "SW# show running-config | include key". */
const PROMPT = /^\S*[#>$%]\s*(?:show|display|get|diagnose|terminal|exit)\b/;
/** A word of the syntax, a secret that is already covered, or the place for one. */
const NOT_ONE =
  /^(?:enable|disable|on|off|true|false|yes|no|none|optional|required|permit|deny|default|null|psk|version|group|address|read-only|read-write|authorization|control|unrestricted|\{|\[|\*+|x{3,}|-+BEGIN.*)$/i;

const isOne = (value: string): boolean =>
  value.trim() !== '' && !NOT_ONE.test(value) && value !== PSK_PLACEHOLDER;

/** The secrets of a text, in order, without overlaps. */
export function findSecrets(lines: readonly string[]): SecretRange[] {
  const out: SecretRange[] = [];
  let community = false;
  let pem = false;
  lines.forEach((text, i) => {
    const line = i + 1;
    if (pem) {
      const end = text.indexOf('-----END');
      if (end >= 0) pem = false;
      const to = end >= 0 ? end : text.trimEnd().length;
      if (to > 0) out.push({ line, from: 0, to });
      return;
    }
    // The name of a community of a FortiGate: the word is in the line before.
    if (/^\s*config system snmp community/.test(text)) community = true;
    else if (community && /^end\b/.test(text)) community = false;
    else if (community) {
      const name = /^( {4,8}set name )(.+?)\s*$/.exec(text);
      if (name) push(out, line, name[1]!.length, name[2]!);
      return;
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) && !text.includes('-----END')) {
      pem = true;
      return;
    }
    if (!HINT.test(text)) return;
    for (const [from, value] of inLine(text)) push(out, line, from, value);
  });
  return out;
}

function push(out: SecretRange[], line: number, from: number, value: string): void {
  // The quotes stay in sight.
  const quoted = /^(["'])(.*?)\1?$/.exec(value);
  const text = quoted ? quoted[2]! : value;
  if (!isOne(text)) return;
  const start = from + (quoted ? 1 : 0);
  const range = { line, from: start, to: start + text.length };
  const last = out.at(-1);
  if (last?.line === line && range.from < last.to) {
    last.to = Math.max(last.to, range.to);
    return;
  }
  out.push(range);
}

/** The values of a line, by their place. */
function inLine(text: string): [from: number, value: string][] {
  const found: [number, string][] = [];
  const take = (re: RegExp, group = 1) => {
    for (const m of text.matchAll(re)) {
      const value = m[group]!;
      found.push([m.index + m[0].lastIndexOf(value), value]);
    }
  };
  const start = text.trimStart()[0];
  const fields = start === '{' || start === '[' || start === '"' ? JSON_FIELD : XML_FIELD;
  if (start === '<' || fields === JSON_FIELD) {
    for (const m of text.matchAll(fields)) {
      const [all, name, value] = m as unknown as [string, string, string];
      const key = /^key$/i.test(name) && fields === XML_FIELD && value.length >= KEY_LENGTH;
      if (key || FIELD.test(name)) found.push([m.index + all.lastIndexOf(value), value]);
    }
    return found;
  }
  if (TEXT.test(text) || PROMPT.test(text)) return found;
  if (!/^\s*no\s/.test(text)) take(NAMED);
  if (KEY_LINE.test(text)) take(KEY);
  if (COMMUNITY_LINE.test(text)) {
    take(COMMUNITY);
    take(TRAPS);
    take(SNMP_USER);
  }
  for (const re of ALWAYS) take(re);
  return found.sort((a, b) => a[0] - b[0]);
}
