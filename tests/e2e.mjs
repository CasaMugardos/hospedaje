import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const rootDirectory = path.resolve(scriptDirectory, "..");
const workerDirectory = path.join(rootDirectory, "worker");
const wranglerBin = path.join(rootDirectory, "node_modules", "wrangler", "bin", "wrangler.js");
const tmpRoot = path.join(scriptDirectory, ".tmp");
const stateDirectory = path.join(tmpRoot, "e2e-state");
const tempDirectory = path.join(tmpRoot, "e2e-temp");
const screenshotsDirectory = path.join(tmpRoot, "screenshots");
const configPath = path.join(workerDirectory, "wrangler.toml");

const WORKER_PORT = 8787;
const PUBLIC_PORT = 8788;
const MOCK_EMAIL_PORT = 8790;
const WORKER_URL = `http://127.0.0.1:${WORKER_PORT}`;
const PUBLIC_URL = `http://127.0.0.1:${PUBLIC_PORT}`;
const ALLOWED_ORIGIN = PUBLIC_URL;
const OWNER_EMAIL = "kioskeiro@gmail.com";
const ADMIN_KEY = "clave-de-prueba-local-para-administracion-2026";
const SESSION_SECRET = "secreto-de-sesion-solo-para-pruebas-locales-2026-abcdef";
const DATA_KEY_BASE64 = Buffer.alloc(32, 7).toString("base64");
const EMAIL_API_KEY = "clave-ficticia-del-proveedor-de-correo";
const INVITE_LABEL = "Reserva E2E · 24–30 diciembre";

let workerProcess = null;
let publicProcess = null;
let workerLogs = "";
let publicLogs = "";
const emailRequests = [];

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(
      "No se encontró Chrome ni Edge. Indica la ruta con la variable BROWSER_PATH para ejecutar las pruebas de navegador.",
    );
  }
  return found;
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
    emailRequests.push(JSON.parse(raw));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ messageId: `mock-${emailRequests.length}` }));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_EMAIL_PORT, "127.0.0.1", () => resolve(server));
  });
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: rootDirectory,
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

async function waitForUrl(url) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (workerProcess && workerProcess.exitCode !== null) {
      throw new Error(`Wrangler terminó antes de arrancar:\n${workerLogs}`);
    }
    if (publicProcess && publicProcess.exitCode !== null) {
      throw new Error(`El servidor web local terminó antes de arrancar:\n${publicLogs}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Todavía no está escuchando.
    }
    await sleep(400);
  }
  throw new Error(`No arrancó ${url}:\n${workerLogs}\n${publicLogs}`);
}

async function startServices() {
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

  publicProcess = spawn(process.execPath, [path.join(rootDirectory, "scripts", "serve-public.mjs"), String(PUBLIC_PORT)], {
    cwd: rootDirectory,
    env: { ...process.env, TEMP: tempDirectory, TMP: tempDirectory, TMPDIR: tempDirectory, CI: "1", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  publicProcess.stdout.on("data", (chunk) => {
    publicLogs += chunk.toString();
  });
  publicProcess.stderr.on("data", (chunk) => {
    publicLogs += chunk.toString();
  });

  await waitForUrl(`${WORKER_URL}/api/health`);
  await waitForUrl(`${PUBLIC_URL}/`);
}

async function fillGuest(page, guest) {
  await page.fill("#guestName", guest.name);
  await page.fill("#guestSurname1", guest.surname1);
  await page.fill("#guestSurname2", guest.surname2);
  await page.fill("#guestBirth", guest.birth);
  await page.fill("#guestNationality", guest.nationality);
  await page.check(`input[name="sex"][value="${guest.sex}"]`);
  await page.selectOption("#guestDocumentType", guest.documentType);
  await page.fill("#guestDocument", guest.document);
  await page.fill("#guestSupport", guest.support);
  await page.fill("#guestPhone", guest.phone);
  await page.fill("#guestAddress", guest.address);
  await page.fill("#guestAddressExtra", guest.addressExtra);
  await page.fill("#guestCountry", guest.country);
  await page.fill("#guestProvince", guest.province);
  await page.fill("#guestMunicipality", guest.municipality);
  await page.fill("#guestPostalCode", guest.postalCode);
}

const guestOne = {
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
};

const guestTwo = {
  ...guestOne,
  name: "Luis",
  surname1: "Prueba",
  surname2: "Dos",
  birth: "1985-11-23",
  sex: "Hombre",
  documentType: "NIE (Extranjero)",
  document: "X1234567L",
  phone: "+34 611 111 111",
};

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
  fs.mkdirSync(screenshotsDirectory, { recursive: true });

  const mockEmailServer = await startMockEmailServer();
  let browser;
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
    console.log("Arrancando Worker y web local…");
    await startServices();
    browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: PUBLIC_URL });

    const browserErrors = [];
    function watchPage(page, name) {
      page.on("pageerror", (error) => browserErrors.push(`${name}: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        // Chrome registra como error de consola las respuestas HTTP 4xx que
        // esperamos al probar una clave incorrecta y un enlace ya usado.
        if (/Failed to load resource: the server responded with a status of (401|410) /.test(message.text())) {
          return;
        }
        browserErrors.push(`${name}: ${message.text()}`);
      });
    }

    const adminPage = await context.newPage();
    watchPage(adminPage, "admin");
    let inviteLink = "";

    await step("Panel: acceso privado y creación de enlace de 48 h", async () => {
      await adminPage.goto(`${PUBLIC_URL}/admin.html`, { waitUntil: "networkidle" });
      await adminPage.locator("#loginView").waitFor({ state: "visible" });
      assert.equal(await adminPage.locator("h1").innerText(), "Panel de check-in");

      await adminPage.fill("#adminKey", "clave-incorrecta");
      await adminPage.click("#loginButton");
      await adminPage.locator("#loginError").waitFor({ state: "visible" });
      assert.match(await adminPage.locator("#loginError").innerText(), /Clave de acceso incorrecta/);

      await adminPage.fill("#adminKey", ADMIN_KEY);
      await adminPage.click("#loginButton");
      await adminPage.locator("#dashboardView").waitFor({ state: "visible" });
      await adminPage.locator("#logoutButton").waitFor({ state: "visible" });
      await adminPage.waitForFunction(
        () => document.querySelector("#checkinsList")?.textContent.includes("Todavía no se ha recibido"),
      );

      await adminPage.fill("#inviteLabel", INVITE_LABEL);
      await adminPage.click("#createInviteButton");
      await adminPage.locator("#newInvitePanel").waitFor({ state: "visible" });
      inviteLink = await adminPage.inputValue("#inviteUrl");
      assert.match(inviteLink, /^http:\/\/127\.0\.0\.1:8788\/\?invite=[A-Za-z0-9_-]{43}$/);
      assert.match(await adminPage.locator("#newInviteMeta").innerText(), /Caduca:/);

      const whatsappHref = await adminPage.getAttribute("#whatsappButton", "href");
      assert.ok(whatsappHref.startsWith("https://wa.me/?text="));
      assert.ok(decodeURIComponent(whatsappHref).includes(inviteLink));

      await adminPage.click("#copyLinkButton");
      await adminPage.waitForFunction(
        () => document.querySelector("#adminNotice")?.textContent.includes("Enlace copiado"),
      );
      const clipboardText = await adminPage.evaluate(() => navigator.clipboard.readText());
      assert.equal(clipboardText, inviteLink);

      await adminPage.locator("#invitationsList .list-item", { hasText: INVITE_LABEL }).waitFor();
      assert.match(
        await adminPage.locator("#invitationsList .list-item", { hasText: INVITE_LABEL }).innerText(),
        /Disponible/,
      );
    });

    const clientPage = await context.newPage();
    watchPage(clientPage, "cliente");
    await clientPage.setViewportSize({ width: 390, height: 844 });

    await step("Cliente: enlace válido, formulario de dos viajeros y confirmación", async () => {
      await clientPage.goto(inviteLink, { waitUntil: "networkidle" });
      await clientPage.locator('#inviteStatus[data-state="ok"]').waitFor();
      assert.match(await clientPage.locator("#inviteStatus").innerText(), /Enlace válido/);
      assert.equal(
        await clientPage.evaluate(() => getComputedStyle(document.body).backgroundColor),
        "rgb(245, 237, 227)",
      );
      assert.equal(
        await clientPage.locator("#welcomePage .submit-row").evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        "rgb(245, 237, 227)",
      );
      const coverImage = clientPage.locator("img.cover");
      assert.equal(await coverImage.getAttribute("src"), "images/portada.jpeg?v=3");
      assert.match(await coverImage.getAttribute("alt"), /puerto de Mugardos en un día soleado/);
      assert.equal(
        await coverImage.evaluate((image) => image.complete && image.naturalWidth > 0),
        true,
      );
      assert.equal(await clientPage.locator("#travelerCount").isDisabled(), false);
      assert.equal(await clientPage.locator("#startButton").isDisabled(), false);

      await clientPage.selectOption("#travelerCount", "2");
      await clientPage.check("#privacyAccepted");
      await clientPage.click("#startButton");
      await clientPage.locator("#travelerPage.active").waitFor();
      assert.equal(await clientPage.locator("#travelerPage h1").innerText(), "Viajero 1");
      assert.match(
        await clientPage.locator('label[for="guestNationality"]').innerText(),
        /Nacionalidad \(país\)/,
      );
      assert.equal(
        await clientPage.getAttribute("#guestNationality", "placeholder"),
        "Nacionalidad (país)",
      );
      assert.equal(await clientPage.getAttribute("#guestSupport", "placeholder"), null);

      await fillGuest(clientPage, guestOne);
      await clientPage.click("#nextButton");
      await clientPage.waitForFunction(
        () => document.querySelector("#travelerPage h1")?.textContent.trim() === "Viajero 2",
      );
      assert.equal(await clientPage.locator("#nextButton").innerText(), "Enviar check-in");

      await clientPage.click("#backButton");
      await clientPage.waitForFunction(
        () => document.querySelector("#travelerPage h1")?.textContent.trim() === "Viajero 1",
      );
      assert.equal(await clientPage.inputValue("#guestName"), "Ana");
      assert.equal(await clientPage.inputValue("#guestDocument"), "12345678Z");
      await clientPage.click("#nextButton");
      await clientPage.waitForFunction(
        () => document.querySelector("#travelerPage h1")?.textContent.trim() === "Viajero 2",
      );
      assert.equal(await clientPage.inputValue("#guestName"), "");

      await fillGuest(clientPage, guestTwo);
      await clientPage.screenshot({ path: path.join(screenshotsDirectory, "cliente-viajero-2.png"), fullPage: true });
      await clientPage.click("#nextButton");
      await clientPage.locator("#thankYouPage.active").waitFor();
      assert.match(await clientPage.locator("#thankYouPage").innerText(), /Hemos recibido tus datos correctamente/);
      assert.equal(new URL(clientPage.url()).searchParams.has("invite"), false);
      assert.equal(await clientPage.locator("#travelerPage").textContent(), "");
      await clientPage.screenshot({ path: path.join(screenshotsDirectory, "cliente-gracias.png"), fullPage: true });

      assert.equal(emailRequests.length, 1);
      const email = emailRequests[0];
      assert.deepEqual(email.to, [OWNER_EMAIL]);
      assert.match(email.subject, /Nuevo check-in completado/);
      const text = String(email.textContent || email.text || "");
      for (const privateValue of ["Ana", "Luis", "12345678Z", "X1234567L", "Calle Mayor", "600 000 000"]) {
        assert.equal(text.includes(privateValue), false, `El correo contiene ${privateValue}`);
      }
    });

    await step("Panel: lista, detalle bajo demanda, ocultar y cerrar sesión", async () => {
      await adminPage.click("#refreshButton");
      const item = adminPage.locator("#checkinsList .list-item", { hasText: INVITE_LABEL });
      await item.waitFor();
      assert.match(await item.innerText(), /Aviso enviado/);
      assert.match(await item.innerText(), /2 viajeros/);
      assert.match(
        await adminPage.locator("#invitationsList .list-item", { hasText: INVITE_LABEL }).innerText(),
        /Completado/,
      );

      assert.equal((await adminPage.locator("#checkinsList").innerText()).includes("Ana"), false);
      await item.getByRole("button", { name: "Ver datos" }).click();
      const details = item.locator(".checkin-details");
      await details.waitFor({ state: "visible" });
      const detailsText = await details.innerText();
      assert.match(detailsText, /Viajero 1/);
      assert.match(detailsText, /Viajero 2/);
      assert.match(detailsText, /Ana/);
      assert.match(detailsText, /Luis/);
      assert.match(detailsText, /X1234567L/);
      assert.match(detailsText, /Calle Mayor 1/);
      assert.match(detailsText, /10 de mayo de 1990/);
      assert.match(detailsText, /23 de noviembre de 1985/);
      assert.equal(detailsText.includes("1990-05-10"), false);
      assert.equal(detailsText.includes("1985-11-23"), false);
      assert.equal(await item.getByRole("button", { name: "Reintentar aviso" }).count(), 0);

      await adminPage.screenshot({ path: path.join(screenshotsDirectory, "admin-panel.png"), fullPage: true });

      await item.getByRole("button", { name: "Ocultar datos" }).click();
      await details.waitFor({ state: "hidden" });
      assert.equal(await details.textContent(), "");
      assert.equal(await item.getByRole("button", { name: "Ver datos" }).count(), 1);

      await adminPage.click("#logoutButton");
      await adminPage.locator("#loginView").waitFor({ state: "visible" });
      assert.equal(await adminPage.evaluate(() => sessionStorage.getItem("casaMugardosAdminToken")), null);
      await adminPage.reload({ waitUntil: "networkidle" });
      await adminPage.locator("#loginView").waitFor({ state: "visible" });
      assert.equal(await adminPage.locator("#dashboardView").isHidden(), true);
    });

    await step("Enlaces sin invitación o ya utilizados no permiten rellenar el formulario", async () => {
      const invalidPage = await context.newPage();
      watchPage(invalidPage, "sin-invitación");
      await invalidPage.goto(`${PUBLIC_URL}/`, { waitUntil: "networkidle" });
      await invalidPage.locator('#inviteStatus[data-state="error"]').waitFor();
      assert.match(await invalidPage.locator("#inviteStatus").innerText(), /solo puede abrirse desde el enlace personal/);
      assert.equal(await invalidPage.locator("#startButton").isDisabled(), true);
      assert.equal(await invalidPage.locator("#travelerCount").isDisabled(), true);

      const usedPage = await context.newPage();
      watchPage(usedPage, "enlace-usado");
      await usedPage.goto(inviteLink, { waitUntil: "networkidle" });
      await usedPage.locator('#inviteStatus[data-state="error"]').waitFor();
      assert.match(await usedPage.locator("#inviteStatus").innerText(), /ya se ha utilizado/);
      assert.equal(await usedPage.locator("#startButton").isDisabled(), true);
    });

    await step("La página de privacidad está completa y publicada", async () => {
      const privacyPage = await context.newPage();
      watchPage(privacyPage, "privacidad");
      await privacyPage.goto(`${PUBLIC_URL}/privacidad.html`, { waitUntil: "networkidle" });
      assert.equal(await privacyPage.locator("h1").innerText(), "Información de privacidad");
      const privacyText = await privacyPage.locator("body").innerText();
      assert.match(privacyText, /Dolores Fernández Cartelle/);
      assert.match(privacyText, /76377839Z/);
      assert.match(privacyText, /Calle Pixigo, 5-7, 15620 Mugardos, A Coruña/);
      assert.match(privacyText, /kioskeiro@gmail\.com/);
      assert.equal(await privacyPage.locator(".draft-note").count(), 0);
      assert.equal(privacyText.includes("Borrador pendiente de completar"), false);
      assert.equal(privacyText.includes("["), false);
      assert.equal(
        await privacyPage.evaluate(() => getComputedStyle(document.body).backgroundColor),
        "rgb(255, 255, 255)",
      );
    });

    await step("Sin errores de JavaScript ni incumplimientos de CSP en el navegador", async () => {
      assert.deepEqual(browserErrors, []);
    });

    console.log(`\n${passed} comprobaciones de navegador superadas.`);
    console.log(`Capturas guardadas en ${screenshotsDirectory}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopProcessTree(workerProcess);
    await stopProcessTree(publicProcess);
    await new Promise((resolve) => mockEmailServer.close(resolve));
    try {
      fs.rmSync(stateDirectory, { recursive: true, force: true });
      fs.rmSync(tempDirectory, { recursive: true, force: true });
    } catch {
      // Queda dentro de tests/.tmp (ignorado) si Windows aún retiene algún archivo.
    }
  }
}

main().catch((error) => {
  console.error(`\nError en las pruebas de navegador: ${error.message}`);
  if (workerLogs) {
    console.error("\n--- Salida de Wrangler (últimas líneas) ---");
    console.error(workerLogs.split("\n").slice(-50).join("\n"));
  }
  if (publicLogs) {
    console.error("\n--- Salida del servidor web local ---");
    console.error(publicLogs.split("\n").slice(-20).join("\n"));
  }
  process.exitCode = 1;
});
