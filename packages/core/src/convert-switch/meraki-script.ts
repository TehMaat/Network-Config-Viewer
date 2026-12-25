// The script that runs the calls of a Meraki conversion (#124), for the user to run: Python 3 with
// nothing to install. Without options it only shows the calls. With --apply it looks at the network
// first, saves what it is about to change, asks, and stops at the first error.
//
// It is made of the calls as JSON and of a program that is always the same. The API key is never in
// it: it comes from the environment, or it is typed.

import { placesOf } from './meraki';
import type { SwitchConversion } from './types';

/** JSON inside r'''…''': nothing in it can close the string, or needs another encoding. */
const embedded = (value: unknown) =>
  JSON.stringify(value).replace(
    /['\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

const PROGRAM = String.raw`
BASES = {
    "world": "https://api.meraki.com",
    "canada": "https://api.meraki.ca",
    "china": "https://api.meraki.cn",
    "india": "https://api.meraki.in",
    "us-gov": "https://api.gov-meraki.com",
}
PLACE = re.compile(r"\{(\w+)\}")


class Stop(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Api:
    def __init__(self, base, key):
        self.base = base.rstrip("/")
        self.key = key
        self.open = urllib.request.build_opener(NoRedirect()).open

    def call(self, method, path, body=None):
        moved = 0
        for _ in range(8):
            request = urllib.request.Request(
                self.base + "/api/v1" + path,
                method=method,
                data=None if body is None else json.dumps(body).encode(),
                headers={
                    "Authorization": "Bearer " + self.key,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": "ncv-meraki-script",
                },
            )
            try:
                with self.open(request, timeout=60) as answer:
                    text = answer.read()
                    return json.loads(text) if text else None
            except urllib.error.HTTPError as error:
                if error.code == 429:
                    wait = error.headers.get("Retry-After") or "2"
                    time.sleep(min(int(wait), 60) if wait.isdigit() else 2)
                    continue
                if error.code in (301, 302, 307, 308) and moved < 2:
                    self.move(error.headers.get("Location") or "")
                    moved += 1
                    continue
                detail = error.read(2000).decode("utf-8", "replace").strip()
                raise Stop("%s %s: HTTP %d %s" % (method, path, error.code, detail))
            except (urllib.error.URLError, OSError) as error:
                raise Stop("%s %s: %s" % (method, path, getattr(error, "reason", error)))
        raise Stop("%s %s: too many attempts" % (method, path))

    def move(self, location):
        """The Dashboard can send to another of its addresses: only inside its domain."""
        there = urllib.parse.urlsplit(location)
        here = urllib.parse.urlsplit(self.base)
        domain = ".".join((here.hostname or "").split(".")[-2:])
        if there.scheme != "https" or not (there.hostname or "").endswith("." + domain):
            raise Stop("The Dashboard sends to an address that is not of %s" % domain)
        self.base = "https://" + there.netloc


def fill(value, values):
    """The names in braces, with their values; a name without a value stays."""
    if isinstance(value, dict):
        return {k: fill(v, values) for k, v in value.items()}
    if isinstance(value, list):
        return [fill(v, values) for v in value]
    if not isinstance(value, str):
        return value
    out = PLACE.sub(lambda m: str(values.get(m.group(1), m.group(0))), value)
    return int(out) if value.startswith("{policy") and out.isdigit() else out


def missing(call, values):
    names = PLACE.findall(call["path"] + json.dumps(call["body"]))
    return sorted({n for n in names if n not in values})


def show(number, call, values):
    print("%3d. %s" % (number, call["note"]))
    print("     %s %s" % (call["method"], fill(call["path"], values)))
    print("     %s" % json.dumps(fill(call["body"], values), ensure_ascii=False))


def look(api, calls, values, replace):
    """Reads what the calls are about to change, and stops when it is not what it should be."""
    before = {}
    network = values["network"]
    devices = {d.get("serial"): d for d in api.call("GET", "/networks/%s/devices" % network)}
    for n, model in enumerate(MEMBERS, 1):
        serial = values["serial%d" % n]
        if serial not in devices:
            raise Stop("%s is not in the network %s" % (serial, network))
        found = devices[serial].get("model")
        if found != model:
            raise Stop("%s is a %s, not a %s" % (serial, found, model))
        path = "/devices/%s/switch/ports" % serial
        before[path] = api.call("GET", path)
        path = "/devices/%s/managementInterface" % serial
        before[path] = api.call("GET", path)
    before["/networks/%s/devices" % network] = list(devices.values())

    known = {
        "/devices/%s/switch/ports/%s" % (values["serial%d" % n], p.get("portId"))
        for n in range(1, len(MEMBERS) + 1)
        for p in before["/devices/%s/switch/ports" % values["serial%d" % n]]
    }
    for call in calls:
        path = fill(call["path"], values)
        if "/switch/ports/" in path and urllib.parse.unquote(path) not in known:
            raise Stop("The switch does not have this port: %s" % path)

    whole = {
        "/accessControlLists": lambda x: [
            r for r in x.get("rules", []) if (r.get("comment") or "").lower() != "default rule"
        ],
        "/routing/ospf": lambda x: x.get("enabled"),
    }
    for call in calls:
        for end, there in whole.items():
            if not call["path"].endswith(end):
                continue
            path = fill(call["path"], values)
            before[path] = api.call("GET", path)
            if there(before[path]) and not replace:
                raise Stop(
                    "%s is already in use in this network, and the call takes its place: put the "
                    "two together on the Dashboard, or use --replace" % path
                )
    return before


def agree(question):
    try:
        return input(question).strip().lower() == "yes"
    except EOFError:
        print()
        return False


def options():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="run the calls (default: show them)")
    parser.add_argument("--network", help="ID of the network, with the switch already in it")
    parser.add_argument(
        "--serial", action="append", default=[], help="serial number, one for each member in order"
    )
    parser.add_argument(
        "--set", action="append", default=[], metavar="NAME=VALUE", help="the other names in braces"
    )
    parser.add_argument("--region", choices=sorted(BASES), default="world")
    parser.add_argument("--start", type=int, default=1, help="number of the first call to run")
    parser.add_argument(
        "--replace", action="store_true", help="replace the access list and OSPF of the network"
    )
    parser.add_argument("--yes", action="store_true", help="do not ask before writing")
    return parser.parse_args()


def main():
    # A character that the terminal cannot show must not stop the calls halfway.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    args = options()
    values = {"serial%d" % n: s for n, s in enumerate(args.serial, 1)}
    if args.network:
        values["network"] = args.network
    for pair in args.set:
        name, equal, value = pair.partition("=")
        if not equal:
            raise Stop("--set takes NAME=VALUE: %s" % pair)
        values[name] = value
    calls = list(enumerate(CALLS, 1))[max(args.start, 1) - 1 :]

    if not calls:
        raise Stop("There are %d calls" % len(CALLS))

    left = []
    given = set(values)
    for number, call in calls:
        absent = [n for n in missing(call, values) if n not in given]
        if absent and call.get("optional"):
            left.append((number, call, absent))
        elif absent and args.apply:
            raise Stop("Call %d needs a value for: %s" % (number, ", ".join(absent)))
        if call.get("gives"):
            given.add(call["gives"]["name"])
    skipped = {number for number, _, _ in left}

    if not args.apply:
        for number, call in calls:
            show(number, call, values)
        print("\n%d calls, and none of them was run: add --apply to run them." % len(calls))
        return

    if len(args.serial) != len(MEMBERS):
        raise Stop("One --serial for each switch: %s" % ", ".join(MEMBERS))
    key = os.environ.get("MERAKI_DASHBOARD_API_KEY") or getpass.getpass("API key: ")
    # Only to try the script against a server on this computer.
    test = os.environ.get("NCV_MERAKI_TEST_URL", "")
    api = Api(test if test.startswith("http://127.0.0.1:") else BASES[args.region], key.strip())

    todo = [(number, call) for number, call in calls if number not in skipped]
    before = look(api, [call for _, call in todo], values, args.replace)
    stamp = name = "before-%s" % time.strftime("%Y%m%d-%H%M%S")
    again = 1
    while os.path.exists(name + ".json"):
        again += 1
        name = "%s-%d" % (stamp, again)
    name += ".json"
    with os.fdopen(os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump(before, file, indent=2)
    print("What is there now is in %s" % name)
    for number, call, absent in left:
        print("Left out: %d. %s (no value for %s)" % (number, call["note"], ", ".join(absent)))
    if not args.yes and not agree("Run %d calls? Type yes: " % len(todo)):
        raise Stop("Nothing was changed")

    for number, call in todo:
        try:
            answer = api.call(call["method"], fill(call["path"], values), fill(call["body"], values))
            if call.get("gives"):
                values[call["gives"]["name"]] = answer[call["gives"]["field"]]
        except Stop as error:
            learned = [
                " --set %s=%s" % (c["gives"]["name"], values[c["gives"]["name"]])
                for c in CALLS
                if c.get("gives") and c["gives"]["name"] in values
            ]
            print("%s\nThe calls before it were run. To go on from here, the same command with:"
                  "\n  --start %d%s" % (error, number, "".join(learned)))
            raise SystemExit(1)
        print("%3d. %s: done" % (number, call["note"]))
    print("\nDone: %d calls." % len(todo))


if __name__ == "__main__":
    try:
        main()
    except Stop as error:
        print(error)
        raise SystemExit(1)
    except KeyboardInterrupt:
        raise SystemExit(130)
`;

/** The script of a conversion; empty for a switch that has a configuration of its own. */
export function merakiScript(result: SwitchConversion): string {
  const { calls, target } = result;
  if (!calls) return '';
  const others = [...new Set(calls.flatMap(placesOf))].filter(
    (p) => !/^(?:network|serial\d+)$/.test(p) && !calls.some((c) => c.gives?.name === p),
  );
  const ask: Record<string, string> = {
    policyDot1x: 'the number of the access policy with 802.1X, made on the Dashboard',
    policyMab: 'the number of the access policy with MAC authentication, made on the Dashboard',
    policyHybrid: 'the number of the access policy with 802.1X and MAC authentication',
    gateway: 'the default gateway of the management address; without it the address stays',
    dns: 'the DNS server of the management address; without it the address stays as it is',
  };
  const host = target.hostname.replace(/[^\w.-]+/g, '-');
  const serials = target.members.map((m) => `--serial SERIAL_${m.member}`).join(' ');
  return [
    '#!/usr/bin/env python3',
    `"""Makes ${host} on a Meraki network, with the calls prepared by Network Config Viewer.`,
    '',
    'Without --apply it only shows the calls: nothing is read and nothing is written.',
    '',
    `    python3 ${host}.py --network NETWORK_ID ${serials} --apply`,
    '',
    'The API key is taken from MERAKI_DASHBOARD_API_KEY, or asked for.',
    ...(others.length > 0 ? ['', ...others.map((p) => `    --set ${p}=...   ${ask[p] ?? p}`)] : []),
    '"""',
    '',
    'import argparse',
    'import getpass',
    'import json',
    'import os',
    'import re',
    'import sys',
    'import time',
    'import urllib.error',
    'import urllib.parse',
    'import urllib.request',
    '',
    `MEMBERS = json.loads(r'''${embedded(target.members.map((m) => m.model))}''')`,
    `CALLS = json.loads(r'''${embedded(calls)}''')`,
    PROGRAM.trimEnd(),
    '',
  ].join('\n');
}
