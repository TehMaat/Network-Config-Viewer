// How the report of a client looks (#135), on the screen and on an A4 page. The colours of the
// ports are variables of the app: here they have the values of the light theme.

export const REPORT_CSS = `:root {
  --mantine-color-blue-6: #228be6; --mantine-color-teal-7: #0ca678; --mantine-color-grape-6: #be4bdb;
  --mantine-color-orange-7: #f76707; --mantine-color-cyan-7: #1098ad; --mantine-color-lime-8: #66a80f;
  --mantine-color-pink-6: #e64980; --mantine-color-violet-6: #7950f2; --mantine-color-green-7: #37b24d;
  --mantine-color-yellow-8: #f08c00; --mantine-color-red-7: #f03e3e; --mantine-color-indigo-7: #4263eb;
  --mantine-color-gray-6: #868e96;
  --ncv-port-down: #dee2e6; --ncv-port-l3: #343a40; --ncv-port-stripe: #f8f9fa;
}
* { box-sizing: border-box; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
body { font: 13px/1.45 system-ui, sans-serif; margin: 2em auto; padding: 0 2em; max-width: 1400px; color: #212529; }
h1 { font-size: 1.8em; margin: 0 0 0.2em; }
h2 { font-size: 1.4em; margin: 2em 0 0.6em; padding-bottom: 0.2em; border-bottom: 2px solid #4c6ef5; }
h3 { font-size: 1.15em; margin: 1.6em 0 0.4em; }
h4 { font-size: 1em; margin: 1.2em 0 0.3em; color: #495057; }
a { color: #364fc7; text-decoration: none; }
.meta { color: #6b7280; margin: 0 0 1em; }
nav ul { list-style: none; padding: 0; margin: 0; }
nav > ul > li { margin: 0.5em 0; font-weight: 600; }
nav ul ul { columns: 4 200px; font-weight: 400; margin: 0.2em 0 0 1em; }
table { border-collapse: collapse; width: 100%; font-size: 12px; }
th, td { border: 1px solid #dee2e6; padding: 3px 6px; text-align: left; vertical-align: top; }
.long { overflow-wrap: anywhere; }
th { background: #f1f3f5; }
figure, .part { overflow-x: auto; }
figure { margin: 0 0 1em; }
figure > svg { display: block; max-width: 100%; height: auto; }
.rack { position: relative; width: 780px; border: 8px solid #ced4da; border-radius: 6px; background: #f8f9fa; box-sizing: content-box; }
.rack-unit { position: absolute; left: 0; width: 26px; height: 40px; line-height: 40px; text-align: center; font-size: 10px; color: #868e96; background: #e9ecef; }
.rack-item { position: absolute; left: 30px; right: 4px; display: flex; align-items: center; gap: 8px; padding: 0 8px; border: 1px solid #ced4da; border-radius: 4px; background: #fff; overflow: hidden; }
.rack-cable-manager, .rack-blank { justify-content: center; background: #dee2e6; }
.rack-shelf, .rack-ups, .rack-pdu { background: #f1f3f5; }
.rack-band { font-size: 11px; color: #6b7280; }
.rack-name { width: 150px; flex-shrink: 0; line-height: 1.2; overflow: hidden; white-space: nowrap; }
.rack-name b, .rack-name small { display: block; overflow: hidden; text-overflow: ellipsis; }
.rack-name b { font-size: 12px; } .rack-name small { font-size: 10px; color: #6b7280; }
.ncv-rack-front { flex-shrink: 0; }
.ncv-rack-noports { font-size: 11px; color: #6b7280; }
.ncv-port-box { stroke: rgba(0, 0, 0, 0.25); stroke-width: 1; }
.ncv-port-sfp, .ncv-port-qsfp { stroke: #868e96; stroke-width: 1.4; }
.ncv-port-cage { stroke: #868e96; stroke-width: 1; }
.ncv-port-cross { stroke: #868e96; stroke-width: 1.2; }
.ncv-port-absent .ncv-port-box { stroke-dasharray: 2 1.5; }
.ncv-mark-poe { fill: #fab005; stroke: #fff; stroke-width: 0.8; }
.ncv-rack-console, .ncv-rack-socket { fill: #f1f3f5; stroke: #868e96; stroke-width: 1; }
.ncv-rack-port-label { fill: #fff; font: 600 7.5px ui-monospace, monospace; }
.ncv-rack-port-label-empty, .ncv-port-label-down { fill: #868e96; }
.ncv-rack-socket-label { fill: #6b7280; font: 7.5px ui-monospace, monospace; }
@page { size: A4 landscape; margin: 11mm; }
@media print {
  body { font-size: 9.5pt; margin: 0; padding: 0; max-width: none; }
  table { font-size: 7.5pt; }
  h2, h3, h4 { break-after: avoid; }
  .chapter, .devices > .part + .part, .racks > .part + .part { break-before: page; }
  tr, figure { break-inside: avoid; }
  thead { display: table-header-group; }
  figure, .part { overflow: visible; }
  figure > svg { max-height: 145mm; margin: 0 auto; }
  .rack { zoom: var(--printed); }
}`;
