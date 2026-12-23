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
export { convertSwitch, emptySwitchPlan, isSwitchConvertible, mergedPeers } from './convert';
export { cleanSwitchPlan, internalPorts, switchPlanOf, withSwitchPlan } from './plan';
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
