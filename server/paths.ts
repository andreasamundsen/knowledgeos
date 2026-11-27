import path from "node:path";

/**
 * Resolve the Markdown bundle root the same way for the API, Vite proxy, and
 * MCP adapter. The default base is the process working directory; callers that
 * live outside the app root can pass their own base.
 */
export function resolveBundleRoot(base = process.cwd()): string {
  return process.env.KNOWLEDGE_BUNDLE
    ? path.resolve(process.env.KNOWLEDGE_BUNDLE)
    : path.resolve(base, "knowledge");
}

/**
 * Resolve the app-private configuration directory. Packaged Electron passes
 * the userData directory explicitly so credentials never live in the portable
 * Markdown bundle; headless development falls back to the bundle's ignored
 * .runtime directory.
 */
export function resolveConfigDir(bundleRoot = resolveBundleRoot()): string {
  const override = process.env.KNOWLEDGE_CONFIG_DIR?.trim();
  return override ? path.resolve(override) : path.join(bundleRoot, ".runtime");
}
