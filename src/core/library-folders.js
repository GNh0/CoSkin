export const compareText = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
export const normalize = value => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase();
export const searchTerms = query => Array.from(normalize(query).matchAll(/"([^"]+)"|(\S+)/gu), m => m[1] || m[2]);

// Older libraries have only groups:{id:name}. Missing or broken parents
// remain browsable as roots; the host validates writes and prevents cycles.
export function folderIndex(groups = {}, parents = {}) {
  const ids = Object.keys(groups);
  const safeParents = Object.create(null);
  const children = new Map([[null, []]]);
  for (const id of ids) {
    const parent = parents[id];
    safeParents[id] = parent && parent !== id && Object.hasOwn(groups, parent) ? parent : null;
    children.set(id, []);
  }
  // Each parent chain is checked once. Break only the edge that closes a cycle.
  const done = new Set();
  for (const id of ids) {
    const path = new Set();
    for (let key = id; key && !done.has(key); key = safeParents[key]) {
      path.add(key);
      if (path.has(safeParents[key])) safeParents[key] = null;
    }
    for (const key of path) done.add(key);
    children.get(safeParents[id]).push(id);
  }
  for (const ids of children.values())
    ids.sort((a, b) => compareText(groups[a], groups[b]) || compareText(a, b));
  return { parents: safeParents, children };
}

export function folderDescendants(
  groups,
  parents,
  id,
  index = folderIndex(groups, parents),
) {
  const { children } = index;
  const result = new Set();
  const visit = (key) => {
    if (!children.has(key) || result.has(key)) return;
    result.add(key);
    for (const child of children.get(key)) visit(child);
  };
  visit(id);
  return result;
}

export function folderPath(groups, parents, id) {
  return folderPaths(groups, parents)[id] || [];
}

export function folderPaths(groups = {}, parents = {}, index = folderIndex(groups, parents)) {
  const paths = Object.create(null);
  const path = (id) => {
    if (paths[id]) return paths[id];
    const parent = index.parents[id];
    paths[id] = parent ? path(parent).concat([groups[id]]) : [groups[id]];
    return paths[id];
  };
  for (const id of Object.keys(groups)) path(id);
  return paths;
}

function uniquePaths(paths, exclude) {
  const counts = new Map();
  const labels = new Map();
  for (const [id, path] of Object.entries(paths)) {
    if (exclude?.has(id)) continue;
    const label = path.join(" / ");
    labels.set(id, label);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  for (const [id, label] of labels)
    if (counts.get(label) > 1) labels.set(id, label + " · " + id.slice(0, 8));
  return labels;
}

export function folderOptions(groups = {}, parents = {}, exclude) {
  return [...uniquePaths(folderPaths(groups, parents), exclude)]
    .sort(([a, x], [b, y]) => compareText(x, y) || compareText(a, b));
}

// All folder views refer to the same host snapshot. A tree does not need the
// sorted option list used by the picker.
export function folderCatalog(themes, organization) {
  const { groups = {}, groupParents = {} } = organization;
  const index = folderIndex(groups, groupParents);
  const paths = folderPaths(groups, groupParents, index);
  const names = new Map(), duplicates = new Set(), seen = new Set();
  for (const [id, path] of Object.entries(paths)) {
    const key = normalize(path.join(" / "));
    names.set(id, key);
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return { ...index, paths, names, duplicates, counts: folderCounts(themes, organization, index),
    options: uniquePaths(paths) };
}

export function folderRows(groups = {}, parents = {}, expanded = new Set(), query = "",
  index = folderIndex(groups, parents)) {
  const normalized = normalize(query);
  let visible;
  if (normalized) {
    visible = new Set();
    for (const [id, label] of Object.entries(groups)) {
      if (!normalize(label).includes(normalized))
        continue;
      for (let key = id; key && !visible.has(key); key = index.parents[key]) visible.add(key);
    }
  }
  const rows = [];
  const visit = (id, depth) => {
    if (visible && !visible.has(id)) return;
    rows.push({
      id,
      name: groups[id],
      depth,
      parentId: index.parents[id],
      children: index.children.get(id).length,
      expanded: !!visible || expanded.has(id),
    });
    if (visible || expanded.has(id))
      for (const child of index.children.get(id)) visit(child, depth + 1);
  };
  for (const id of index.children.get(null)) visit(id, 0);
  return rows;
}

export function folderCounts(themes, organization = {}, index = folderIndex(organization.groups, organization.groupParents)) {
  const counts = {
    total: Object.keys(themes).length,
    ungrouped: 0,
    groups: Object.create(null),
    subtree: Object.create(null),
  };
  for (const id of Object.keys(organization.groups || {}))
    counts.groups[id] = 0;
  for (const id of Object.keys(themes)) {
    const group = organization.themes?.[id]?.groupId;
    if (group && Object.hasOwn(counts.groups, group)) counts.groups[group]++;
    else counts.ungrouped++;
  }
  const sum = (id) => {
    const total =
      counts.groups[id] +
      index.children.get(id).reduce((total, child) => total + sum(child), 0);
    counts.subtree[id] = total;
    return total;
  };
  for (const id of index.children.get(null)) sum(id);
  return counts;
}
