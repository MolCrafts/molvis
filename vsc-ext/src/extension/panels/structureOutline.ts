import * as vscode from "vscode";
import type { StructureOutlineNode } from "../types";
import { OutlineModel, type OutlineTreeItem } from "./outlineModel";

/** Native VS Code tree for one editor surface (Stage or Sketch). */
export class StructureOutlineProvider
  extends OutlineModel
  implements vscode.TreeDataProvider<OutlineTreeItem>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    OutlineTreeItem | undefined | null
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly selectCommand: string,
    contextKey: string,
  ) {
    super((hasOutline) => {
      void vscode.commands.executeCommand("setContext", contextKey, hasOutline);
      this._onDidChangeTreeData.fire(undefined);
    });
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }

  getTreeItem(element: OutlineTreeItem): vscode.TreeItem {
    const collapsible =
      element.children && element.children.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;
    const item = new vscode.TreeItem(element.label, collapsible);
    item.id = element.id;
    item.contextValue = `molvis.outline.${element.kind}`;
    item.description =
      element.kind === "residue" || element.kind === "chain"
        ? `${element.atomCount} atoms`
        : undefined;
    item.command = {
      command: this.selectCommand,
      title: "Select",
      arguments: [element],
    };
    item.iconPath = iconFor(element.kind);
    return item;
  }
}

function iconFor(kind: StructureOutlineNode["kind"]): vscode.ThemeIcon {
  switch (kind) {
    case "chain":
      return new vscode.ThemeIcon("type-hierarchy-sub");
    case "residue":
      return new vscode.ThemeIcon("symbol-namespace");
    case "atom":
      return new vscode.ThemeIcon("circle-filled");
    default:
      return new vscode.ThemeIcon("symbol-misc");
  }
}
