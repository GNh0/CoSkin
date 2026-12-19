import type {
  FolderCounts,
  FolderCatalog,
  LibraryOrganization,
} from "./library-folders.js";
export interface ExplorerOptions<T> {
  location?: string | null;
  entries?: [string, T][];
  query?: string | null;
  faceted?: boolean;
  filtered?: boolean;
  view?: string;
  includeChildren?: boolean;
  expanded?: Set<string> | null;
}
export interface ExplorerThemeItem<T> {
  kind: "theme";
  id: string;
  entry: T;
  depth: number;
  groupId: string | null | undefined;
}
export interface ExplorerFolderItem {
  kind: "folder";
  id: string;
  name: string;
  depth: number;
  path: string[];
  parentId: string | null;
  folders: number;
  direct: number;
  total: number;
  hasContents: boolean;
  expanded: boolean;
  autoExpanded: boolean;
}
export type ExplorerItem<T> = ExplorerThemeItem<T> | ExplorerFolderItem;
export interface ExplorerContents<T> {
  /** "all", "ungrouped", a folder id, or "" for the root. */
  location: string;
  items: ExplorerItem<T>[];
  index: FolderCatalog;
  counts: FolderCounts;
  themes: [string, T][];
  folders: number;
}
export function explorerContents<T>(
  themes: Record<string, T>,
  organization: LibraryOrganization,
  options?: ExplorerOptions<T>,
  index?: FolderCatalog,
): ExplorerContents<T>;

/** One back/forward history entry: library view fields plus scroll offset. */
export interface ExplorerFrame {
  [field: string]: unknown;
  scrollTop: number;
}
/** The panel state explorer navigation reads and writes. */
export interface ExplorerPanel {
  groupFilter?: string | null;
  page?: number;
  libraryScrollTop?: number;
  libraryFocus?: string | null;
  explorerSelectedFolder?: string | null;
  explorerBack?: ExplorerFrame[];
  explorerForward?: ExplorerFrame[];
  explorerLocations?: Map<string, ExplorerFrame>;
  shadow?: ParentNode | null;
  render(): void;
}
export function navigateExplorer(
  panel: ExplorerPanel,
  location: string | null | undefined,
  focus?: string,
): void;
export function traverseExplorer(
  panel: ExplorerPanel,
  direction: "back" | "forward",
): void;
