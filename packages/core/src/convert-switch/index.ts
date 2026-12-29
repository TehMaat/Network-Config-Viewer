export {
  CABLE_LENGTHS,
  cableTotals,
  freePlaces,
  portSpots,
  racksAfter,
  socketSpot,
  type CableEnd,
  type CabledSocket,
  type FrontSpot,
  type MemberPlace,
  type PlannedCable,
  type SwitchCabling,
} from './cabling';
export {
  ARRIVAL_OUTCOMES,
  checkArrivals,
  showsAfter,
  type Arrival,
  type ArrivalOutcome,
  type ArrivalReport,
  type ExtraPort,
  type AfterShow,
} from './arrival';
export { patchList, type PatchGroup, type PatchKind, type PatchRow } from './patch';
export { convertSwitch, emptySwitchPlan, isSwitchConvertible, mergedPeers } from './convert';
export { SERIAL_PLACEHOLDER } from './fortilink';
export { merakiScript } from './meraki-script';
export {
  cleanSwitchPlan,
  donePlan,
  internalPorts,
  switchPlanOf,
  uplinkPorts,
  withSwitchPlan,
} from './plan';
export { switchTargets, uplinkModules } from './targets';
export {
  PORT_FIELDS,
  verifySwitch,
  type PortCheck,
  type PortDifference,
  type PortField,
  type SwitchCheck,
  type SwitchCheckKind,
  type SwitchVerification,
} from './verify';
export * from './types';
