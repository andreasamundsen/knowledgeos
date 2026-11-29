const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  session,
  shell,
} = require("electron");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
  buildContextMenu,
  sanitizeContextPayload,
} = require("./context-menu.cjs");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const APP_SCHEME = "knowledge";
const PROD_URL = `${APP_SCHEME}://app/`;
const DEV_URL = (process.env.KNOWLEDGE_DEV_URL || "http://127.0.0.1:5173").replace(
  /\/+$/,
  "",
);
const USE_DEV_SERVER = !app.isPackaged;
const DEBUG_CONTEXT_MENU = process.env.KNOWLEDGE_DESKTOP_DEBUG === "1";
const RENDERER_ROOT = path.join(app.getAppPath(), "dist");

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      stream: true,
    },
  },
]);

app.setName("Knowledge OS");
app.setAppUserModelId("com.knowledgeos.desktop");
if (!app.isPackaged) {
  // Keep the developer shell's Chromium profile separate from the installed app.
  app.setPath("userData", path.join(PROJECT_ROOT, "knowledge", ".runtime", "desktop-profile"));
}
Menu.setApplicationMenu(null);

let mainWindow = null;
let apiProcess = null;
let apiBase = "";
let dataRoot = "";
let logPath = "";
let quitting = false;

function getBundleRoot() {
  if (process.env.KNOWLEDGE_BUNDLE) {
    return path.resolve(process.env.KNOWLEDGE_BUNDLE);
  }
  if (app.isPackaged) {
    return path.join(app.getPath("userData"), "data");
  }
  return path.join(PROJECT_ROOT, "knowledge");
}

function trustedRendererUrl(url) {
  return (
    url === DEV_URL ||
    url.startsWith(`${DEV_URL}/`) ||
    url === PROD_URL ||
    url.startsWith(PROD_URL)
  );
}

function logLine(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  console.log(message);
  if (!logPath) return;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, line, "utf8");
  } catch {
    /* Logging must never stop the app. */
  }
}

function readApiToken() {
  try {
    return fs
      .readFileSync(path.join(dataRoot, ".runtime", "api-token"), "utf8")
      .trim();
  } catch {
    return "";
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

function waitForHealth(baseUrl, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = async () => {
      if (apiProcess && apiProcess.exitCode !== null) {
        reject(new Error(`The local API exited with code ${apiProcess.exitCode}.`));
        return;
      }
      try {
        const token = readApiToken();
        const response = await fetch(`${baseUrl}/api/health`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(1_500),
        });
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        /* The API may still be starting. */
      }
      if (Date.now() >= deadline) {
        reject(new Error("Timed out waiting for the local API."));
        return;
      }
      setTimeout(() => void poll(), 250);
    };
    void poll();
  });
}

async function startApi() {
  dataRoot = getBundleRoot();
  fs.mkdirSync(dataRoot, { recursive: true });
  logPath = path.join(app.getPath("userData"), "knowledge-os.log");
  logLine(`Starting Knowledge OS ${app.getVersion()}`);
  logLine(`Data root: ${dataRoot}`);

  const serverPath = path.join(process.resourcesPath, "server", "server.cjs");
  if (!fs.existsSync(serverPath)) {
    throw new Error(`The local API bundle is missing: ${serverPath}`);
  }

  const port = await findFreePort();
  apiBase = `http://127.0.0.1:${port}`;
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    KNOWLEDGE_BUNDLE: dataRoot,
    KNOWLEDGE_CONFIG_DIR: app.getPath("userData"),
    KNOWLEDGE_CORS_ORIGIN: `${APP_SCHEME}://app`,
    KNOWLEDGE_ALLOWED_ORIGINS: `${APP_SCHEME}://app`,
    HOST: "127.0.0.1",
    PORT: String(port),
    NODE_ENV: "production",
  };
  // A packaged desktop app must not inherit provider keys from the parent shell.
  for (const key of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "KNOWLEDGE_LLM_API_KEY",
  ]) {
    delete childEnv[key];
  }

  apiProcess = spawn(process.execPath, [serverPath], {
    cwd: path.dirname(serverPath),
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  apiProcess.stdout?.on("data", (chunk) => {
    logLine(`[api] ${String(chunk).trimEnd()}`);
  });
  apiProcess.stderr?.on("data", (chunk) => {
    logLine(`[api:error] ${String(chunk).trimEnd()}`);
  });
  apiProcess.on("exit", (code, signal) => {
    logLine(`API exited (code=${code ?? "null"}, signal=${signal ?? "none"})`);
    if (!quitting) {
      logLine("The local API stopped while the app was running.");
    }
  });

  await waitForHealth(apiBase);
  logLine(`API ready at ${apiBase}`);

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (details.url.startsWith(`${apiBase}/api/`)) {
      const token = readApiToken();
      if (token) details.requestHeaders.Authorization = `Bearer ${token}`;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
}

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".wasm", "application/wasm"],
  [".map", "application/json; charset=utf-8"],
]);

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:*",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

function safeRendererPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "") || "index.html";
  const candidate = path.resolve(RENDERER_ROOT, relative);
  const root = path.resolve(RENDERER_ROOT);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    return null;
  }
  return candidate;
}

const ATTACHMENT_NAME = /^[a-zA-Z0-9._-]+$/;
const ATTACHMENT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

function safeAttachmentPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/attachments\//, "");
  if (
    !relative ||
    !ATTACHMENT_NAME.test(relative) ||
    relative.includes("..") ||
    !ATTACHMENT_EXTENSIONS.has(path.extname(relative).toLowerCase())
  ) {
    return null;
  }
  const root = path.resolve(getBundleRoot(), "attachments");
  const candidate = path.resolve(root, relative);
  if (candidate === root || !candidate.startsWith(`${root}${path.sep}`)) {
    return null;
  }
  return candidate;
}

async function serveAttachment(pathname) {
  const filePath = safeAttachmentPath(pathname);
  if (!filePath) return new Response("Not found", { status: 404 });
  let content;
  try {
    content = await fsp.readFile(filePath);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const extension = path.extname(filePath).toLowerCase();
  return new Response(content, {
    headers: {
      "Content-Type": MIME_TYPES.get(extension) ?? "application/octet-stream",
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function serveRenderer(request) {
  const url = new URL(request.url);
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== "app") {
    return new Response("Not found", { status: 404 });
  }
  if (url.pathname.startsWith("/attachments/")) {
    return serveAttachment(url.pathname);
  }

  let filePath = safeRendererPath(url.pathname);
  if (!filePath) return new Response("Forbidden", { status: 403 });

  let content;
  try {
    content = await fsp.readFile(filePath);
  } catch {
    if (!path.extname(filePath)) {
      filePath = path.join(RENDERER_ROOT, "index.html");
      try {
        content = await fsp.readFile(filePath);
      } catch {
        return new Response("Not found", { status: 404 });
      }
    } else {
      return new Response("Not found", { status: 404 });
    }
  }

  const extension = path.extname(filePath).toLowerCase();
  const headers = {
    "Content-Type": MIME_TYPES.get(extension) ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  };
  if (extension === ".html") {
    headers["Cache-Control"] = "no-cache";
    headers["Content-Security-Policy"] = CSP;
  } else if (url.pathname.startsWith("/assets/")) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  } else {
    headers["Cache-Control"] = "no-cache";
  }

  return new Response(content, { headers });
}

function installProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }
    try {
      return await serveRenderer(request);
    } catch (error) {
      logLine(
        `Renderer protocol error: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Response("Renderer failed to load.", { status: 500 });
    }
  });
}

function documentPath(fileName) {
  if (!fileName) return "";
  return path.join(getBundleRoot(), "documents", fileName);
}

function copyText(value) {
  if (value) clipboard.writeText(value);
}

function citationText(payload, includeQuote) {
  const lines = [];
  if (includeQuote && payload.selection.trim()) {
    const quote = payload.selection
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    lines.push(quote, "");
  }
  const label = payload.label || "Untitled";
  const suffix = payload.fileName ? ` (${payload.fileName})` : "";
  lines.push(`— ${label}${suffix}`);
  return lines.join("\n");
}

function revealDocument(fileName) {
  const filePath = documentPath(fileName);
  if (!filePath) return;
  if (fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return;
  }
  void shell.openPath(path.dirname(filePath));
}

function makeMenuTemplate(items, payload, finish) {
  return items.map((item) => {
    if (item.type === "separator") return { type: "separator" };
    if (item.type === "role") return { role: item.role };
    if (item.type === "command") {
      return {
        label: item.label,
        click: () => finish(item.command),
      };
    }
    return {
      label: item.label,
      click: () => {
        if (item.action === "copy-citation") {
          copyText(citationText(payload, false));
        } else if (item.action === "copy-quote") {
          copyText(citationText(payload, true));
        } else if (item.action === "copy-path") {
          copyText(documentPath(payload.fileName));
        } else if (item.action === "reveal") {
          revealDocument(payload.fileName);
        }
        finish(null);
      },
    };
  });
}

function showContextMenu(event, rawPayload) {
  if (!trustedRendererUrl(event.sender.getURL())) return null;
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return null;

  const payload = sanitizeContextPayload(rawPayload);
  const items = buildContextMenu(payload);
  if (items.length === 0) return null;

  if (DEBUG_CONTEXT_MENU) {
    logLine(
      `[desktop-context-menu] ${JSON.stringify({
        kind: payload.kind,
        hasFile: Boolean(payload.fileName),
        hasSelection: payload.selection.length > 0,
        labels: items.map((item) => item.label || item.role || "separator"),
      })}`,
    );
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const menu = Menu.buildFromTemplate(makeMenuTemplate(items, payload, finish));
    menu.popup({
      window,
      callback: () => {
        // Let an item click settle before treating the popup as dismissed.
        setTimeout(() => finish(null), 0);
      },
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    title: "Knowledge OS",
    backgroundColor: "#0e0f11",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => {
    // Open filling the current monitor's work area. Maximize keeps the native
    // window frame and taskbar available; exclusive fullscreen would not.
    mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (trustedRendererUrl(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  mainWindow.webContents.on("did-fail-load", (_event, code, description) => {
    logLine(`Renderer failed to load (${code}): ${description}`);
  });

  if (process.env.KNOWLEDGE_DEVTOOLS === "1") {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }

  void mainWindow.loadURL(USE_DEV_SERVER ? DEV_URL : PROD_URL);
}

async function bootstrap() {
  nativeTheme.themeSource = "dark";

  ipcMain.on("desktop:api-base", (event) => {
    event.returnValue = USE_DEV_SERVER ? "" : apiBase;
  });
  ipcMain.handle("desktop:context-menu", showContextMenu);

  if (USE_DEV_SERVER) {
    dataRoot = getBundleRoot();
  } else {
    try {
      await startApi();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logLine(`Startup failed: ${message}`);
      dialog.showErrorBox("Knowledge OS could not start", message);
      app.quit();
      return;
    }
    installProtocol();
  }

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on("before-quit", () => {
  quitting = true;
  if (apiProcess) {
    try {
      apiProcess.kill();
    } catch {
      /* The process may already have exited. */
    }
    apiProcess = null;
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    void bootstrap();
  });
}
