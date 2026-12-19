/** Per-theme library metadata stored by the host (`summary.organization.themes`). */
export interface ThemeOrganization {
  favorite?: boolean;
  groupId?: string | null;
  tags?: string[];
  /** Optional label metadata such as `character`, `skin` or `themeType`. */
  [field: string]: unknown;
}
/** `summary.organization`: folders are `groups` ({id: name}) plus optional parents. */
export interface LibraryOrganization {
  groups?: Record<string, string>;
  groupParents?: Record<string, string | null | undefined>;
  themes?: Record<string, ThemeOrganization | undefined>;
}
export type FolderGroups = Record<string, string>;
export type FolderParents = Record<string, string | null | undefined>;
export interface FolderIndex {
  parents: Record<string, string | null>;
  /** Children per folder id; `null` holds the root folders. */
  children: Map<string | null, string[]>;
}
export interface FolderCatalog extends FolderIndex {
  options: Map<string, string>;
  paths: Record<string, string[]>;
  names: Map<string, string>;
  duplicates: Set<string>;
  counts: FolderCounts;
}
export interface FolderRow {
  id: string;
  name: string;
  depth: number;
  parentId: string | null;
  children: number;
  expanded: boolean;
}
export interface FolderCounts {
  total: number;
  ungrouped: number;
  groups: Record<string, number>;
  subtree: Record<string, number>;
}
export function folderIndex(
  groups?: FolderGroups,
  parents?: FolderParents,
): FolderIndex;
export function folderDescendants(
  groups: FolderGroups,
  parents: FolderParents,
  id: string | null,
  index?: FolderIndex,
): Set<string | null>;
export function folderPath(
  groups: FolderGroups,
  parents: FolderParents,
  id: string,
): string[];
export function folderPaths(
  groups?: FolderGroups,
  parents?: FolderParents,
): Record<string, string[]>;
/** `[id, label]` pairs sorted by full path label. */
export function folderOptions(
  groups?: FolderGroups,
  parents?: FolderParents,
  exclude?: Set<string>,
): [string, string][];
export function folderRows(
  groups?: FolderGroups,
  parents?: FolderParents,
  expanded?: Set<string>,
  query?: string,
  index?: FolderIndex,
): FolderRow[];
export function folderCounts(
  themes: Record<string, unknown>,
  organization?: LibraryOrganization,
): FolderCounts;
