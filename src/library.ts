import type { Card } from "./cards";
import { COLLECTION_ROOT_ID, type Doc } from "./data";

/**
 * The library is one navigable tree of documents and cards. Both documents
 * and cards may contain either kind of item; the collection root is a virtual
 * container above them.
 *
 * Navigation is intentionally separate from provenance:
 * - `parentId` is where an item is filed.
 * - Documents may still carry extraction provenance through `source`.
 * - Cards carry only an optional plain source label for context, not a link.
 *
 * Older data predates `parentId`, so extraction children fall back to their
 * source document when no explicit parent exists. `COLLECTION_ROOT_ID` is a
 * sentinel that pins an item to the collection root and suppresses that
 * legacy source fallback.
 */
export interface LibraryCollectionNode {
  kind: "collection";
  key: string;
  id: string;
  name: string;
  depth: number;
  children: LibraryNode[];
}

export interface LibraryDocumentNode {
  kind: "document";
  key: string;
  id: string;
  doc: Doc;
  depth: number;
  children: LibraryNode[];
}

export interface LibraryCardNode {
  kind: "card";
  key: string;
  id: string;
  card: Card;
  depth: number;
  children: LibraryNode[];
}

export type LibraryNode =
  | LibraryCollectionNode
  | LibraryDocumentNode
  | LibraryCardNode;

type ItemKind = "document" | "card";

function cleanId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function itemKey(kind: ItemKind, id: string): string {
  return `${kind}:${id}`;
}

function parentKey(
  parentId: string | null,
  typeById: ReadonlyMap<string, ItemKind>,
): string | null {
  if (!parentId) return null;
  const kind = typeById.get(parentId);
  return kind ? itemKey(kind, parentId) : null;
}

function documentParentId(doc: Doc, typeById: ReadonlyMap<string, ItemKind>): string | null {
  const explicit = cleanId(doc.parentId);
  if (explicit === COLLECTION_ROOT_ID) return null;
  if (explicit && explicit !== doc.id && typeById.has(explicit)) return explicit;

  const source = cleanId(doc.source?.id);
  if (source && source !== doc.id && typeById.has(source)) return source;

  return null;
}

function cardParentId(card: Card, typeById: ReadonlyMap<string, ItemKind>): string | null {
  const explicit = cleanId(card.parentId);
  if (!explicit || explicit === COLLECTION_ROOT_ID || explicit === card.id) return null;
  return typeById.has(explicit) ? explicit : null;
}

function nodeMatches(node: LibraryNode, needle: string): boolean {
  if (node.kind === "collection") {
    return node.name.toLowerCase().includes(needle);
  }
  if (node.kind === "card") {
    return [node.card.question, node.card.answer, node.card.sourceLabel ?? ""]
      .join("\n")
      .toLowerCase()
      .includes(needle);
  }

  return [node.doc.title, node.doc.kind, node.doc.content]
    .join("\n")
    .toLowerCase()
    .includes(needle);
}

export function buildLibraryTree(docs: Doc[], cards: Card[]): LibraryNode[] {
  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const typeById = new Map<string, ItemKind>();

  for (const doc of docs) {
    if (!typeById.has(doc.id)) typeById.set(doc.id, "document");
  }
  for (const card of cards) {
    if (!typeById.has(card.id)) typeById.set(card.id, "card");
  }

  const docChildren = new Map<string, Doc[]>();
  const cardChildren = new Map<string, Card[]>();
  const rootDocs: Doc[] = [];
  const rootCards: Card[] = [];

  const collect = <T>(
    item: T,
    parentId: string | null,
    target: Map<string, T[]>,
    roots: T[],
  ) => {
    const key = parentKey(parentId, typeById);
    if (!key) {
      roots.push(item);
      return;
    }
    const siblings = target.get(key) ?? [];
    siblings.push(item);
    target.set(key, siblings);
  };

  for (const doc of docs) {
    collect(doc, documentParentId(doc, typeById), docChildren, rootDocs);
  }
  for (const card of cards) {
    collect(card, cardParentId(card, typeById), cardChildren, rootCards);
  }

  const seen = new Set<string>();

  const makeNode = (
    kind: ItemKind,
    id: string,
    depth: number,
    lineage: ReadonlySet<string>,
  ): LibraryNode | null => {
    const key = itemKey(kind, id);
    if (seen.has(key) || lineage.has(key)) return null;

    const doc = kind === "document" ? docById.get(id) : null;
    const card = kind === "card" ? cardById.get(id) : null;
    if (!doc && !card) return null;
    seen.add(key);

    const node: LibraryDocumentNode | LibraryCardNode = doc
      ? {
          kind: "document",
          key,
          id,
          doc,
          depth,
          children: [],
        }
      : {
          kind: "card",
          key,
          id,
          card: card as Card,
          depth,
          children: [],
        };

    const nextLineage = new Set(lineage).add(key);
    for (const child of docChildren.get(key) ?? []) {
      const childNode = makeNode("document", child.id, depth + 1, nextLineage);
      if (childNode) node.children.push(childNode);
    }
    for (const child of cardChildren.get(key) ?? []) {
      const childNode = makeNode("card", child.id, depth + 1, nextLineage);
      if (childNode) node.children.push(childNode);
    }

    return node;
  };

  const roots: LibraryNode[] = [];
  for (const doc of rootDocs) {
    const node = makeNode("document", doc.id, 0, new Set());
    if (node) roots.push(node);
  }
  for (const card of rootCards) {
    const node = makeNode("card", card.id, 0, new Set());
    if (node) roots.push(node);
  }

  // A cycle has no root. Visit each unvisited item as a root so a bad parent
  // relationship can never make an item disappear from navigation.
  for (const doc of docs) {
    if (seen.has(itemKey("document", doc.id))) continue;
    const node = makeNode("document", doc.id, 0, new Set());
    if (node) roots.push(node);
  }
  for (const card of cards) {
    if (seen.has(itemKey("card", card.id))) continue;
    const node = makeNode("card", card.id, 0, new Set());
    if (node) roots.push(node);
  }

  return roots;
}

function withDepth(node: LibraryNode, depth: number): LibraryNode {
  return {
    ...node,
    depth,
    children: node.children.map((child) => withDepth(child, depth + 1)),
  };
}

/** Wrap the existing roots in the named, virtual collection node. */
export function buildCollectionTree(
  docs: Doc[],
  cards: Card[],
  name: string,
): LibraryCollectionNode {
  const collectionName = name.trim() || "Untitled collection";
  return {
    kind: "collection",
    key: "collection",
    id: COLLECTION_ROOT_ID,
    name: collectionName,
    depth: 0,
    children: buildLibraryTree(docs, cards).map((node) => withDepth(node, 1)),
  };
}

export function flattenLibraryTree(
  nodes: LibraryNode[],
  collapsed: ReadonlySet<string>,
  forceExpanded = false,
): LibraryNode[] {
  const result: LibraryNode[] = [];
  const visit = (list: LibraryNode[]) => {
    for (const node of list) {
      result.push(node);
      const collapseKey = node.kind === "collection" ? COLLECTION_ROOT_ID : node.id;
      if (node.children.length > 0 && (forceExpanded || !collapsed.has(collapseKey))) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return result;
}

export function filterLibraryTree(nodes: LibraryNode[], query: string): LibraryNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;

  const filterNode = (node: LibraryNode): LibraryNode | null => {
    const children = node.children
      .map(filterNode)
      .filter((child): child is LibraryNode => child !== null);
    const keep = nodeMatches(node, needle) || children.length > 0;
    if (!keep) return null;

    return { ...node, children };
  };

  return nodes.map(filterNode).filter((node): node is LibraryNode => node !== null);
}

/**
 * Return the navigation ancestors of an item, nearest last. Cards may be
 * ancestors now, so the traversal follows mixed document/card parents and
 * stops at the collection root sentinel.
 */
export function documentAncestorIds(
  docs: Doc[],
  id: string,
  cards: Card[] = [],
): string[] {
  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const typeById = new Map<string, ItemKind>();
  for (const doc of docs) if (!typeById.has(doc.id)) typeById.set(doc.id, "document");
  for (const card of cards) if (!typeById.has(card.id)) typeById.set(card.id, "card");

  const result: string[] = [];
  const seen = new Set<string>();
  let currentId: string | null = id;

  while (currentId) {
    if (seen.has(currentId)) break;
    seen.add(currentId);
    const currentDoc: Doc | undefined = docById.get(currentId);
    const currentCard: Card | undefined = currentDoc
      ? undefined
      : cardById.get(currentId);
    const parentId: string | null = currentDoc
      ? documentParentId(currentDoc, typeById)
      : currentCard
        ? cardParentId(currentCard, typeById)
        : null;
    if (!parentId) break;
    result.unshift(parentId);
    currentId = parentId;
  }

  return result;
}
