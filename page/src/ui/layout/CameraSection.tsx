import type { Molvis } from "@molcrafts/molvis-stage";
import { useReducer } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { cameraLimits, changeViewerSettings } from "@/lib/viewer-settings";
import { NumericSetting } from "./NumericSetting";

interface CameraSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

export function CameraSection({ app, sectionId }: CameraSectionProps) {
  const { running } = usePipelineOperation();
  const [, refresh] = useReducer((revision) => revision + 1, 0);
  const commit = (key: keyof typeof cameraLimits, value: number) => {
    if (!app || running) return;
    changeViewerSettings(app.settings, { [key]: value });
    refresh();
  };

  return (
    <section id={sectionId}>
      {!app ? (
        <p>Viewer not ready.</p>
      ) : (
        <>
          <NumericSetting
            label="Camera rotate speed"
            hint="Set camera rotation sensitivity."
            value={app.settings.getCameraRotateSpeed()}
            {...cameraLimits.cameraRotateSpeed}
            step={25}
            disabled={running}
            onCommit={(v) => commit("cameraRotateSpeed", v)}
          />
          <NumericSetting
            label="Camera pan speed"
            hint="Set camera panning sensitivity."
            value={app.settings.getCameraPanSpeed()}
            {...cameraLimits.cameraPanSpeed}
            step={25}
            disabled={running}
            onCommit={(v) => commit("cameraPanSpeed", v)}
          />
          <NumericSetting
            label="Camera zoom speed"
            hint="Set camera zoom sensitivity."
            value={app.settings.getCameraZoomSpeed()}
            {...cameraLimits.cameraZoomSpeed}
            step={1}
            disabled={running}
            onCommit={(v) => commit("cameraZoomSpeed", v)}
          />
          <NumericSetting
            label="Camera inertia"
            hint="Set rotation and zoom momentum."
            value={app.settings.getCameraInertia()}
            {...cameraLimits.cameraInertia}
            step={0.05}
            disabled={running}
            onCommit={(v) => commit("cameraInertia", v)}
          />
          <NumericSetting
            label="Camera pan inertia"
            hint="Set panning momentum."
            value={app.settings.getCameraPanInertia()}
            {...cameraLimits.cameraPanInertia}
            step={0.05}
            disabled={running}
            onCommit={(v) => commit("cameraPanInertia", v)}
          />
        </>
      )}
    </section>
  );
}
