import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const rootDirectory = path.resolve(scriptDirectory, "..");
const workerDirectory = path.join(rootDirectory, "worker");
const wranglerBin = path.join(rootDirectory, "node_modules", "wrangler", "bin", "wrangler.js");
const tmpRoot = path.join(scriptDirectory, ".tmp");
const stateDirectory = path.join(tmpRoot, "state");
const tempDirectory = path.join(tmpRoot, "temp");
const configPath = path.join(workerDirectory, "wrangler.toml");

const WORKER_PORT = 8787;
const MOCK_EMAIL_PORT = 8790;
const WORKER_URL = `http://127.0.0.1:${WORKER_PORT}`;
const ALLOWED_ORIGIN = "http://127.0.0.1:8788";
const OWNER_EMAIL = "kioskeiro@gmail.com";
const ADMIN_KEY = "clave-de-prueba-local-para-administracion-2026";
const SESSION_SECRET = "secreto-de-sesion-solo-para-pruebas-locales-2026-abcdef";
const DATA_KEY_BASE64 = Buffer.alloc(32, 7).toString("base64");
const EMAIL_API_KEY = "clave-ficticia-del-proveedor-de-correo";
const INVITE_LABEL = "Prueba integración · 24–30 diciembre";
const RETRY_LABEL = "Prueba reintento de aviso";

let workerProcess = null;
let workerLogs = "";
let emailMode = "ok";
const emailRequests = [];

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function startMockEmailServer() {
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/send") {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
      return;
    }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    emailRequests.push({ headers: request.headers, body: parsed });
    if (emailMode === "fail") {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: "fallo simulado del proveedor" }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ messageId: `mock-${emailRequests.length}` }));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_EMAIL_PORT, "127.0.0.1", () => resolve(server));
  });
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || rootDirectory,
      env: { ...process.env, TEMP: tempDirectory, TMP: tempDirectory, TMPDIR: tempDirectory, CI: "1", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`El comando terminó con código ${code}:\n${output}`));
    });
  });
}

function stopProcessTree(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    child.once("exit", () => setTimeout(finish, 300));
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => {
        child.kill();
        setTimeout(finish, 1000);
      });
    } else {
      child.kill("SIGTERM");
    }
    setTimeout(finish, 5000);
  });
}

async function waitForWorker() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (workerProcess && workerProcess.exitCode !== null) {
      throw new Error(`Wrangler terminó antes de arrancar:\n${workerLogs}`);
    }
    try {
      const response = await fetch(`${WORKER_URL}/api/health`);
      if (response.ok) return;
    } catch {
      // Todavía no está escuchando.
    }
    await sleep(400);
  }
  throw new Error(`El Worker no arrancó a tiempo:\n${workerLogs}`);
}

async function startWorker() {
  const variables = {
    ADMIN_ACCESS_KEY: ADMIN_KEY,
    SESSION_SECRET,
    DATA_ENCRYPTION_KEY: DATA_KEY_BASE64,
    EMAIL_API_KEY,
    OWNER_EMAIL,
    PUBLIC_BASE_URL: ALLOWED_ORIGIN,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    INVITE_TTL_HOURS: "48",
    ADMIN_SESSION_HOURS: "8",
    EMAIL_PROVIDER: "resend",
    EMAIL_FROM_NAME: "Casa Mugardos",
    EMAIL_FROM_ADDRESS: "onboarding@resend.dev",
    EMAIL_API_URL: `http://127.0.0.1:${MOCK_EMAIL_PORT}/send`,
    EMAIL_RETRY_BASE_SECONDS: "0",
  };
  const args = [
    wranglerBin,
    "dev",
    "--config",
    configPath,
    "--port",
    String(WORKER_PORT),
    "--ip",
    "127.0.0.1",
    "--local",
    "--persist-to",
    stateDirectory,
    "--test-scheduled",
    "--show-interactive-dev-session=false",
  ];
  for (const [key, value] of Object.entries(variables)) {
    args.push("--var", `${key}:${value}`);
  }
  workerProcess = spawn(process.execPath, args, {
    cwd: rootDirectory,
    env: { ...process.env, TEMP: tempDirectory, TMP: tempDirectory, TMPDIR: tempDirectory, CI: "1", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  workerProcess.stdout.on("data", (chunk) => {
    workerLogs += chunk.toString();
  });
  workerProcess.stderr.on("data", (chunk) => {
    workerLogs += chunk.toString();
  });
  await waitForWorker();
}

async function api(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.origin !== null) headers.Origin = options.origin || ALLOWED_ORIGIN;
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${WORKER_URL}${pathname}`, {
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data };
}

async function rawApi(pathname, options = {}) {
  const headers = { Origin: ALLOWED_ORIGIN, ...(options.headers || {}) };
  return fetch(`${WORKER_URL}${pathname}`, {
    method: options.method || "POST",
    headers,
    body: options.body,
  });
}

function guest(overrides = {}) {
  return {
    name: "Ana",
    surname1: "Prueba",
    surname2: "Test",
    birth: "1990-05-10",
    nationality: "Española",
    sex: "Mujer",
    documentType: "NIF",
    document: "12345678Z",
    support: "DNI",
    phone: "+34 600 000 000",
    address: "Calle Mayor 1",
    addressExtra: "1ºA",
    country: "España",
    province: "A Coruña",
    municipality: "Mugardos",
    postalCode: "15620",
    ...overrides,
  };
}

function payloadFor(token, guests, overrides = {}) {
  return {
    token,
    travelerCount: guests.length,
    guests,
    privacyAccepted: true,
    ...overrides,
  };
}

function emailText(request) {
  return String(request?.body?.textContent || request?.body?.text || "");
}

async function waitForCheckinStatus(token, checkinId, expectedStatus) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await api("/api/admin/checkins", { token });
    const item = (result.data?.checkins || []).find((entry) => entry.id === checkinId);
    if (item && item.emailStatus === expectedStatus) return item;
    await sleep(150);
  }
  throw new Error(`El aviso del check-in ${checkinId} no llegó al estado ${expectedStatus}`);
}

let passed = 0;
async function step(name, callback) {
  try {
    await callback();
    passed += 1;
    console.log(`  [OK] ${name}`);
  } catch (error) {
    console.error(`  [FALLO] ${name}`);
    throw error;
  }
}

async function main() {
  fs.rmSync(stateDirectory, { recursive: true, force: true });
  fs.rmSync(tempDirectory, { recursive: true, force: true });
  fs.mkdirSync(tempDirectory, { recursive: true });

  const mockEmailServer = await startMockEmailServer();
  try {
    console.log("Aplicando migraciones locales de D1…");
    await runCommand(process.execPath, [
      wranglerBin,
      "d1",
      "migrations",
      "apply",
      "casa-mugardos-checkin",
      "--local",
      "--config",
      configPath,
      "--persist-to",
      stateDirectory,
    ]);
    console.log("Arrancando Worker local…");
    await startWorker();
    console.log(`Worker disponible en ${WORKER_URL}\n`);

    let adminToken = "";
    let invitationToken = "";
    let invitationId = "";
    let checkinId = "";

    await step("Salud, cabeceras de seguridad y CORS", async () => {
      const health = await api("/api/health");
      assert.equal(health.status, 200);
      assert.equal(health.data.ok, true);
      assert.equal(health.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
      assert.equal(health.headers.get("x-content-type-options"), "nosniff");
      assert.equal(health.headers.get("cache-control"), "no-store");
      assert.equal(health.headers.get("x-frame-options"), "DENY");

      const preflight = await fetch(`${WORKER_URL}/api/checkin`, {
        method: "OPTIONS",
        headers: {
          Origin: ALLOWED_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,authorization",
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
      assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);
      assert.match(preflight.headers.get("access-control-allow-methods") || "", /DELETE/);

      const blocked = await api("/api/health", { origin: "https://malicious.example" });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get("access-control-allow-origin"), null);

      const blockedPreflight = await fetch(`${WORKER_URL}/api/health`, {
        method: "OPTIONS",
        headers: { Origin: "https://malicious.example", "Access-Control-Request-Method": "GET" },
      });
      assert.equal(blockedPreflight.status, 403);
      assert.equal(blockedPreflight.headers.get("access-control-allow-origin"), null);
    });

    await step("Login: clave incorrecta, clave correcta y rutas privadas sin sesión", async () => {
      const wrong = await api("/api/admin/login", {
        method: "POST",
        body: { key: "clave-incorrecta" },
        headers: { "CF-Connecting-IP": "198.51.100.10" },
      });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.data.code, "invalid_credentials");

      const missing = await api("/api/admin/invitations");
      assert.equal(missing.status, 401);
      assert.equal(missing.headers.get("www-authenticate"), "Bearer");

      const badToken = await api("/api/admin/invitations", { token: "cabecera.invalida" });
      assert.equal(badToken.status, 401);

      const login = await api("/api/admin/login", {
        method: "POST",
        body: { key: ADMIN_KEY },
        headers: { "CF-Connecting-IP": "198.51.100.10" },
      });
      assert.equal(login.status, 200);
      assert.equal(login.data.ok, true);
      assert.equal(typeof login.data.token, "string");
      assert.ok(login.data.token.includes("."));
      adminToken = login.data.token;

      const tampered = adminToken.slice(0, -1) + (adminToken.endsWith("A") ? "B" : "A");
      const rejected = await api("/api/admin/invitations", { token: tampered });
      assert.equal(rejected.status, 401);
    });

    await step("Crear invitación de 48 horas y no exponer el token en los listados", async () => {
      const blank = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: "   " },
      });
      assert.equal(blank.status, 400);

      const tooLong = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: "x".repeat(81) },
      });
      assert.equal(tooLong.status, 400);

      const before = Date.now();
      const created = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: INVITE_LABEL },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.ok, true);
      assert.equal(created.data.invitation.label, INVITE_LABEL);
      assert.equal(created.data.invitation.status, "active");
      invitationId = created.data.invitation.id;
      const link = new URL(created.data.link);
      assert.equal(link.origin + link.pathname, `${ALLOWED_ORIGIN}/`);
      invitationToken = link.searchParams.get("invite");
      assert.match(invitationToken, /^[A-Za-z0-9_-]{43}$/);
      const ttl = created.data.invitation.expiresAt - before;
      assert.ok(ttl >= 48 * 3600 * 1000 - 5000 && ttl <= 48 * 3600 * 1000 + 5000, "TTL no es de 48 horas");

      const list = await api("/api/admin/invitations", { token: adminToken });
      assert.equal(list.status, 200);
      const entry = list.data.invitations.find((item) => item.id === invitationId);
      assert.ok(entry);
      assert.equal(entry.status, "active");
      assert.equal(JSON.stringify(list.data).includes(invitationToken), false);
      assert.equal("token_hash" in entry, false);

      const valid = await api("/api/invite/validate", {
        method: "POST",
        body: { token: invitationToken },
      });
      assert.equal(valid.status, 200);
      assert.equal(valid.data.ok, true);

      const invalid = await api("/api/invite/validate", {
        method: "POST",
        body: { token: "x".repeat(43) },
      });
      assert.equal(invalid.status, 404);
      assert.equal(invalid.data.code, "invalid");
    });

    await step("Rechazar tamaños, formatos y datos de viajero no válidos", async () => {
      const tooLarge = await rawApi("/api/checkin", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: invitationToken, padding: "x".repeat(70000) }),
      });
      assert.equal(tooLarge.status, 413);
      assert.equal((await tooLarge.json()).code, "payload_too_large");

      const badJson = await rawApi("/api/checkin", {
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      assert.equal(badJson.status, 400);

      const badContentType = await rawApi("/api/checkin", {
        headers: { "Content-Type": "text/plain" },
        body: "hola",
      });
      assert.equal(badContentType.status, 415);

      const badNif = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, [guest({ document: "12345678A" })]),
      });
      assert.equal(badNif.status, 400);
      assert.equal(badNif.data.code, "validation");

      const withoutPrivacy = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, [guest()], { privacyAccepted: false }),
      });
      assert.equal(withoutPrivacy.status, 400);
      assert.equal(withoutPrivacy.data.code, "privacy_required");

      const wrongCount = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, [guest()], { travelerCount: 2 }),
      });
      assert.equal(wrongCount.status, 400);

      const missingGuest = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, [guest({ name: "   " })]),
      });
      assert.equal(missingGuest.status, 400);

      const stillValid = await api("/api/invite/validate", {
        method: "POST",
        body: { token: invitationToken },
      });
      assert.equal(stillValid.status, 200);
      assert.equal(emailRequests.length, 0);
    });

    await step("Guardar check-in cifrado y enviar aviso sin datos personales", async () => {
      const guests = [
        guest(),
        guest({
          name: "Luis",
          surname1: "Prueba",
          surname2: "Dos",
          birth: "1985-11-23",
          sex: "Hombre",
          documentType: "NIE (Extranjero)",
          document: "x1234567-l",
          phone: "+34 611 111 111",
        }),
      ];
      const sent = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, guests),
      });
      assert.equal(sent.status, 201);
      assert.deepEqual(sent.data, { ok: true });

      assert.equal(emailRequests.length, 1);
      const email = emailRequests[0];
      assert.deepEqual(email.body.to, [OWNER_EMAIL]);
      assert.equal(email.body.from, "Casa Mugardos <onboarding@resend.dev>");
      assert.match(email.body.subject, /Nuevo check-in completado/);
      assert.equal(email.headers.authorization, `Bearer ${EMAIL_API_KEY}`);
      const text = emailText(email);
      assert.ok(text.includes(INVITE_LABEL));
      assert.ok(text.includes("Viajeros: 2"));
      assert.ok(text.includes(`${ALLOWED_ORIGIN}/admin.html`));
      for (const privateValue of [
        "Ana",
        "Luis",
        "12345678Z",
        "X1234567L",
        "600 000 000",
        "Calle Mayor",
        "1990-05-10",
      ]) {
        assert.equal(text.includes(privateValue), false, `El aviso de correo contiene ${privateValue}`);
      }

      const used = await api("/api/invite/validate", {
        method: "POST",
        body: { token: invitationToken },
      });
      assert.equal(used.status, 410);
      assert.equal(used.data.code, "used");

      const duplicate = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(invitationToken, [guest()]),
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.data.code, "used");
      assert.equal(emailRequests.length, 1);

      const list = await api("/api/admin/checkins", { token: adminToken });
      assert.equal(list.status, 200);
      assert.equal(list.data.checkins.length, 1);
      const summary = list.data.checkins[0];
      checkinId = summary.id;
      assert.equal(summary.label, INVITE_LABEL);
      assert.equal(summary.travelerCount, 2);
      assert.equal(summary.emailStatus, "sent");
      assert.equal("guests" in summary, false);
      assert.equal("payload_ciphertext" in summary, false);
      assert.equal(JSON.stringify(list.data).includes("Ana"), false);
      assert.equal(JSON.stringify(list.data).includes("12345678Z"), false);

      const invitations = await api("/api/admin/invitations", { token: adminToken });
      const invitationEntry = invitations.data.invitations.find((item) => item.id === invitationId);
      assert.equal(invitationEntry.status, "used");
      assert.ok(invitationEntry.usedAt);
    });

    await step("Ver el detalle descifrado solo con sesión de administrador", async () => {
      const unauthorized = await api(`/api/admin/checkins/${checkinId}`);
      assert.equal(unauthorized.status, 401);

      const detail = await api(`/api/admin/checkins/${checkinId}`, { token: adminToken });
      assert.equal(detail.status, 200);
      assert.equal(detail.data.checkin.guests.length, 2);
      assert.equal(detail.data.checkin.guests[0].name, "Ana");
      assert.equal(detail.data.checkin.guests[0].document, "12345678Z");
      assert.equal(detail.data.checkin.guests[1].name, "Luis");
      assert.equal(detail.data.checkin.guests[1].document, "X1234567L");
      assert.equal(detail.data.checkin.guests[1].postalCode, "15620");
    });

    await step("La base de datos no guarda datos personales ni el token en claro", async () => {
      const rawCheckins = await runCommand(process.execPath, [
        wranglerBin,
        "d1",
        "execute",
        "casa-mugardos-checkin",
        "--local",
        "--config",
        configPath,
        "--persist-to",
        stateDirectory,
        "--json",
        "--command",
        "SELECT id, invitation_id, traveler_count, payload_iv, payload_ciphertext, email_status FROM checkins;",
      ]);
      assert.equal(rawCheckins.includes("12345678Z"), false, "El documento aparece en claro en D1");
      assert.equal(rawCheckins.includes("X1234567L"), false, "El NIE aparece en claro en D1");
      assert.equal(rawCheckins.includes("Calle Mayor"), false, "La dirección aparece en claro en D1");
      assert.equal(rawCheckins.includes("1990-05-10"), false, "La fecha de nacimiento aparece en claro en D1");
      assert.ok(rawCheckins.includes("payload_ciphertext"));

      const rawInvitations = await runCommand(process.execPath, [
        wranglerBin,
        "d1",
        "execute",
        "casa-mugardos-checkin",
        "--local",
        "--config",
        configPath,
        "--persist-to",
        stateDirectory,
        "--json",
        "--command",
        "SELECT id, token_hash, label, created_at, expires_at, used_at, revoked_at FROM invitations;",
      ]);
      assert.equal(rawInvitations.includes(invitationToken), false, "El token de invitación aparece en claro en D1");
      assert.ok(rawInvitations.includes(invitationId));
    });

    await step("Reintentar automáticamente un aviso fallido y enviarlo después", async () => {
      const created = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: RETRY_LABEL },
      });
      assert.equal(created.status, 201);
      const retryToken = new URL(created.data.link).searchParams.get("invite");

      emailMode = "fail";
      const sent = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(retryToken, [
          guest({
            name: "Pedro",
            surname1: "Reintento",
            documentType: "Pasaporte",
            document: "AB1234567",
          }),
        ]),
      });
      assert.equal(sent.status, 201);
      assert.equal(emailRequests.length, 2);

      const attemptsBefore = emailRequests.length;
      const pendingList = await api("/api/admin/checkins", { token: adminToken });
      const pending = pendingList.data.checkins.find((item) => item.label === RETRY_LABEL);
      assert.ok(pending);
      assert.equal(pending.emailStatus, "pending");
      assert.equal(pending.emailAttempts, 1);

      emailMode = "ok";
      const scheduled = await fetch(`${WORKER_URL}/__scheduled?cron=*/5+*+*+*+*`);
      assert.ok(scheduled.status < 500, `El cron de prueba respondió ${scheduled.status}`);
      const delivered = await waitForCheckinStatus(adminToken, pending.id, "sent");
      assert.equal(delivered.emailAttempts, 2);
      assert.equal(emailRequests.length, attemptsBefore + 1);
      assert.ok(emailText(emailRequests.at(-1)).includes(RETRY_LABEL));
    });

    await step("Reintentar el aviso manualmente desde el panel", async () => {
      const created = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: "Prueba aviso manual" },
      });
      assert.equal(created.status, 201);
      const inviteToken = new URL(created.data.link).searchParams.get("invite");

      emailMode = "fail";
      const sent = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(inviteToken, [
          guest({ name: "Marta", documentType: "Pasaporte", document: "CD9876543" }),
        ]),
      });
      assert.equal(sent.status, 201);
      const pendingList = await api("/api/admin/checkins", { token: adminToken });
      const pending = pendingList.data.checkins.find((item) => item.label === "Prueba aviso manual");
      assert.ok(pending);
      assert.equal(pending.emailStatus, "pending");

      emailMode = "ok";
      const before = emailRequests.length;
      const notified = await api(`/api/admin/checkins/${pending.id}/notify`, {
        method: "POST",
        token: adminToken,
      });
      assert.equal(notified.status, 200);
      assert.equal(notified.data.emailStatus, "sent");
      assert.equal(emailRequests.length, before + 1);
      const delivered = await waitForCheckinStatus(adminToken, pending.id, "sent");
      assert.equal(delivered.emailAttempts, 2);

      const again = await api(`/api/admin/checkins/${pending.id}/notify`, {
        method: "POST",
        token: adminToken,
      });
      assert.equal(again.status, 200);
      assert.equal(again.data.alreadySent, true);
      assert.equal(emailRequests.length, before + 1);
    });

    await step("Un enlace caducado deja de ser válido", async () => {
      const created = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: "Prueba caducidad" },
      });
      assert.equal(created.status, 201);
      const id = created.data.invitation.id;
      assert.match(id, /^[0-9a-f-]{36}$/i);
      const inviteToken = new URL(created.data.link).searchParams.get("invite");

      await runCommand(process.execPath, [
        wranglerBin,
        "d1",
        "execute",
        "casa-mugardos-checkin",
        "--local",
        "--config",
        configPath,
        "--persist-to",
        stateDirectory,
        "--command",
        `UPDATE invitations SET expires_at = 1 WHERE id = '${id}';`,
      ]);

      const validate = await api("/api/invite/validate", {
        method: "POST",
        body: { token: inviteToken },
      });
      assert.equal(validate.status, 410);
      assert.equal(validate.data.code, "expired");

      const submit = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(inviteToken, [guest()]),
      });
      assert.equal(submit.status, 410);
      assert.equal(submit.data.code, "expired");
    });

    await step("Anular un enlace impide su uso", async () => {
      const created = await api("/api/admin/invitations", {
        method: "POST",
        token: adminToken,
        body: { label: "Prueba anulación" },
      });
      assert.equal(created.status, 201);
      const id = created.data.invitation.id;
      const token = new URL(created.data.link).searchParams.get("invite");

      const revoked = await api(`/api/admin/invitations/${id}/revoke`, {
        method: "POST",
        token: adminToken,
      });
      assert.equal(revoked.status, 200);

      const secondRevoke = await api(`/api/admin/invitations/${id}/revoke`, {
        method: "POST",
        token: adminToken,
      });
      assert.equal(secondRevoke.status, 409);

      const validate = await api("/api/invite/validate", {
        method: "POST",
        body: { token },
      });
      assert.equal(validate.status, 410);
      assert.equal(validate.data.code, "revoked");

      const submit = await api("/api/checkin", {
        method: "POST",
        body: payloadFor(token, [guest()]),
      });
      assert.equal(submit.status, 410);
      assert.equal(submit.data.code, "revoked");
    });

    await step("Borrar un check-in elimina sus datos y el enlace asociado", async () => {
      const deleted = await api(`/api/admin/checkins/${checkinId}`, {
        method: "DELETE",
        token: adminToken,
      });
      assert.equal(deleted.status, 200);

      const detail = await api(`/api/admin/checkins/${checkinId}`, { token: adminToken });
      assert.equal(detail.status, 404);

      const list = await api("/api/admin/checkins", { token: adminToken });
      assert.equal(list.data.checkins.some((item) => item.id === checkinId), false);

      const invitations = await api("/api/admin/invitations", { token: adminToken });
      assert.equal(invitations.data.invitations.some((item) => item.id === invitationId), false);
    });

    await step("Limitar intentos de login fallidos", async () => {
      const ip = "203.0.113.55";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const failure = await api("/api/admin/login", {
          method: "POST",
          body: { key: `incorrecta-${attempt}` },
          headers: { "CF-Connecting-IP": ip },
        });
        assert.equal(failure.status, 401, `Intento ${attempt + 1} debería ser 401`);
      }
      const blocked = await api("/api/admin/login", {
        method: "POST",
        body: { key: ADMIN_KEY },
        headers: { "CF-Connecting-IP": ip },
      });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.data.code, "rate_limited");
      assert.ok(Number(blocked.headers.get("retry-after")) > 0);
      assert.ok(blocked.data.retryAfter > 0);
    });

    console.log(`\n${passed} comprobaciones superadas.`);
  } finally {
    await stopProcessTree(workerProcess);
    await new Promise((resolve) => mockEmailServer.close(resolve));
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Si Windows aún retiene algún archivo, queda dentro de tests/.tmp (ignorado).
    }
  }
}

main().catch((error) => {
  console.error(`\nError en las pruebas: ${error.message}`);
  if (workerLogs) {
    console.error("\n--- Salida de Wrangler (últimas líneas) ---");
    console.error(workerLogs.split("\n").slice(-60).join("\n"));
  }
  process.exitCode = 1;
});
