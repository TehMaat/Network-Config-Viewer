// A rack on paper, for the report of the client (#135): the same fronts as the view of the
// racks, without anything to click. Only drawn as text for the report, never on the page.

import { itemTop, type DeviceModel, type InfraDevice, type Rack, type RackItem } from '@ncv/core';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { DeviceFront, PatchPanelFront, type SocketLook } from '../rack/Front';

const UH = 40;
/** How high a rack can be on an A4 page, under its title: a taller one is drawn smaller. */
const PRINTED = 540;

export interface RackPictureProps {
  rack: Rack;
  nameOf(item: RackItem): { name: string; detail: string };
  deviceOf(item: RackItem): InfraDevice | undefined;
  modelOf(key: string): DeviceModel | null;
  looksOf(item: RackItem): SocketLook[];
}

const nothing = () => undefined;

export function RackPicture({ rack, nameOf, deviceOf, modelOf, looksOf }: RackPictureProps) {
  const { t } = useTranslation();
  return (
    <div
      className="rack"
      style={
        {
          height: rack.units * UH,
          '--printed': Math.min(0.75, PRINTED / (rack.units * UH)).toFixed(2),
        } as CSSProperties
      }
    >
      {Array.from({ length: rack.units }, (_, i) => rack.units - i).map((u) => (
        <div key={u} className="rack-unit" style={{ top: (rack.units - u) * UH }}>
          {u}
        </div>
      ))}
      {rack.items.map((item) => {
        const device = deviceOf(item);
        const model = device ? modelOf(device.key) : null;
        const { name, detail } = nameOf(item);
        const band = item.kind === 'cable-manager' || item.kind === 'blank';
        return (
          <div
            key={item.id}
            className={`rack-item rack-${item.kind}`}
            style={{ top: (rack.units - itemTop(item)) * UH, height: item.height * UH }}
          >
            {band ? (
              <span className="rack-band">{item.label ?? t(`rack.kind.${item.kind}`)}</span>
            ) : (
              <>
                <div className="rack-name">
                  <b>{name}</b>
                  <small>{detail}</small>
                </div>
                {item.kind === 'device' && model ? (
                  <DeviceFront
                    model={model}
                    member={item.member ?? 1}
                    itemId={`${rack.id}-${item.id}`}
                    onPort={nothing}
                  />
                ) : item.kind === 'patch-panel' ? (
                  <PatchPanelFront ports={item.ports ?? 24} sockets={looksOf(item)} />
                ) : null}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
