import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { readApiToken } from "./server/api-token.ts";
import { resolveBundleRoot } from "./server/paths.ts";

const bundleRoot = resolveBundleRoot();

const apiProxy: ProxyOptions = {
  target: "http://127.0.0.1:4317",
  changeOrigin: false,
  configure(proxy) {
    // The browser never sees the token: Vite adds it to same-origin API calls.
    proxy.on("proxyReq", (proxyRequest) => {
      const token = readApiToken(bundleRoot);
      if (token) proxyRequest.setHeader("authorization", `Bearer ${token}`);
    });
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: {
      // The dev server must never serve the Markdown bundle or its runtime
      // token. The browser reads both through the authenticated API/proxy.
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/.runtime/**",
        "**/knowledge/**",
      ],
    },
    proxy: {
      "/api": apiProxy,
      "/attachments": apiProxy,
    },
  },
});
