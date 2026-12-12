// Shared JSDoc types for the library modules (types only, never bundled).
import type { ThemeOrganization } from "../core/library-folders.js";

/** `summary.organization` with its defaults filled in. */
export interface Organization {
  groups: Record<string, string>;
  groupParents?: Record<string, string | null | undefined>;
  themes: Record<string, ThemeOrganization | undefined>;
}
/** Open/search/page state a searchable picker keeps across re-renders. */
export interface PickerState {
  open?: boolean;
  query?: string;
  page?: number;
}
/**
 * A panel as the library guards see it: besides the controller's flag, the
 * panel itself may be marked as applying an external change.
 */
export type LibraryPanel = import("./panel.js").Panel & {
  externalApplying?: boolean;
};
