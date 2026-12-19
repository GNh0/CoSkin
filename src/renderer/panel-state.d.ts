import type { ThemeDocument, StateName, LayerName } from "../core/contracts.ts";
import type { ExplorerFrame } from "../core/library-explorer.js";
import type { BackgroundExportFormState } from "./background-export.js";
import type { DraftRecord, EditorDraftSession } from "./editor-draft-session.js";
import type { PickerState } from "./library-types.js";

type DetailDraft = { id: string | null, values: any, save: (values: any) => unknown };

interface EditorState {
  doc: ThemeDocument;
  baseRevision: number;
  profile: string;
  target?: string;
  targetItem?: string | null;
  pickedItem?: string | null;
  state?: StateName;
  selectedLayer?: LayerName | null;
  activeSection?: string;
  effectEvent?: string;
  effectCategory?: string;
  effectDelete?: string | null;
  effectConflict?: any;
}

interface PageState {
  dirty?: boolean;
  busy?: boolean;
  externalApplying?: boolean;
  drafts?: EditorDraftSession;
  recoverableDrafts?: DraftRecord[];
  toast?: HTMLElement;
  noticeTimer?: ReturnType<typeof setTimeout>;
  pendingNavigation?: HTMLElement | null;
  pageCleanup?: (() => void) | null;
  deleteConfirm?: string | null;
  metadataMode?: string | null;
}

interface SettingsState {
  settingsOpen?: boolean;
  settingsTab?: string;
  runtimeSettings?: Record<string, any>;
  runtimeSettingsDraft?: Record<string, any> | null;
  updateStatus?: { status: string, version?: string };
  updateRequesting?: boolean;
}

interface DownloadState {
  downloadsOpen?: boolean;
  backgroundExportOpen?: boolean;
  backgroundExports?: Map<string, BackgroundExportFormState>;
  downloadsOffset?: number;
}

interface DetailState {
  detailMoreOpen?: boolean;
  detailNavigation?: { ids: string[]; pages: number[] };
  detailNavigationPending?: { from: string | null, id: string } | null;
  detailDrafts?: Map<string, DetailDraft>;
}

interface LibraryState {
  libraryScrollTop?: number;
  filter?: string;
  favoriteFilter?: boolean;
  tagFilter?: string;
  characterFilter?: string;
  skinFilter?: string;
  typeFilter?: string;
  groupFilter?: string | null;
  explorerBack?: ExplorerFrame[];
  explorerForward?: ExplorerFrame[];
  explorerLocations?: Map<string, ExplorerFrame>;
  librarySort?: string;
  page?: number;
  libraryPageSize?: number;
  libraryFocus?: string | null;
  searchTimer?: ReturnType<typeof setTimeout>;
  libraryView?: string;
  libraryDisplay?: string;
  folderIncludeChildren?: boolean;
  explorerExpanded?: Set<string>;
  explorerSidebarOpen?: boolean;
  explorerSelectedFolder?: string | null;
  librarySelection?: Set<string>;
  librarySelectionMode?: boolean;
  libraryPickers?: Record<string, PickerState>;
  libraryOptionsOpen?: boolean;
  libraryFiltersOpen?: boolean;
  libraryViewOptionsOpen?: boolean;
  libraryDialogReturnFocus?: string | null;
  libraryDrag?: { version: number, kind: string, token: string, ids: string[] } | null;
  requestPromptOpen?: boolean;
  requestPromptDraft?: string;
}

interface FolderState {
  folderExpanded?: Set<string>;
  folderTreeFocused?: string | null;
  folderTreeLocation?: string;
  folderTreeQuery?: string;
  folderTreeScrollTop?: number;
  manageGroups?: boolean;
  groupManagerCreate?: boolean;
  groupManagerSelected?: string | null;
  groupManagerPage?: number;
  groupManagerQuery?: string;
  groupDelete?: string | null;
  groupCreateParent?: string;
  groupCreateDraft?: string;
  groupCreatePicker?: PickerState;
  groupNameDrafts?: Record<string, string>;
  groupParentDrafts?: Record<string, string>;
  groupParentPickers?: Record<string, PickerState>;
}

interface BatchState {
  batchOrganizationOpen?: boolean;
  batchProgress?: { count: number, total: number } | null;
  batchGroup?: string;
  batchGroupPicker?: PickerState;
  batchTagsDraft?: string;
}

// Page modules populate these fields on demand. Only the editor reads doc and baseRevision.
declare module "./panel.js" {
  interface Panel extends EditorState, PageState, SettingsState, DownloadState, DetailState, LibraryState, FolderState, BatchState {}
}
