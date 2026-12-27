import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.resolve(scriptDirectory, "..", "public");
const port = Number(process.argv[2] || process.env.PORT || 8788);

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function sendText(response, status, message) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  response.end(message);
}

const server = http.createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    sendText(response, 405, "Método no permitido");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
  } catch {
    sendText(response, 400, "Petición no válida");
    return;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const filePath = path.resolve(publicDirectory, `.${pathname}`);
  if (filePath !== publicDirectory && !filePath.startsWith(publicDirectory + path.sep)) {
    sendText(response, 403, "Acceso no permitido");
    return;
  }

  let stats;
  try {
    stats = fs.statSync(filePath);
  } catch {
    sendText(response, 404, "No encontrado");
    return;
  }
  if (stats.isDirectory()) {
    const indexPath = path.join(filePath, "index.html");
    try {
      stats = fs.statSync(indexPath);
    } catch {
      sendText(response, 404, "No encontrado");
      return;
    }
    response.writeHead(302, { Location: `${pathname.replace(/\/?$/, "/")}` });
    response.end();
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  response.writeHead(200, {
    "Content-Type": contentTypes[extension] || "application/octet-stream",
    "Content-Length": stats.size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(filePath).pipe(response);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Web local: http://127.0.0.1:${port}/`);
  console.log(`Panel local: http://127.0.0.1:${port}/admin.html`);
});
