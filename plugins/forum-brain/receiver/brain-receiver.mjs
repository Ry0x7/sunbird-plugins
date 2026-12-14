#!/usr/bin/env node
// brain-receiver: a tiny localhost server that writes forum-thread Markdown
// files posted by the sunbird forum-brain plugin. Zero dependencies, Node 18+.
//
//   node brain-receiver.mjs --root "C:/path/to/your/vault/00 Inbox/Discord Forums" [--port 8787]
//
// Endpoints:
//   GET  /health  -> { ok: true, root }
//   POST /thread  -> { path, content, meta } saves root/<path> and returns { ok: true, wrote }

import http from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const MAX_BODY = 10 * 1024 * 1024; // 10 MB

export function sanitizeSegments(relPath) {
  const raw = String(relPath || "");
  const parts = raw.split(/[\\/]+/).filter((p) => p.length > 0);
  const segments = [];
  for (const part of parts) {
    if (part === "." || part === "..") return null;
    // strip characters that are unsafe in Windows paths plus control chars
    let seg = part.replace(/[<>:"|?*\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim();
    if (seg.length === 0) return null;
    if (seg.length > 120) seg = seg.slice(0, 120);
    segments.push(seg);
  }
  if (segments.length === 0) return null;
  return segments;
}

export function createServer({ root }) {
  const rootResolved = path.resolve(root);

  async function handleThread(body) {
    const { path: relPath, content } = body || {};
    if (typeof relPath !== "string" || typeof content !== "string") {
      return { status: 400, json: { ok: false, error: "body needs string fields 'path' and 'content'" } };
    }
    const segments = sanitizeSegments(relPath);
    if (!segments) {
      return { status: 400, json: { ok: false, error: "unusable path: " + relPath } };
    }
    const target = path.resolve(rootResolved, ...segments);
    if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
      return { status: 400, json: { ok: false, error: "path escapes the root" } };
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    const kb = (Buffer.byteLength(content, "utf8") / 1024).toFixed(1);
    console.log(`[brain-receiver] wrote ${target} (${kb} KB)`);
    return { status: 200, json: { ok: true, wrote: target } };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooBig = true;
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "body too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", async () => {
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname;
      try {
        if (req.method === "GET" && route === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, root: rootResolved }));
          return;
        }
        if (req.method === "POST" && route === "/thread" && !tooBig) {
          let body;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch (err) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "invalid JSON" }));
            return;
          }
          const out = await handleThread(body);
          res.writeHead(out.status, { "content-type": "application/json" });
          res.end(JSON.stringify(out.json));
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "not found" }));
      } catch (err) {
        console.error(`[brain-receiver] error on ${req.method} ${route}:`, err.message);
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err.message || err) }));
      }
    });
  });

  server.rootResolved = rootResolved;
  return server;
}

function parseArgs(argv) {
  const out = { root: null, port: 8787, host: "127.0.0.1" };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--root") out.root = argv[++i];
    else if (argv[i] === "--port") out.port = Number(argv[++i]);
    else if (argv[i] === "--host") out.host = argv[++i];
  }
  return out;
}

// run as a CLI tool when invoked directly
const invokedAsMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedAsMain) {
  const args = parseArgs(process.argv);
  if (!args.root) {
    console.error("usage: node brain-receiver.mjs --root <output folder> [--port 8787] [--host 127.0.0.1]");
    process.exit(1);
  }
  const server = createServer({ root: args.root });
  server.listen(args.port, args.host, () => {
    console.log(`[brain-receiver] listening on http://${args.host}:${args.port}`);
    console.log(`[brain-receiver] writing files under ${server.rootResolved}`);
  });
}
