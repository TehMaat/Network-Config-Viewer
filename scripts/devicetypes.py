#!/usr/bin/env python3
"""Extract the device types the app draws from a copy of the NetBox devicetype-library (#43).

The app makes no request to other sites, so the data is kept in the repository, already
extracted: run this by hand on a clone of the library and commit the result.

    git clone --depth 1 https://github.com/netbox-community/devicetype-library /path/to/library
    python3 scripts/devicetypes.py /path/to/library

It writes packages/core/src/rack/devicetypes.json with only the series of the vendors the app
reads, and for every model its height, its depth, its console ports and its network ports
(name, medium, PoE, management), with runs of numbered ports written once: "port{1-48}".
The library is CC0-1.0; its commit is written at the top of the file.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

# The series the app reads: FortiGate, FortiWiFi, FortiSwitch; Catalyst, Nexus with its fabric
# extenders (#77), Cisco Small Business, ASA and the Firepower that run it; Aruba CX (#79),
# ArubaOS-Switch (#81) and HPE Comware (#83); TP-Link JetStream (#89).
SERIES = {
    "Fortinet": [r"FG-", r"FGR-", r"FWF-", r"FS-", r"fortigate-"],
    "Cisco": [
        r"C9200",
        r"C9300",
        r"WS-C2960X",
        r"WS-C3850",
        r"N2K-",
        r"N3K-",
        r"N5K-",
        r"N7K-",
        r"N77-",
        r"N9K-",
        r"C1200-",
        r"C1300-",
        r"SG350",
        r"SG550X",
        r"CBS250-",
        r"CBS350-",
        r"ASA55",
        r"FPR1010",
        r"FPR11",
        r"FPR21",
        r"FPR31",
        r"FPR41",
        r"FPR42",
        # Meraki (#118): the switches and the firewalls.
        r"Meraki-M[SX]\d",
    ],
    "HPE": [
        r"Aruba-4100i",
        r"Aruba-6000",
        r"Aruba-6100",
        r"Aruba-6200",
        r"Aruba-6300",
        r"Aruba-64",
        r"Aruba-8[1-4]\d\d",
        r"Aruba-9300",
        r"Aruba-10000",
        # ArubaOS-Switch, with the ProCurve before it (#81).
        r"Aruba-2[59]\d\d",
        r"Aruba-2620",
        r"Aruba-3810M",
        r"ProCurve-2[5689]\d\d",
        r"ProCurve-3500",
        # Comware (#83). S5120-52C-EI has the part number of another model.
        r"FlexNetwork-3600",
        r"FlexNetwork-5[15]\d\d",
        r"FlexFabric-5[789]\d\d",
        r"HP-5120",
        r"HPE-5500",
        r"[AS]5500",
        r"A5120",
        r"S5120-28C",
        r"ProCurve-(1910|A5800)",
        r"OfficeConnect-1920-",
    ],
    # Not the EdgeSwitch X (ES-10X), another system (#91).
    "Ubiquiti": [r"ES-(?!10X)"],
    # Not the "TL-SG1", which have no configuration.
    "TP-Link": [r"SG[23]\d{3}", r"T[1-3]\d{3}", r"TL-S[GXL][23]\d{3}"],
}

OUT = Path(__file__).resolve().parent.parent / "packages/core/src/rack/devicetypes.json"


def medium(kind: str) -> str | None:
    """'t' copper, 's' SFP and the like, 'q' QSFP; None for what is not a network port."""
    if "qsfp" in kind:
        return "q"
    if re.search(r"sfp|gbic|-x2$|base-x|base-fx|base-lx|base-sx", kind):
        return "s"
    if re.search(r"base-t", kind):
        return "t"
    return None


def port_entries(interfaces: list[dict]) -> list[list[str]]:
    """The network ports in their order, with consecutive numbered ports in one run."""
    ports = []
    for i in interfaces or []:
        m = medium(str(i.get("type", "")))
        if not m:
            continue
        flags = ""
        if i.get("mgmt_only"):
            flags += "m"
        if i.get("poe_mode") == "pse" or i.get("poe_type"):
            flags += "p"
        ports.append((str(i["name"]), m, flags))
    out: list[list[str]] = []
    run: tuple[str, int, int, str, str] | None = None

    def flush():
        if not run:
            return
        prefix, first, last, m, flags = run
        name = f"{prefix}{first}" if first == last else f"{prefix}{{{first}-{last}}}"
        out.append([name, m] + ([flags] if flags else []))

    for name, m, flags in ports:
        found = re.match(r"^(.*?)(\d+)$", name)
        if found and run:
            prefix, number = found.group(1), int(found.group(2))
            if (prefix, m, flags) == (run[0], run[3], run[4]) and number == run[2] + 1:
                run = (run[0], run[1], number, m, flags)
                continue
        flush()
        if found:
            run = (found.group(1), int(found.group(2)), int(found.group(2)), m, flags)
        else:
            run = None
            out.append([name, m] + ([flags] if flags else []))
    flush()
    return out


JETSTREAM_SPEED = [
    ("10gbase", "TenGigabitEthernet"),
    ("2.5gbase", "TwoGigabitEthernet"),
    ("100base", "FastEthernet"),
    ("", "GigabitEthernet"),
]


def jetstream_ports(interfaces: list[dict]) -> list[dict]:
    """The ports of a TP-Link with the names of its configuration (#89).

    The library calls them "1", "eth1", "sfp26", "Port 1", "ten-gigabitEthernet 1/0/25": they are
    in their order, so the number is their place. "21F" is the other half of a combo port."""
    out = []
    for i in interfaces or []:
        if re.search(r"\dF$", str(i["name"])):
            continue
        word = next(w for t, w in JETSTREAM_SPEED if str(i["type"]).startswith(t))
        out.append({**i, "name": f"{word}1/0/{len(out) + 1}"})
    return out


def meraki_ports(interfaces: list[dict]) -> list[dict]:
    """The ports of a Meraki with the numbers of its Dashboard (#118): the SFP go on after the others.

    The library calls them "Port 1", "1", "Port 9 (mGig)", "SFP1", "SFP+ 33", "Internet 1"."""
    out = []
    last = 0
    for i in interfaces or []:
        name = str(i["name"])
        if "Stack Port" in name or not medium(str(i.get("type", ""))):
            continue
        if i.get("mgmt_only"):
            out.append({**i, "name": "Management"})
        elif wan := re.match(r"(?:Internet|WAN) (\d)$", name):
            out.append({**i, "name": f"WAN {wan[1]}"})
        else:
            number = re.match(r"(?:Port )?(\d+)\b", name)
            last = int(number[1]) if number else last + 1
            out.append({**i, "name": f"Port {last}"})
    return out


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    library = Path(sys.argv[1])
    commit = subprocess.run(
        ["git", "-C", str(library), "rev-parse", "HEAD"], capture_output=True, text=True, check=True
    ).stdout.strip()
    types = {}
    for vendor, prefixes in SERIES.items():
        folder = library / "device-types" / vendor
        for path in sorted(folder.glob("*.y*ml")):
            if not any(re.match(p, path.stem) for p in prefixes):
                continue
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
            interfaces = data.get("interfaces")
            if vendor == "TP-Link":
                interfaces = jetstream_ports(interfaces)
            if path.stem.startswith("Meraki-"):
                interfaces = meraki_ports(interfaces)
            ports = port_entries(interfaces)
            if not ports:
                continue
            key = str(data.get("part_number") or path.stem).upper()
            # "JL256ACM" is the JL256A of the TAA list, the same switch.
            if vendor == "HPE":
                key = re.sub(r"^(J\w{4}A)CM$", r"\1", key)
            # The part numbers of the ASA in the library are not uniform (ASA5516X-K8, ASA5525):
            # the model is what show version writes, with -X.
            if path.stem.startswith("ASA"):
                key = str(data["model"]).upper()
            # "T1500G-10PS (TL-SG2210P)", "SG3218XP-M2 V1": the first name, without the revision.
            if vendor == "TP-Link":
                key = str(data["model"]).split(" ")[0].upper()
            # "MS250-24P-HW" is the part number: the Dashboard says the model.
            if path.stem.startswith("Meraki-"):
                key = path.stem.removeprefix("Meraki-").upper()
            entry = {
                "name": f"{data['manufacturer']} {data['model']}",
                "u": data.get("u_height", 1),
                "ports": ports,
            }
            if data.get("is_full_depth"):
                entry["full"] = True
            consoles = [c for c in data.get("console-ports") or [] if c.get("type") != "usb-a"]
            if consoles:
                entry["con"] = len(consoles)
            if data.get("module-bays") and any(
                re.search(r"network|uplink|module", str(b.get("name", "")), re.I)
                and not re.search(r"^(PS|FAN)", str(b.get("name", "")))
                for b in data["module-bays"]
            ):
                entry["modules"] = True
            types[key] = entry
    result = {
        "source": "https://github.com/netbox-community/devicetype-library",
        "commit": commit,
        "license": "CC0-1.0",
        "types": dict(sorted(types.items())),
    }
    OUT.write_text(json.dumps(result, separators=(",", ":"), ensure_ascii=False) + "\n", "utf-8")
    print(f"{len(types)} models, {OUT.stat().st_size // 1024} kB → {OUT}")


if __name__ == "__main__":
    main()
