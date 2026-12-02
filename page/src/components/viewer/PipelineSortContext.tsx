import {
  closestCenter,
  DndContext,
  type DndContextProps,
  defaultAnnouncements,
  getClientRect,
  getFirstCollision,
  KeyboardSensor,
  type KeyboardSensorProps,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  hasSortableData,
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";

/**
 * Keyboard sorting in the pipeline and selection lists moves one row per arrow.
 *
 * Replaces dnd-kit's `KeyboardSensor` (@dnd-kit/core 6.3.1), whose `attach()`
 * announces pickup and then adds its keydown listener in a `setTimeout`, so an
 * arrow key that follows the pickup key within that gap is lost.
 */
class PipelineRowKeyboardSensor {
  static activators = KeyboardSensor.activators;
  readonly autoScrollEnabled = false;

  constructor({
    activeNode,
    context,
    event,
    onStart,
    onMove,
    onEnd,
    onCancel,
  }: KeyboardSensorProps) {
    const row = activeNode.node.current;
    if (!row || !hasSortableData(activeNode)) {
      onCancel();
      return;
    }

    const doc = row.ownerDocument;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let targetId = activeNode.id;

    const cancel = () => {
      listeners.abort();
      onCancel();
    };

    // Listen before announcing pickup. Ignore the activating event itself
    // when it bubbles from the grip to the document.
    doc.addEventListener(
      "keydown",
      (key) => {
        if (key === event) return;
        switch (key.code) {
          case "Escape":
            key.preventDefault();
            cancel();
            return;
          case "Space":
          case "Enter":
          case "Tab":
            key.preventDefault();
            listeners.abort();
            onEnd();
            return;
          case "ArrowUp":
          case "ArrowDown": {
            key.preventDefault();
            const { items } = activeNode.data.current.sortable;
            const index = items.indexOf(targetId);
            const nextId = items[index + (key.code === "ArrowDown" ? 1 : -1)];
            if (index < 0 || nextId === undefined) return;
            const next = context.current.droppableContainers.get(nextId);
            const target = next?.node.current;
            if (!target || next.disabled) return;
            targetId = nextId;
            target.scrollIntoView({ block: "nearest", inline: "nearest" });
            const origin = getClientRect(row, { ignoreTransform: true });
            const dest = getClientRect(target, { ignoreTransform: true });
            // A subsequent drop key must see this row as the current target.
            flushSync(() =>
              onMove({
                x: 0,
                y: dest.top - origin.top + (dest.height - origin.height) / 2,
              }),
            );
          }
        }
      },
      options,
    );
    doc.addEventListener("visibilitychange", cancel, options);
    doc.defaultView?.addEventListener("resize", cancel, options);
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    onStart({ x: 0, y: 0 });
  }
}

const accessibility: DndContextProps["accessibility"] = {
  announcements: {
    ...defaultAnnouncements,
    onDragEnd: ({ active }) => `Draggable item ${active.id} was dropped.`,
  },
};

export function PipelineSortContext({
  items,
  onReorder,
  children,
}: {
  items: string[];
  onReorder: (fromId: string, toId: string) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(PipelineRowKeyboardSensor),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={accessibility}
      onDragEnd={({ active, collisions }) => {
        // The last measured collision can precede React publishing the hover state.
        const target = getFirstCollision(collisions, "id");
        if (target !== null && target !== active.id)
          onReorder(String(active.id), String(target));
      }}
    >
      <SortableContext items={items} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
