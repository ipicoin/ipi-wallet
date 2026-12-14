import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

export const walletEntry = "ipi-wallet://desktop/index.html";
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

// Serve only the renderer bundle. No filesystem URL, directory listing or
// access to Electron modules, package metadata or the bridge executable.
export async function walletAsset(root: string, request: Pick<Request, "method" | "url">): Promise<Response> {
  const match = /^ipi-wallet:\/\/desktop\/(index\.html|ipi-logo\.svg|ipi-wallet\.png|assets\/[a-zA-Z0-9_-]+\.(?:js|css))$/.exec(request.url);
  if (!match || request.method !== "GET") return new Response(null, { status: 404 });
  try {
    const data = await readFile(join(root, match[1]));
    return new Response(new Uint8Array(data), {
      headers: { "content-type": contentTypes[extname(match[1])], "x-content-type-options": "nosniff" },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
