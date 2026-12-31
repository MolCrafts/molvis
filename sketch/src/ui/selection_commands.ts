import type { SketchBoard } from "../board/sketch_board";
import { sketchDialog, sketchField } from "./sketch_dialog";
import { sketchValue } from "./value_field";

export const SELECTION_COMMANDS = {
  "Rotate selection 90° clockwise": (board) => board.rotateSelection(90),
  "Rotate selection 90° counterclockwise": (board) =>
    board.rotateSelection(-90),
  "Rotate selection…": (board, host) => {
    const { dialog, body, action } = sketchDialog(host, "Rotate selection");
    const name = "Angle in degrees (clockwise)";
    const angle = sketchValue(name, "90", "number");
    body.append(sketchField(name, angle));
    action(
      "Rotate",
      () => {
        if (!angle.reportValidity()) return;
        board.rotateSelection(Number(angle.value));
        dialog.hide();
      },
      true,
    );
    dialog.show();
  },
  "Flip selection horizontally": (board) => board.flipSelection("horizontal"),
  "Flip selection vertically": (board) => board.flipSelection("vertical"),
} satisfies Record<string, (board: SketchBoard, host: HTMLElement) => void>;
