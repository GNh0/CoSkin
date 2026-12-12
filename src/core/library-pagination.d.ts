export const libraryPageSizes: number[];
export interface PaginationState {
  page: number;
  pageSize: number;
  pages: number;
  total: number;
  start: number;
  end: number;
}
export function paginationState(
  total: number,
  page?: number,
  pageSize?: number,
): PaginationState;
/** Page indexes to show; `null` marks a gap. */
export function pageNumbers(pages: number, page: number): (number | null)[];
export function paginateLibrary<T>(
  entries: T[],
  page?: number,
  pageSize?: number,
): PaginationState & { entries: T[] };
