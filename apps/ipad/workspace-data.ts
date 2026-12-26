import { useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useWorkspaceBodySearch } from "@/components/workspace/use-workspace-body-search";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { matchesSearchTerms, searchTerms } from "@/lib/workspace-body-search";
import type { WorkspaceBodySearchExcerpt } from "@/lib/workspace-body-search-contract";
import type { WorkspaceSortKey } from "@/lib/workspace-view-preferences";
import { bodySearch, type SearchedFile } from "./body-search";
import type { Listing } from "./Workspace";
import { callNative } from "./shared/native";
import type { Shared } from "./shared/useShared";

interface Preview { cover?: string; opened?: number }
export interface Item extends Preview {
  id: string;
  name: string;
  modified: number;
  folder: boolean;
  location?: string;
  active?: boolean;
  starred?: boolean;
  /** It is still in the cloud: what is in it is not looked through, and it is not fetched for that. */
  cloudOnly?: boolean;
  /** The name of its words in the index of the search. A shared material has its shared id. */
  body?: string;
  /** Open on a screen here, in front or behind. */
  open?: boolean;
  /** Where the words were found in it, when they are not in its name. */
  excerpt?: WorkspaceBodySearchExcerpt;
  node?: CatalogNode;
  /** Open-only handles outside the displayed folder are never used for drag or file changes. */
  lookup?: boolean;
}

export const bodyOf = (item: Item) => item.node?.sharedDocumentId ?? item.body ?? "";
const nameOf = (item: Item) => item.name + " " + (item.location ?? "");
const names = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
export function sorted<T extends Pick<Item, "folder" | "name" | "modified">>(items: T[], sortKey: WorkspaceSortKey) {
  return items.sort((a,b) => Number(b.folder) - Number(a.folder)
    || (sortKey === "updatedAt" ? b.modified - a.modified : 0) || names.compare(a.name,b.name));
}

export function sharedItems(nodes: CatalogNode[], previews: Record<string, Preview>): Item[] {
  const parents = new Map(nodes.map(node => [node.id, node]));
  return nodes.flatMap(node => {
    if (node.kind !== "document" || !node.sharedDocumentId || !node.capabilities.read || node.state !== "active") return [];
    const path: string[] = [], seen = new Set([node.id]);
    let parent = node.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const item = parents.get(parent);
      if (!item) break;
      path.unshift(item.name);
      parent = item.parentId;
    }
    const preview = previews[node.sharedDocumentId];
    return [{ id: node.id, node, name: node.name, folder: false, location: path.join(" / "),
      modified: Date.parse(node.updatedAt ?? "") || 0, cover: preview?.cover, opened: preview?.opened }];
  });
}

type Hits = ReadonlyMap<string, WorkspaceBodySearchExcerpt>;
/**
 * `matches`: as on the desktop, those with the words in their names come before those which have them only inside (`hits`).
 * `recent`: only actual visits count. Modifying a note on another device must not move it into Recents.
 */
export function libraryItems(items: Item[], query: string, sortKey: WorkspaceSortKey, hits: Hits = new Map()) {
  const terms = searchTerms(query);
  const named = items.filter(item => matchesSearchTerms(nameOf(item), terms)), known = new Set(named);
  const inside = items.flatMap(item => {
    const excerpt = known.has(item) ? undefined : hits.get(bodyOf(item));
    return excerpt ? [{ ...item, excerpt }] : [];
  });
  const recent = items.filter(item => !item.folder && item.opened).sort((a,b) => b.opened! - a.opened!);
  return { matches: [...sorted(named, sortKey), ...sorted(inside, sortKey)], recent };
}

/** What of an item is looked through besides its name. */
function searched(item: Item, open = item.open): SearchedFile[] {
  const fileId = bodyOf(item);
  return item.folder || item.cloudOnly || !fileId ? [] : [{ fileId, title: nameOf(item), documentPath: item.id, stamp: String(item.modified),
    shared: !!item.node, open: !!open, updatedAt: new Date(item.modified).toISOString() }];
}

/** The items of the folder which is shown, as those found elsewhere are: with the way to them. */
function itemsHere(data: Listing): Item[] {
  const location = [data.local ? "このiPad内" : data.chosen, ...data.path.map(folder => folder.name)].join(" / ");
  return data.items.map(item => ({ ...item, location }));
}

/** `warm`: the field of the search is in use, though nothing is in it yet. */
export function useWorkspaceData(data: Listing, shared: Shared | undefined, query: string, sortKey: WorkspaceSortKey, warm = false) {
  const { client, nodes, refresh, materials } = shared ?? {};
  /** `here`: what the listing showed when the rest was looked up. */
  const [index, setIndex] = useState<{ root: string; complete: boolean; here: Item[]; items: Item[] }>();
  const [cache, setCache] = useState<{ client: Shared["client"]; previews: Record<string, Preview> }>();
  const needle = !!query.trim(), search = needle || warm;
  const root = data.root;
  const complete = index?.root === root && index.complete;
  useEffect(() => {
    if (complete) return;
    let current = true;
    void callNative<Item[]>("libraryIndex", { root: data.root, search }).catch(() => []).then(items => {
      if (current) setIndex({ root: data.root, complete: search, here: itemsHere(data), items: (items ?? []).map(item => ({ ...item, lookup: true })) });
    });
    return () => { current = false; };
  }, [data, search, complete]);
  useEffect(() => {
    if (client) void refresh?.();
  }, [client, refresh]);
  useEffect(() => {
    if (!client || !nodes) return;
    const ids = nodes.flatMap(node => node.state === "active" && node.capabilities.read && node.sharedDocumentId ? [node.sharedDocumentId] : []);
    let current = true;
    void callNative<Record<string, Preview>>("sharedPreviews", { actorId: client.user.actorId, ids }).then(previews => {
      if (current) setCache({ client, previews: previews ?? {} });
    }, () => {});
    return () => { current = false; };
  }, [client, nodes, root]);
  const files = useMemo(() => sharedItems(nodes ?? [], cache && cache.client === client ? cache.previews : {}), [client, nodes, cache]);
  // All of the notes have to be known first. While a new listing is looked up, the search goes on in the last one.
  const open = useMemo(() => {
    if (!index?.complete) return null;
    const screen = (id: string) => materials?.find(material => material.id === id);
    return bodySearch.open({ account: client?.user.actorId ?? null,
      files: [...[...index.here, ...index.items].flatMap(item => searched(item)), ...files.flatMap(item => searched(item, !!screen(bodyOf(item))))],
      material: async id => screen(id)?.view.renderer.project() ?? client!.preview(id) });
  }, [index, files, client, materials]);
  // The results come in when there is time for them. What is still to be read goes down with them, and not before.
  const { hits, pending } = useWorkspaceBodySearch(query, { warm, open }), unread = useDeferredValue(useSyncExternalStore(bodySearch.watch, bodySearch.unread));
  const lists = useMemo(() => {
    const items = [...itemsHere(data), ...index?.root === root ? index.items : []];
    return { ...libraryItems([...items, ...files], query, sortKey, hits), files: sorted([...files], sortKey), away: items.filter(item => item.cloudOnly && !item.folder).length };
  }, [data, files, index, query, root, sortKey, hits]);
  /** More may come: not every note is known yet, or not all of them have been looked through. */
  const more = needle && (!complete || pending || unread === undefined || !!client && !nodes && !shared?.error);
  return { ...lists, pending: more,
    /** The words in the texts are all found. In so many notes and materials the handwriting is not read yet. */
    unread: needle && !more && unread || 0 };
}
