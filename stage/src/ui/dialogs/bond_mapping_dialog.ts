import type { Dialog } from "@fluentui/web-components/dialog/class.js";
import type { Dropdown } from "@fluentui/web-components/dropdown/class.js";
import type { BondColumnMapping } from "../../pipeline/bond_column_remap";
import { StageElement } from "../element_base";

/** Collect the endpoint columns before resuming the pending structure load. */
export class MolvisBondMappingDialog extends StageElement {
  private settle?: (mapping: BondColumnMapping | null) => void;
  private dialog?: Dialog;

  async open(
    filename: string,
    candidates: readonly string[],
  ): Promise<BondColumnMapping | null> {
    this.close(null);
    return new Promise((resolve) => {
      this.settle = resolve;
      void import("../elements").then(() => {
        if (this.settle !== resolve) return;
        const dialog = document.createElement("fluent-dialog") as Dialog;
        const body = document.createElement("fluent-dialog-body");
        const title = "Which columns are the bond endpoints?";
        dialog.setAttribute("aria-label", title);
        const heading = document.createElement("h2");
        heading.slot = "title";
        heading.textContent = title;
        const description = document.createElement("p");
        description.textContent = `${filename} — choose the columns that hold the endpoint atom IDs.`;
        body.append(heading, description);
        const dropdowns = [
          "First endpoint (atomi)",
          "Second endpoint (atomj)",
        ].map((label, index) => {
          const field = document.createElement("fluent-field");
          const caption = document.createElement("label");
          caption.slot = "label";
          caption.textContent = label;
          const dropdown = document.createElement(
            "fluent-dropdown",
          ) as Dropdown;
          dropdown.setAttribute("appearance", "transparent");
          dropdown.slot = "input";
          const list = document.createElement("fluent-listbox");
          for (const [i, column] of candidates.entries()) {
            const option = document.createElement("fluent-option");
            option.textContent = column;
            option.setAttribute("value", column);
            option.toggleAttribute(
              "selected",
              i === Math.min(index, candidates.length - 1),
            );
            list.append(option);
          }
          dropdown.append(list);
          field.append(caption, dropdown);
          body.append(field);
          return dropdown;
        });
        const [first, second] = dropdowns;
        const hint = document.createElement("p");
        hint.textContent = "Pick two different columns.";
        const actions = document.createElement("div");
        actions.slot = "action";
        const cancel = document.createElement("fluent-button");
        cancel.textContent = "Cancel load";
        cancel.addEventListener("click", () => this.close(null));
        const confirm = document.createElement("fluent-button");
        confirm.textContent = "Map bonds";
        confirm.setAttribute("appearance", "primary");
        const validate = () => {
          const invalid =
            !first.value || !second.value || first.value === second.value;
          hint.hidden = !invalid;
          confirm.toggleAttribute("disabled", invalid);
        };
        confirm.addEventListener("click", () => {
          const atomiSource = first.value;
          const atomjSource = second.value;
          if (atomiSource && atomjSource && atomiSource !== atomjSource)
            this.close({ atomiSource, atomjSource, offset: 0 });
        });
        for (const dropdown of dropdowns)
          dropdown.addEventListener("change", validate);
        actions.append(cancel, confirm);
        body.append(hint, actions);
        dialog.append(body);
        this.replaceChildren(dialog);
        this.dialog = dialog;
        dialog.addEventListener("toggle", (event) => {
          if (
            (event instanceof CustomEvent && event.detail.newState) ===
              "closed" &&
            this.dialog === dialog
          )
            this.close(null);
        });
        dialog.show();
        requestAnimationFrame(validate);
      });
    });
  }

  close(mapping: BondColumnMapping | null): void {
    const dialog = this.dialog;
    this.dialog = undefined;
    dialog?.hide();
    this.replaceChildren();
    this.settle?.(mapping);
    this.settle = undefined;
  }
}
