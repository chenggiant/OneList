export interface ActiveElementSnapshot {
  tagName: string;
  testId: string | null;
  placementId: string | null;
  nodeId: string | null;
  isContentEditable: boolean;
  text: string;
}
export interface SelectionSnapshot {
  exists: boolean;
  rangeCount: number;
  isCollapsed: boolean;
  isBackward: boolean;
  placementId: string | null;
  startOffset: number | null;
  endOffset: number | null;
  selectedText: string;
  anchorNodeType: number | null;
  focusNodeType: number | null;
  insideActiveElement: boolean;
  crossesNodes: boolean;
}
export interface FocusState { active: ActiveElementSnapshot | null; selection: SelectionSnapshot; }
export interface VisibleRowSnapshot { placementId: string; nodeId: string; depth: number; collapsed: boolean; text: string; }
export interface ExpectedCaret { placementId: string; offset?: number; endOffset?: number; text?: string; collapsed?: boolean; }
