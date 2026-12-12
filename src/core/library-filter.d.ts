import type { LibraryOrganization } from "./library-folders.js";
export interface LibraryLabels {
  tags: string[];
  character: string[];
  skin: string[];
  type: string[];
}
export interface LibraryFilters {
  query?: string | null;
  favorites?: boolean;
  group?: string | null;
  groupIds?: Set<string> | null;
  tag?: string | null;
  character?: string | null;
  skin?: string | null;
  type?: string | null;
}
/** Labels come only from metadata fields or explicit `facet: value` tags. */
export function libraryLabels(entry?: object, metadata?: object): LibraryLabels;
export function libraryFacets(
  themes: Record<string, object>,
  organization?: LibraryOrganization,
): LibraryLabels;
export function filterLibrary<T extends object>(
  themes: Record<string, T>,
  organization?: LibraryOrganization,
  filters?: LibraryFilters,
): [string, T][];
export function sortLibrary<T extends { name?: string }>(
  entries: [string, T][],
  organization?: LibraryOrganization,
  sort?: string,
): [string, T][];
