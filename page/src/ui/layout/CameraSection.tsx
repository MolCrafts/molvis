import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { NumericSetting } from "./NumericSetting";

interface CameraSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

interface CameraState {
  rotateSpeed: number;
  panSpeed: number;
  zoomSpeed: number;
  inertia: number;
  panInertia: number;
}

export const CameraSection: React.FC<CameraSectionProps> = ({
  app,
  sectionId,
}) => {
  const [state, setState] = useState<CameraState | null>(null);

  useEffect(() => {
    if (!app) {
      setState(null);
      return;
    }
    setState({
      rotateSpeed: app.settings.getCameraRotateSpeed(),
      panSpeed: app.settings.getCameraPanSpeed(),
      zoomSpeed: app.settings.getCameraZoomSpeed(),
      inertia: app.settings.getCameraInertia(),
      panInertia: app.settings.getCameraPanInertia(),
    });
  }, [app]);

  const patch = (partial: Partial<CameraState>, apply: () => void) => {
    setState((prev) => (prev ? { ...prev, ...partial } : prev));
    apply();
  };

  return (
    <section id={sectionId}>
      {!app || !state ? (
        <p>Viewer not ready.</p>
      ) : (
        <>
          <NumericSetting
            label="Camera rotate speed"
            hint="Set camera rotation sensitivity."
            value={state.rotateSpeed}
            min={50}
            max={2000}
            step={25}
            onCommit={(v) =>
              patch({ rotateSpeed: v }, () =>
                app.settings.setCameraRotateSpeed(v),
              )
            }
          />
          <NumericSetting
            label="Camera pan speed"
            hint="Set camera panning sensitivity."
            value={state.panSpeed}
            min={50}
            max={2000}
            step={25}
            onCommit={(v) =>
              patch({ panSpeed: v }, () => app.settings.setCameraPanSpeed(v))
            }
          />
          <NumericSetting
            label="Camera zoom speed"
            hint="Set camera zoom sensitivity."
            value={state.zoomSpeed}
            min={1}
            max={50}
            step={1}
            onCommit={(v) =>
              patch({ zoomSpeed: v }, () => app.settings.setCameraZoomSpeed(v))
            }
          />
          <NumericSetting
            label="Camera inertia"
            hint="Set rotation and zoom momentum."
            value={state.inertia}
            min={0}
            max={1}
            step={0.05}
            onCommit={(v) =>
              patch({ inertia: v }, () => app.settings.setCameraInertia(v))
            }
          />
          <NumericSetting
            label="Camera pan inertia"
            hint="Set panning momentum."
            value={state.panInertia}
            min={0}
            max={1}
            step={0.05}
            onCommit={(v) =>
              patch({ panInertia: v }, () =>
                app.settings.setCameraPanInertia(v),
              )
            }
          />
        </>
      )}
    </section>
  );
};
