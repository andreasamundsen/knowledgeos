import type { Card } from "./cards";
import { documentLabel, type Doc } from "./data";

/**
 * The library is one navigable tree of documents and cards. Documents may
 * contain documents or cards; cards are always leaves.
 *
 * Navigation is intentionally separate from provenance:
 * - `parentId` is where an item is filed.
 * - `source` / `sourceId` is what the item was extracted or drafted from.
 *
 * Older data predates `parentId`, so extraction children and source-backed
 * cards fall back to their source document when no explicit parent exists.
 */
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

export type LibraryNode = LibraryDocumentNode | LibraryCardNode;

export interface LibraryBranchOption {
  id: string;
  label: string;
  path: string[];
  depth: number;
}

function cleanId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function documentParentId(doc: Doc, docIds: ReadonlySet<string>): string | null {
  const explicit = cleanId(doc.parentId);
  if (explicit && explicit !== doc.id && docIds.has(explicit)) return explicit;

  const source = cleanId(doc.source?.id);
  if (source && source !== doc.id && docIds.has(source)) return source;

  return null;
}

function cardParentId(card: Card, docIds: ReadonlySet<string>): string | null {
  const explicit = cleanId(card.parentId);
  if (explicit && docIds.has(explicit)) return explicit;

  const source = cleanId(card.sourceId);
  if (source && docIds.has(source)) return source;

  return null;
}

function documentLabelFor(doc: Doc): string {
  return documentLabel(doc.content, "Untitled");
}

function nodeMatches(node: LibraryNode, needle: string): boolean {
  if (node.kind === "card") {
    return [
      node.card.question,
      node.card.answer,
      node.card.sourceLabel ?? "",
      node.card.sourceQuote ?? "",
    ]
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
  const docIds = new Set(docById.keys());
  const docChildren = new Map<string, Doc[]>();
  const cardChildren = new Map<string, Card[]>();
  const rootDocs: Doc[] = [];
  const rootCards: Card[] = [];

  for (const doc of docs) {
    const parentId = documentParentId(doc, docIds);
    if (!parentId) {
      rootDocs.push(doc);
      continue;
    }
    const siblings = docChildren.get(parentId) ?? [];
    siblings.push(doc);
    docChildren.set(parentId, siblings);
  }

  for (const card of cards) {
    const parentId = cardParentId(card, docIds);
    if (!parentId) {
      rootCards.push(card);
      continue;
    }
    const siblings = cardChildren.get(parentId) ?? [];
    siblings.push(card);
    cardChildren.set(parentId, siblings);
  }

  const seenDocs = new Set<string>();
  const seenCards = new Set<string>();

  const makeCardNode = (card: Card, depth: number): LibraryCardNode => {
    seenCards.add(card.id);
    return {
      kind: "card",
      key: `card:${card.id}`,
      id: card.id,
      card,
      depth,
      children: [],
    };
  };

  const makeDocNode = (
    doc: Doc,
    depth: number,
    lineage: ReadonlySet<string>,
  ): LibraryDocumentNode | null => {
    if (seenDocs.has(doc.id) || lineage.has(doc.id)) return null;
    seenDocs.add(doc.id);

    const node: LibraryDocumentNode = {
      kind: "document",
      key: `doc:${doc.id}`,
      id: doc.id,
      doc,
      depth,
      children: [],
    };
    const nextLineage = new Set(lineage).add(doc.id);

    for (const child of docChildren.get(doc.id) ?? []) {
      const childNode = makeDocNode(child, depth + 1, nextLineage);
      if (childNode) node.children.push(childNode);
    }
    for (const card of cardChildren.get(doc.id) ?? []) {
      if (seenCards.has(card.id)) continue;
      node.children.push(makeCardNode(card, depth + 1));
    }

    return node;
  };

  const roots: LibraryNode[] = [];
  for (const doc of rootDocs) {
    const node = makeDocNode(doc, 0, new Set());
    if (node) roots.push(node);
  }

  // A cycle has no root. Visit each unvisited document as a root so a bad
  // parent relationship can never make a document disappear from navigation.
  for (const doc of docs) {
    if (seenDocs.has(doc.id)) continue;
    const node = makeDocNode(doc, 0, new Set());
    if (node) roots.push(node);
  }

  for (const card of rootCards) {
    if (seenCards.has(card.id)) continue;
    roots.push(makeCardNode(card, 0));
  }

  return roots;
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
      if (node.kind === "document" && (forceExpanded || !collapsed.has(node.id))) {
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
    const children = node.kind === "document"
      ? node.children
          .map(filterNode)
          .filter((child): child is LibraryNode => child !== null)
      : [];
    const keep = nodeMatches(node, needle) || children.length > 0;
    if (!keep) return null;

    return node.kind === "document"
      ? { ...node, children }
      : node;
  };

  return nodes.map(filterNode).filter((node): node is LibraryNode => node !== null);
}

export function buildLibraryBranchOptions(docs: Doc[]): LibraryBranchOption[] {
  const options: LibraryBranchOption[] = [];
  const visit = (nodes: LibraryNode[], ancestors: string[]) => {
    for (const node of nodes) {
      if (node.kind !== "document") continue;
      const label = documentLabelFor(node.doc);
      const path = [...ancestors, label];
      options.push({
        id: node.id,
        label,
        path,
        depth: node.depth,
      });
      visit(node.children, path);
    }
  };

  visit(buildLibraryTree(docs, []), []);
  return options;
}

/**
 * Return the document ancestors of a document, nearest last. This is used to
 * reveal a newly created child when its parent branch was collapsed.
 */
export function documentAncestorIds(docs: Doc[], id: string): string[] {
  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const docIds = new Set(docById.keys());
  const result: string[] = [];
  const seen = new Set<string>();
  let current = docById.get(id);

  while (current) {
    const parentId = documentParentId(current, docIds);
    if (!parentId || seen.has(parentId)) break;
    result.unshift(parentId);
    seen.add(parentId);
    current = docById.get(parentId);
  }

  return result;
}
