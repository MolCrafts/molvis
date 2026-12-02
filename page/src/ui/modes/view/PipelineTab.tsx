import { makeStyles } from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { DeleteConfirmDialog } from "./pipeline/DeleteConfirmDialog";
import { PipelineList } from "./pipeline/PipelineList";
import { PipelinePropertiesPane } from "./pipeline/PipelinePropertiesPane";
import { usePipelineTabState } from "./pipeline/usePipelineTabState";

const useStyles = makeStyles({
  fieldset: {
    display: "flex",
    height: "100%",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
    overflow: "hidden",
  },
});

interface PipelineTabProps {
  app: Molvis | null;
}

export const PipelineTab: React.FC<PipelineTabProps> = ({ app }) => {
  const styles = useStyles();

  const {
    entries,
    selectedId,
    selectedModifier,
    propertiesHeight,
    propertiesMaxHeight,
    isResizing,
    expandedIds,
    pendingDelete,
    pipelineRunning,
    setSelectedId,
    setContainerEl,
    setPropertiesEl,
    startResizing,
    resizePropertiesBy,
    handleAddModifier,
    handleRemoveModifier,
    handleToggleModifier,
    handleReorder,
    handleToggleExpand,
    handleConfirmDelete,
    handleCancelDelete,
    refreshModifiers,
  } = usePipelineTabState(app);

  return (
    <fieldset
      ref={setContainerEl}
      disabled={!app}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <PipelineList
        app={app}
        entries={entries}
        selectedId={selectedId}
        expandedIds={expandedIds}
        onSelectModifier={setSelectedId}
        onToggleModifier={handleToggleModifier}
        onRemoveModifier={handleRemoveModifier}
        onAddModifier={handleAddModifier}
        onReorder={handleReorder}
        onToggleExpand={handleToggleExpand}
      />

      {entries.length > 0 && (
        <PipelinePropertiesPane
          app={app}
          busy={pipelineRunning}
          selectedModifier={selectedModifier}
          allEntries={entries}
          propertiesHeight={propertiesHeight}
          onPropertiesEl={setPropertiesEl}
          propertiesMaxHeight={propertiesMaxHeight}
          isResizing={isResizing}
          onResizeStart={startResizing}
          onResizeBy={resizePropertiesBy}
          onUpdate={refreshModifiers}
        />
      )}

      {pendingDelete && (
        <DeleteConfirmDialog
          open={true}
          modifier={pendingDelete.modifier}
          descendants={pendingDelete.descendants}
          busy={pipelineRunning}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      )}
    </fieldset>
  );
};
