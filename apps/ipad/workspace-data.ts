import { useEffect, useMemo, useState } from "react";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import type { WorkspaceSortKey } from "@/lib/workspace-view-preferences";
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
  cloudOnly?: boolean;
  node?: CatalogNode;
  /** Open-only handles outside the displayed folder are never used for drag or file changes. */
  lookup?: boolean;
}

const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("ja");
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

/** Only actual visits count. Modifying a note on another device must not move it into Recents. */
export function libraryItems(items: Item[], query: string, sortKey: WorkspaceSortKey) {
  const terms = normalize(query.trim()).split(/\s+/);
  const matches = items.filter(item => {
    const text = normalize(item.name + " " + (item.location ?? ""));
    return terms.every(term => text.includes(term));
  });
  const recent = items.filter(item => !item.folder && item.opened).sort((a,b) => b.opened! - a.opened!);
  return { matches: sorted(matches, sortKey), recent };
}

export function useWorkspaceData(data: Listing, shared: Shared | undefined, query: string, sortKey: WorkspaceSortKey) {
  const { client, nodes, refresh } = shared ?? {};
  const [index, setIndex] = useState<{ root: string; complete: boolean; items: Item[] }>();
  const [cache, setCache] = useState<{ client: Shared["client"]; previews: Record<string, Preview> }>();
  const search = !!query.trim();
  const root = data.root;
  const complete = index?.root === root && index.complete;
  useEffect(() => {
    if (complete) return;
    let current = true;
    void callNative<Item[]>("libraryIndex", { root, search }).then(items => {
      if (current) setIndex({ root, complete: search, items: (items ?? []).map(item => ({ ...item, lookup: true })) });
    }, () => {});
    return () => { current = false; };
  }, [root, search, complete]);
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
  return useMemo(() => {
    const here = [data.local ? "このiPad内" : data.chosen, ...data.path.map(f => f.name)].join(" / ");
    const current = data.items.map(item => ({ ...item, location: here }));
    const others = index?.root === root ? index.items : [];
    return { ...libraryItems([...current, ...others, ...files], query, sortKey), files: sorted([...files], sortKey) };
  }, [data, files, index, query, root, sortKey]);
}
