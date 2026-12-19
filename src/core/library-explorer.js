import { folderCatalog, searchTerms } from "./library-folders.js";

// Folders and files share one result list and one page budget. Building this
// model never changes the library or infers a character from a theme name.
export function explorerContents(themes, organization, options = {}, index = folderCatalog(themes, organization)) {
  const groups = organization.groups || {};
  const { counts, names, paths, duplicates } = index;
  const location =
    options.location === "all" || options.location === "ungrouped"
      ? options.location
      : Object.hasOwn(groups, options.location)
        ? options.location
        : "";
  const entries = options.entries || Object.entries(themes);
  const byFolder = new Map();
  const matching = new Set();
  const reveal = id => {
    for (let key = id; key && !matching.has(key); key = index.parents[key]) matching.add(key);
  };
  if (location !== "all") {
    for (const entry of entries) {
      const assigned = organization.themes?.[entry[0]]?.groupId;
      const group = Object.hasOwn(groups, assigned) ? assigned : null;
      if (!byFolder.has(group)) byFolder.set(group, []);
      byFolder.get(group).push(entry);
      if (options.filtered) reveal(group);
    }
    // Matching empty folders must still expose their ancestor path.
    const words = searchTerms(options.query);
    if (!options.faceted && words.length)
      for (const [id, name] of names)
        if (words.every(word => name.includes(word))) reveal(id);
  }
  const visibleFolder = (id) => !options.filtered || matching.has(id);
  const items = [];
  const listed = [];
  const pushThemes = (folder, depth, source = byFolder.get(folder) || []) => {
    for (const pair of source) {
      const [id, entry] = pair;
      const groupId = location === "all" ? organization.themes?.[id]?.groupId : folder;
      items.push({ kind: "theme", id, entry, depth, groupId });
      listed.push(pair);
    }
  };
  const tree = options.view === "tree";
  const autoExpand = !!options.filtered || !!options.includeChildren;
  const visit = (id, depth) => {
    if (!visibleFolder(id)) return;
    const children = index.children.get(id);
    const hasContents = children.length > 0 || counts.groups[id] > 0;
    const expanded = hasContents && (autoExpand || !!options.expanded?.has(id));
    items.push({
      kind: "folder",
      id,
      name:
        groups[id] +
        (duplicates.has(names.get(id))
          ? " · " + id.slice(0, 8)
          : ""),
      depth,
      path: paths[id],
      parentId: index.parents[id],
      folders: children.length,
      direct: counts.groups[id],
      total: counts.subtree[id],
      hasContents,
      expanded,
      autoExpanded: autoExpand,
    });
    if (tree && expanded) {
      for (const child of children) visit(child, depth + 1);
      pushThemes(id, depth + 1);
    }
  };
  if (location === "all") {
    pushThemes(null, 0, entries);
  } else if (location === "ungrouped") {
    pushThemes(null, 0);
  } else {
    for (const child of index.children.get(location || null)) visit(child, 0);
    pushThemes(location || null, 0);
    if (!tree && location && options.includeChildren) {
      const visitFiles = (id) => {
        pushThemes(id, 0);
        for (const child of index.children.get(id)) visitFiles(child);
      };
      for (const child of index.children.get(location)) visitFiles(child);
    }
  }
  return { location, items, index, counts, themes: listed, folders: items.length - listed.length };
}

const historyFields = [
  "groupFilter",
  "page",
  "filter",
  "favoriteFilter",
  "tagFilter",
  "characterFilter",
  "skinFilter",
  "typeFilter",
  "librarySort",
  "libraryPageSize",
  "folderIncludeChildren",
];
const frame = (panel) => ({
  ...Object.fromEntries(historyFields.map((key) => [key, panel[key]])),
  scrollTop: panel.shadow?.querySelector("section")?.scrollTop || 0,
});
const signature = (value) =>
  JSON.stringify(
    historyFields
      .filter((key) => !["groupFilter", "page"].includes(key))
      .map((key) => value[key]),
  );

export function navigateExplorer(panel, location, focus = "explorer-path") {
  location ||= "";
  if ((panel.groupFilter || "") === location) return;
  const current = frame(panel);
  panel.explorerBack ??= [];
  panel.explorerForward = [];
  panel.explorerBack.push(current);
  if (panel.explorerBack.length > 100) panel.explorerBack.shift();
  panel.explorerLocations ??= new Map();
  panel.explorerLocations.set(panel.groupFilter || "", current);
  const remembered = panel.explorerLocations.get(location);
  panel.groupFilter = location;
  const restore = remembered && signature(remembered) === signature(current);
  panel.page = restore ? remembered.page || 0 : 0;
  panel.libraryScrollTop = restore ? remembered.scrollTop : 0;
  panel.libraryFocus = focus;
  panel.explorerSelectedFolder = null;
  panel.render();
}

export function traverseExplorer(panel, direction) {
  const from =
    direction === "back" ? panel.explorerBack : panel.explorerForward;
  if (!from?.length) return;
  const to = direction === "back" ? "explorerForward" : "explorerBack";
  const current = frame(panel);
  panel.explorerLocations ??= new Map();
  panel.explorerLocations.set(panel.groupFilter || "", current);
  (panel[to] ??= []).push(current);
  const saved = from.pop();
  for (const key of historyFields) panel[key] = saved[key];
  panel.libraryScrollTop = saved.scrollTop;
  panel.libraryFocus = "explorer-path";
  panel.explorerSelectedFolder = null;
  panel.render();
}
