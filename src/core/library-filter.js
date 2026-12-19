import { compareText, folderCatalog, folderPaths, normalize, searchTerms } from "./library-folders.js";

const facetFields = {
  character: ["character", "characters", "characterName"],
  skin: ["skin", "skins", "skinName"],
  type: ["themeType", "type"],
};
const tagFacets = {
  character: ["character", "캐릭터", "キャラクター", "角色"],
  skin: ["skin", "스킨", "スキン", "皮肤"],
  type: ["type", "theme type", "유형", "타입", "種類", "类型"],
};

const facets = Object.keys(facetFields);
const metadataFields = Object.values(facetFields).flat();
const hasFacets = source => source && metadataFields.some(field => source[field] != null);
const facetByTag = new Map(facets.flatMap(key => tagFacets[key].map(tag => [tag, key])));

function collect(set, value, trim) {
  if (Array.isArray(value)) {
    for (const text of value)
      if (typeof text === "string" && text.trim()) set.add(trim ? text.trim() : text);
  } else if (typeof value === "string" && value.trim()) set.add(trim ? value.trim() : value);
}

// Use only explicit metadata, including localized facet tags. Never infer from filenames.
export function libraryLabels(entry = {}, metadata = {}) {
  const sources = [entry, entry.metadata, metadata];
  const tags = new Set();
  const values = { character: new Set(), skin: new Set(), type: new Set() };
  for (const source of sources) {
    if (!source) continue;
    collect(tags, source.tags, false);
    for (const key of facets)
      for (const field of facetFields[key]) collect(values[key], source[field], true);
  }
  for (const tag of tags) {
    const match = /^([^:：]+)[:：]\s*(.+)$/u.exec(tag);
    const key = match && facetByTag.get(normalize(match[1]));
    if (key) values[key].add(match[2].trim());
  }
  return { tags: [...tags], character: [...values.character], skin: [...values.skin], type: [...values.type] };
}

// Build lazily on the first gallery open. A new summary replaces the entire
// index, so searches never retain stale labels, counts, or folder assignments.
export function libraryIndex(themes, organization = {}) {
  const folders = folderCatalog(themes, organization);
  const labels = new Map();
  // Entries with the same explicit tags often share identical filter data.
  // Intern just during construction. No duplicate arrays or key table survive.
  const shared = new Map();
  const available = { tags: new Set(), character: new Set(), skin: new Set(), type: new Set() };
  for (const id of Object.keys(themes)) {
    const entry = themes[id];
    // Host summaries usually only carry an ordered list of tags. Share the
    // parsed result before allocating any sets. Rich metadata takes the full path.
    const metadata = organization.themes?.[id];
    const tags = metadata?.tags ?? [];
    const key = !entry.metadata && !entry.tags && !hasFacets(entry) && !hasFacets(metadata)
      && Array.isArray(tags) && tags.every(tag => typeof tag === "string") ? JSON.stringify(tags) : null;
    if (key && shared.has(key)) {
      labels.set(id, shared.get(key));
      continue;
    }
    const values = libraryLabels(entry, metadata);
    if (key && shared.size < 512) shared.set(key, values);
    labels.set(id, values);
    for (const key in available)
      for (const value of values[key]) available[key].add(value);
  }
  const facets = Object.fromEntries(Object.entries(available).map(([k, v]) => [k, [...v].sort(compareText)]));
  return { folders, labels, facets, search: new WeakMap() };
}

export function libraryFacets(themes, organization) {
  return libraryIndex(themes, organization).facets;
}

export function filterLibrary(themes, organization = {}, filters = {}, index) {
  const words = searchTerms(filters.query);
  const fields = facets.filter(key => filters[key]);
  if (!words.length && !fields.length && !filters.tag && !filters.group && !filters.favorites)
    return index ? Array.from(index.labels.keys(), id => [id, themes[id]]) : Object.entries(themes);
  index ??= libraryIndex(themes, organization);
  const { labels, folders, search } = index;
  const result = [];
  next: for (const [id, values] of labels) {
    const { favorite, groupId } = organization.themes?.[id] || {};
    if (filters.favorites && !favorite) continue;
    if (filters.group && !(filters.group === "ungrouped" ? !groupId :
        filters.groupIds ? filters.groupIds.has(groupId) : groupId === filters.group)) continue;
    if (filters.tag && !values.tags.includes(filters.tag)) continue;
    for (const key of fields) if (!values[key].includes(filters[key])) continue next;
    const entry = themes[id];
    if (!words.length) {
      result.push([id, entry]);
      continue;
    }
    const path = folders.names.get(groupId) || "";
    // Normalize shared tags once. Compare individual fields so a phrase can
    // never match across a boundary, even if the input contains a null byte.
    let tags = search.get(values);
    if (!tags) {
      tags = [...values.tags, ...values.character, ...values.skin, ...values.type].map(normalize);
      search.set(values, tags);
    }
    let name, description;
    for (const word of words) {
      if (path.includes(word) || tags.some(tag => tag.includes(word))) continue;
      if (typeof entry.name === "string" && (name ??= normalize(entry.name)).includes(word)) continue;
      if (typeof entry.description === "string" && (description ??= normalize(entry.description)).includes(word)) continue;
      continue next;
    }
    result.push([id, entry]);
  }
  return result;
}

// Resolve collation once per folder snapshot, including equal display paths.
// Ties are still decided by theme names, with the original id as the final key.
const folderOrders = new WeakMap();
function folderOrder(paths) {
  if (folderOrders.has(paths)) return folderOrders.get(paths);
  const keys = Object.keys(paths).map(id => [id, paths[id].join(" / ")]);
  keys.sort((a, b) => compareText(a[1], b[1]));
  const ranks = new Map();
  let last = "", rank = 0;
  for (const [id, name] of keys) {
    if (compareText(name, last)) rank++;
    ranks.set(id, rank);
    last = name;
  }
  folderOrders.set(paths, ranks);
  return ranks;
}

export function sortLibrary(entries, organization = {}, sort = "library", folders) {
  if (sort === "library") return entries;
  const groups = organization.themes || {};
  const ranks = sort === "group" && folderOrder(folders?.paths ?? folderPaths(organization.groups, organization.groupParents));
  const rank = id => ranks.get(groups[id]?.groupId) || 0;
  return [...entries].sort(([a, left], [b, right]) => {
    const order = sort === "favorites" ? Number(!!groups[b]?.favorite) - Number(!!groups[a]?.favorite)
      : sort === "group" ? rank(a) - rank(b) : 0;
    if (order) return order;
    const byName = compareText(String(left.name), String(right.name)) || compareText(a, b);
    return sort === "name-desc" ? -byName : byName;
  });
}
