import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { firstParagraph } from "../src/data";
import { HighlightStore } from "./highlights";
import { BundleStore } from "./store";

export interface MigrateHighlightsOptions {
  /** Actually write changes. Omit or pass false for a dry run. */
  apply?: boolean;
  /** Remove legacy child-owned `source` blocks after backfilling the sidecar. */
  stripSource?: boolean;
  /** Copy the bundle before applying changes. */
  backup?: boolean;
}

export interface MigrationSkip {
  documentId: string;
  reason: string;
}

export interface MigrationReport {
  root: string;
  applied: boolean;
  stripSource: boolean;
  backupPath?: string;
  documents: number;
  legacyExtracts: number;
  sidecarAdded: number;
  sidecarExisting: number;
  parentIdsSet: number;
  sourcesStripped: number;
  skipped: MigrationSkip[];
}

interface LegacyHighlight {
  parentId: string;
  childId: string;
  quote: string;
  prefix?: string;
  suffix?: string;
  heading?: string;
  parentRevision?: string;
}

async function copyBundle(root: string): Promise<string> {
  const parent = path.dirname(root);
  const base = path.basename(root);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(parent, `${base}-backup-${stamp}`);
  await fs.cp(root, backup, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  return backup;
}

/**
 * Backfill parent-owned highlight records from legacy child `source` blocks.
 *
 * A dry run is the default. `apply: true` writes the sidecar and fills a
 * missing `parentId`, but leaves the source block in place unless
 * `stripSource: true` is also requested. This makes the migration safe to
 * stage while an older client that still reads child `source` is installed.
 */
export async function migrateHighlights(
  root: string,
  options: MigrateHighlightsOptions = {},
): Promise<MigrationReport> {
  const resolvedRoot = path.resolve(root);
  const applied = options.apply === true;
  const stripSource = options.stripSource === true;
  const store = new BundleStore(resolvedRoot);
  const highlightStore = new HighlightStore(resolvedRoot);
  const report: MigrationReport = {
    root: resolvedRoot,
    applied,
    stripSource,
    documents: 0,
    legacyExtracts: 0,
    sidecarAdded: 0,
    sidecarExisting: 0,
    parentIdsSet: 0,
    sourcesStripped: 0,
    skipped: [],
  };

  if (applied && options.backup) {
    report.backupPath = await copyBundle(resolvedRoot);
  }

  const docs = await store.list();
  report.documents = docs.length;

  const docsById = new Map(docs.map((doc) => [doc.id, doc]));
  const existingHighlights = await highlightStore.list();
  const childrenWithHighlights = new Set(
    existingHighlights.map((highlight) => highlight.childId),
  );

  for (const doc of docs) {
    const source = doc.source;
    if (!source || source.id === doc.id) continue;
    report.legacyExtracts += 1;

    if (!docsById.has(source.id)) {
      report.skipped.push({
        documentId: doc.id,
        reason: "source document not found",
      });
      continue;
    }

    const quote = (
      source.selector?.quote?.trim() || firstParagraph(doc.content).trim()
    );
    if (!quote) {
      report.skipped.push({
        documentId: doc.id,
        reason: "empty source quote",
      });
      continue;
    }

    const hasHighlight = childrenWithHighlights.has(doc.id);
    if (hasHighlight) {
      report.sidecarExisting += 1;
    } else {
      report.sidecarAdded += 1;
    }

    const needsParent = !doc.parentId;
    if (needsParent) report.parentIdsSet += 1;
    if (stripSource) report.sourcesStripped += 1;

    if (!applied) continue;

    if (!hasHighlight) {
      const record: LegacyHighlight = {
        parentId: source.id,
        childId: doc.id,
        quote,
        ...(source.selector?.prefix ? { prefix: source.selector.prefix } : {}),
        ...(source.selector?.suffix ? { suffix: source.selector.suffix } : {}),
        ...(source.selector?.heading ? { heading: source.selector.heading } : {}),
        ...(source.revision ? { parentRevision: source.revision } : {}),
      };
      await highlightStore.create(record);
      childrenWithHighlights.add(doc.id);
    }

    if (needsParent || stripSource) {
      await store.migrateLegacyExtract(doc.id, {
        parentId: source.id,
        stripSource,
      });
    }
  }

  return report;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const bundleArg = args.find((arg) => arg.startsWith("--bundle="));
  const root = bundleArg?.slice("--bundle=".length) || process.env.KNOWLEDGE_BUNDLE;
  if (!root) {
    throw new Error(
      "Pass --bundle=<collection path> or set KNOWLEDGE_BUNDLE before migrating.",
    );
  }

  const apply = args.includes("--apply");
  const stripSource = args.includes("--strip-source");
  const report = await migrateHighlights(root, {
    apply,
    stripSource,
    backup: apply && !args.includes("--no-backup"),
  });

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!apply) {
    process.stderr.write(
      "Dry run only. Re-run with --apply to write the sidecar; add --strip-source only after the sidecar-aware client is installed.\n",
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
