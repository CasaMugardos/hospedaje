import assert from "node:assert/strict";
import { sendEmail } from "../worker/src/index.js";

const originalFetch = globalThis.fetch;
const calls = [];

globalThis.fetch = async (url, options) => {
  calls.push({ url: String(url), options });
  return new Response(JSON.stringify({ id: "mensaje-de-prueba" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

try {
  await sendEmail(
    {
      EMAIL_PROVIDER: "resend",
      EMAIL_API_KEY: "re_clave_de_prueba",
      OWNER_EMAIL: "kioskeiro@gmail.com",
      EMAIL_FROM_NAME: "Casa Mugardos",
      EMAIL_FROM_ADDRESS: "onboarding@resend.dev",
    },
    { subject: "Nuevo check-in completado", text: "Aviso sin datos personales" },
  );
  const resend = calls.at(-1);
  assert.equal(resend.url, "https://api.resend.com/emails");
  assert.equal(resend.options.headers.Authorization, "Bearer re_clave_de_prueba");
  const resendBody = JSON.parse(resend.options.body);
  assert.equal(resendBody.from, "Casa Mugardos <onboarding@resend.dev>");
  assert.deepEqual(resendBody.to, ["kioskeiro@gmail.com"]);
  assert.equal(resendBody.subject, "Nuevo check-in completado");
  assert.equal(resendBody.text, "Aviso sin datos personales");
  console.log("  [OK] Resend: URL, autenticación y cuerpo del correo");

  await sendEmail(
    {
      EMAIL_PROVIDER: "brevo",
      EMAIL_API_KEY: "xkeysib-clave-de-prueba",
      OWNER_EMAIL: "kioskeiro@gmail.com",
      EMAIL_FROM_NAME: "Casa Mugardos",
      EMAIL_FROM_ADDRESS: "kioskeiro@gmail.com",
    },
    { subject: "Nuevo check-in completado", text: "Aviso sin datos personales" },
  );
  const brevo = calls.at(-1);
  assert.equal(brevo.url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(brevo.options.headers["api-key"], "xkeysib-clave-de-prueba");
  const brevoBody = JSON.parse(brevo.options.body);
  assert.deepEqual(brevoBody.sender, { name: "Casa Mugardos", email: "kioskeiro@gmail.com" });
  assert.deepEqual(brevoBody.to, [{ email: "kioskeiro@gmail.com" }]);
  assert.equal(brevoBody.subject, "Nuevo check-in completado");
  assert.equal(brevoBody.textContent, "Aviso sin datos personales");
  console.log("  [OK] Brevo: URL, autenticación y cuerpo del correo");

  const failingFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "clave incorrecta" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  await assert.rejects(
    () =>
      sendEmail(
        {
          EMAIL_PROVIDER: "resend",
          EMAIL_API_KEY: "clave-incorrecta",
          OWNER_EMAIL: "kioskeiro@gmail.com",
          EMAIL_FROM_ADDRESS: "onboarding@resend.dev",
        },
        { subject: "Asunto", text: "Texto" },
      ),
    /respondió 401/,
  );
  globalThis.fetch = failingFetch;
  console.log("  [OK] El error del proveedor se detecta y no se oculta");

  await assert.rejects(
    () =>
      sendEmail(
        {
          EMAIL_PROVIDER: "resend",
          OWNER_EMAIL: "kioskeiro@gmail.com",
          EMAIL_FROM_ADDRESS: "onboarding@resend.dev",
        },
        { subject: "Asunto", text: "Texto" },
      ),
    /EMAIL_API_KEY/,
  );
  console.log("  [OK] La falta de EMAIL_API_KEY produce un error controlado");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("\n4 comprobaciones de proveedores de correo superadas.");
