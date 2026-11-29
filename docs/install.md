# Install Knowledge OS

Knowledge OS is currently a local-first Windows desktop beta. The installed app keeps the library on your machine and starts a local API; it does not require an account or a cloud service.

## Windows beta

1. Back up `%APPDATA%\Knowledge OS\data` if you have an existing library.
2. Download the latest `Knowledge-OS-Setup-*.exe` and `.sha256` from [GitHub Releases](https://github.com/andreasamundsen/knowledgeos/releases).
3. Close any running Knowledge OS window.
4. Verify the installer against the checksum from the same release:

   ```powershell
   Get-FileHash .\Knowledge-OS-Setup-*.exe -Algorithm SHA256
   ```

5. Run the installer. It is per-user, needs no administrator rights, and installs under `%LOCALAPPDATA%\Programs\knowledge-os`.
6. Windows SmartScreen may warn because the build is unsigned. Choose **More info → Run anyway** only if you trust the artifact and its checksum.
7. Launch Knowledge OS. The library is stored at `%APPDATA%\Knowledge OS\data` and survives an uninstall unless you delete it yourself.

There is no auto-update channel. A new beta is a manual download and install. The app does not include telemetry, cloud sync, or a hosted account.

## First launch

The app opens a maximized window with the library, editor, and optional assistant rail. You can create documents, extract passages, make cards, and review without connecting a model.

The assistant requires a tool-capable model. Open **Connect** in the assistant rail or the sliders button in its header, then enter an OpenAI-compatible base URL, model, and API key. Model settings are stored locally as plain JSON in `%APPDATA%\Knowledge OS\model-settings.json`; the key is not sent to the renderer or included in the Markdown library. See [Assistant and MCP](assistant-and-mcp.md) for the full boundary.

If you have a development collection in `knowledge/`, copy that folder to `%APPDATA%\Knowledge OS\data` before the first launch if you want the installed app to open it.

## Run from source

Requirements: Node.js 22+ and npm. A Chromium-based browser is useful for the Vite UI.

```bash
npm install
npm run dev
```

Open <http://127.0.0.1:5173>. The dev server proxies `/api` to the local API at <http://127.0.0.1:4317>.

For a packaged desktop build:

```bash
npm run dist
```

The installer is written to `release/Knowledge-OS-Setup-<version>.exe`.

## Data and backups

The Markdown documents and their sidecars live together under the collection directory. Copy the whole `%APPDATA%\Knowledge OS\data` folder to back up the library. The app does not store document bodies in browser local storage.

The installed app issues a fresh local API token on each start under `.runtime/api-token`. The renderer never receives that token. Model settings live outside the Markdown tree and are not part of a library backup, so protect the app-data directory as a credential store.

## Current limitations

- Windows x64 only for the packaged beta.
- Unsigned installer; SmartScreen may warn.
- No auto-update, cloud sync, account, or telemetry.
- No public license has been chosen yet.
- Model access is OpenAI-compatible only; native Anthropic and Gemini protocols are not supported.
- The assistant is optional, but requires a tool-capable model. Without one, chat explains what is missing instead of answering from a weaker local path.

For development, tests, architecture, and migration commands, see [Development and architecture](development.md).
