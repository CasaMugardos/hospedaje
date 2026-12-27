/**
 * API de Casa Mugardos check-in.
 *
 * Responsabilidades:
 *  - Validar enlaces de invitación de un solo uso (caducan a las 48 horas).
 *  - Guardar los datos personales cifrados con AES-256-GCM.
 *  - Avisar por correo al propietario sin incluir datos personales de los viajeros.
 *  - Proteger el panel de administración con una clave y sesiones firmadas.
 *
 * Este Worker no sirve la web: los archivos estáticos se publican en GitHub Pages.
 */

const MAX_BODY_BYTES = 64 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const LOGIN_RETENTION_MS = 24 * 60 * 60 * 1000;
const EMAIL_MAX_ATTEMPTS = 5;
const EMAIL_TIMEOUT_MS = 8000;
const DEFAULT_RETRY_BASE_SECONDS = 300;
const SESSION_CLOCK_SKEW_SECONDS = 60;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const UUID_FRAGMENT = "([0-9a-fA-F-]{36})";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SEX_VALUES = new Set(["Mujer", "Hombre", "Otro"]);
const DOCUMENT_TYPES = new Set([
  "NIE (Extranjero)",
  "NIF",
  "Pasaporte",
  "Otro documento extranjero",
]);

// Etiqueta visible y longitud máxima de cada campo del viajero.
const GUEST_FIELDS = {
  name: ["Nombre", 80],
  surname1: ["Primer apellido", 80],
  surname2: ["Segundo apellido", 80],
  birth: ["Fecha de nacimiento", 10],
  nationality: ["Nacionalidad", 60],
  sex: ["Sexo", 20],
  documentType: ["Tipo de documento", 40],
  document: ["Documento", 40],
  support: ["Soporte del documento", 40],
  phone: ["Teléfono", 30],
  address: ["Dirección", 150],
  addressExtra: ["Información adicional", 120],
  country: ["País", 80],
  province: ["Provincia", 80],
  municipality: ["Municipio", 80],
  postalCode: ["Código postal", 20],
};
const GUEST_KEYS = Object.keys(GUEST_FIELDS);

class ApiError extends Error {
  constructor(status, message, { code = "", headers = {}, extra = {} } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.headers = headers;
    this.extra = extra;
  }
}

// ---------------------------------------------------------------------------
// Utilidades generales
// ---------------------------------------------------------------------------

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return base64ToBytes(padded);
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(first, second) {
  if (first.length !== second.length) return false;
  let difference = 0;
  for (let index = 0; index < first.length; index += 1) {
    difference |= first[index] ^ second[index];
  }
  return difference === 0;
}

async function sha256Bytes(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

async function sha256Hex(value) {
  return toHex(await sha256Bytes(value));
}

async function hmacSha256(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

function randomToken() {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function numberSetting(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function getInviteTtlHours(env) {
  return numberSetting(env.INVITE_TTL_HOURS, 48, 0.0001, 168);
}

function getSessionHours(env) {
  return numberSetting(env.ADMIN_SESSION_HOURS, 8, 1, 24);
}

function getRetryBaseMs(env) {
  const seconds = numberSetting(env.EMAIL_RETRY_BASE_SECONDS, DEFAULT_RETRY_BASE_SECONDS, 0, 3600);
  return seconds * 1000;
}

function requireSecret(env, name, minimumLength = 1) {
  const value = env[name];
  if (typeof value !== "string" || value.length < minimumLength) {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  return value;
}

function getPublicBaseUrl(env) {
  const raw = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/g, "");
  if (!raw || raw.includes("TU_USUARIO") || raw.includes("TU_REPOSITORIO")) {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  return raw;
}

// ---------------------------------------------------------------------------
// CORS y lectura de peticiones
// ---------------------------------------------------------------------------

function allowedOrigins(env) {
  return new Set(
    String(env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/g, ""))
      .filter(Boolean),
  );
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true; // curl, pruebas y peticiones sin navegador
  return allowedOrigins(env).has(origin);
}

function buildBaseHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = { ...SECURITY_HEADERS, Vary: "Origin" };
  if (origin && allowedOrigins(env).has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

async function readJson(request) {
  const contentType = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw new ApiError(415, "Formato de solicitud no admitido.", { code: "unsupported_media_type" });
  }

  const declaredLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new ApiError(413, "La solicitud es demasiado grande.", { code: "payload_too_large" });
  }

  let text;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, "No se pudo leer la solicitud.", { code: "bad_request" });
  }
  if (encoder.encode(text).length > MAX_BODY_BYTES) {
    throw new ApiError(413, "La solicitud es demasiado grande.", { code: "payload_too_large" });
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "El formato de los datos no es válido.", { code: "bad_request" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "El formato de los datos no es válido.", { code: "bad_request" });
  }
  return body;
}

// ---------------------------------------------------------------------------
// Cifrado de los datos personales
// ---------------------------------------------------------------------------

async function importDataKey(env) {
  const rawKey = requireSecret(env, "DATA_ENCRYPTION_KEY");
  let bytes;
  try {
    bytes = base64ToBytes(rawKey.trim());
  } catch {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  if (bytes.length !== 32) {
    throw new ApiError(503, "El servidor no está configurado correctamente.", {
      code: "configuration",
    });
  }
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptJson(env, value, additionalData) {
  const key = await importDataKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(additionalData),
    },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

async function decryptJson(env, iv, ciphertext, additionalData) {
  const key = await importDataKey(env);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(iv),
      additionalData: encoder.encode(additionalData),
    },
    key,
    base64ToBytes(ciphertext),
  );
  return JSON.parse(decoder.decode(plaintext));
}

// ---------------------------------------------------------------------------
// Sesión del propietario
// ---------------------------------------------------------------------------

async function issueSession(env) {
  const secret = requireSecret(env, "SESSION_SECRET", 32);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    role: "owner",
    iat: nowSeconds,
    exp: nowSeconds + Math.round(getSessionHours(env) * 3600),
    jti: crypto.randomUUID(),
  };
  const body = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = bytesToBase64Url(
    await hmacSha256(secret, `casa-mugardos-session:v1:${body}`),
  );
  return { token: `${body}.${signature}`, expiresAt: payload.exp * 1000 };
}

async function verifySession(request, env) {
  if (typeof env.SESSION_SECRET !== "string" || env.SESSION_SECRET.length < 32) return null;
  const authorization = String(request.headers.get("Authorization") || "");
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const [body, signatureText] = match[1].split(".");

  let signature;
  let payload;
  try {
    signature = base64UrlToBytes(signatureText);
    const expected = await hmacSha256(env.SESSION_SECRET, `casa-mugardos-session:v1:${body}`);
    if (!timingSafeEqual(signature, expected)) return null;
    payload = JSON.parse(decoder.decode(base64UrlToBytes(body)));
  } catch {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !payload ||
    payload.role !== "owner" ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= nowSeconds ||
    !Number.isFinite(payload.iat) ||
    payload.iat > nowSeconds + SESSION_CLOCK_SKEW_SECONDS
  ) {
    return null;
  }
  return payload;
}

async function requireAdmin(request, env) {
  const session = await verifySession(request, env);
  if (!session) {
    throw new ApiError(401, "La sesión no es válida o ha caducado. Vuelve a iniciar sesión.", {
      code: "unauthorized",
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }
  return session;
}

async function clientIpDigest(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "desconocida";
  return toHex(await hmacSha256(env.SESSION_SECRET, `casa-mugardos-ip:v1:${ip}`));
}

async function handleLogin(request, env, headers) {
  const adminKey = requireSecret(env, "ADMIN_ACCESS_KEY", 24);
  requireSecret(env, "SESSION_SECRET", 32);
  const ipDigest = await clientIpDigest(request, env);
  const now = Date.now();

  await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < ?")
    .bind(now - LOGIN_RETENTION_MS)
    .run();

  const stats = await env.DB.prepare(
    "SELECT COUNT(*) AS failures, MIN(attempted_at) AS oldest FROM login_attempts WHERE ip_hash = ? AND attempted_at > ?",
  )
    .bind(ipDigest, now - LOGIN_WINDOW_MS)
    .first();
  const failures = Number(stats?.failures || 0);
  if (failures >= LOGIN_MAX_FAILURES) {
    const oldest = Number(stats?.oldest || now);
    const retryAfter = Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MS - now) / 1000));
    throw new ApiError(429, "Demasiados intentos. Espera unos minutos antes de volver a intentarlo.", {
      code: "rate_limited",
      headers: { "Retry-After": String(retryAfter) },
      extra: { retryAfter },
    });
  }

  const body = await readJson(request);
  const key = typeof body.key === "string" ? body.key : "";
  if (!key || key.length > 4096) {
    throw new ApiError(400, "Introduce la clave de acceso.", { code: "missing_key" });
  }

  const providedDigest = await sha256Bytes(key);
  const expectedDigest = await sha256Bytes(adminKey);
  if (!timingSafeEqual(providedDigest, expectedDigest)) {
    await env.DB.prepare("INSERT INTO login_attempts (ip_hash, attempted_at) VALUES (?, ?)")
      .bind(ipDigest, now)
      .run();
    throw new ApiError(401, "Clave de acceso incorrecta.", { code: "invalid_credentials" });
  }

  await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash = ?").bind(ipDigest).run();
  const session = await issueSession(env);
  return jsonResponse({ ok: true, token: session.token, expiresAt: session.expiresAt }, 200, headers);
}

// ---------------------------------------------------------------------------
// Invitaciones
// ---------------------------------------------------------------------------

function invitationView(row, now) {
  const usedAt = row.used_at === null || row.used_at === undefined ? null : Number(row.used_at);
  const revokedAt =
    row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at);
  const expiresAt = Number(row.expires_at);
  let status = "active";
  if (usedAt !== null) status = "used";
  else if (revokedAt !== null) status = "revoked";
  else if (expiresAt <= now) status = "expired";
  return {
    id: row.id,
    label: row.label,
    createdAt: Number(row.created_at),
    expiresAt,
    usedAt,
    revokedAt,
    status,
  };
}

function sanitizeLabel(value) {
  if (typeof value !== "string") {
    throw new ApiError(400, "Indica una referencia para el enlace.", { code: "validation" });
  }
  const label = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!label) {
    throw new ApiError(400, "Indica una referencia para el enlace.", { code: "validation" });
  }
  if ([...label].length > 80) {
    throw new ApiError(400, "La referencia no puede superar los 80 caracteres.", {
      code: "validation",
    });
  }
  return label;
}

function assertInvitationAvailable(invitation, now) {
  if (!invitation) {
    throw new ApiError(404, "El enlace no es válido.", { code: "invalid" });
  }
  if (invitation.used_at !== null && invitation.used_at !== undefined) {
    throw new ApiError(410, "Este enlace ya se ha utilizado.", { code: "used" });
  }
  if (invitation.revoked_at !== null && invitation.revoked_at !== undefined) {
    throw new ApiError(410, "Este enlace ha sido anulado.", { code: "revoked" });
  }
  if (Number(invitation.expires_at) <= now) {
    throw new ApiError(410, "Este enlace ha caducado. Solicita uno nuevo al alojamiento.", {
      code: "expired",
    });
  }
}

function readToken(value) {
  if (typeof value !== "string" || !TOKEN_PATTERN.test(value)) {
    throw new ApiError(404, "El enlace no es válido.", { code: "invalid" });
  }
  return value;
}

async function validateInvitation(request, env, headers) {
  const body = await readJson(request);
  const token = readToken(body.token);
  const tokenHash = await sha256Hex(token);
  const invitation = await env.DB.prepare(
    "SELECT id, label, created_at, expires_at, used_at, revoked_at FROM invitations WHERE token_hash = ?",
  )
    .bind(tokenHash)
    .first();
  assertInvitationAvailable(invitation, Date.now());
  return jsonResponse({ ok: true, expiresAt: Number(invitation.expires_at) }, 200, headers);
}

async function listInvitations(env, headers) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    "SELECT id, label, created_at, expires_at, used_at, revoked_at FROM invitations ORDER BY created_at DESC LIMIT 200",
  ).all();
  return jsonResponse(
    { ok: true, invitations: (results || []).map((row) => invitationView(row, now)) },
    200,
    headers,
  );
}

async function createInvitation(request, env, headers) {
  const body = await readJson(request);
  const label = sanitizeLabel(body.label);
  const baseUrl = getPublicBaseUrl(env);
  const now = Date.now();
  const expiresAt = now + Math.round(getInviteTtlHours(env) * 3600 * 1000);
  const id = crypto.randomUUID();
  const token = randomToken();
  const tokenHash = await sha256Hex(token);

  await env.DB.prepare(
    "INSERT INTO invitations (id, token_hash, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, tokenHash, label, now, expiresAt)
    .run();

  const invitation = invitationView(
    { id, label, created_at: now, expires_at: expiresAt, used_at: null, revoked_at: null },
    now,
  );
  return jsonResponse(
    {
      ok: true,
      invitation,
      link: `${baseUrl}/?invite=${encodeURIComponent(token)}`,
    },
    201,
    headers,
  );
}

async function revokeInvitation(env, id, headers) {
  const now = Date.now();
  const result = await env.DB.prepare(
    "UPDATE invitations SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
  )
    .bind(now, id, now)
    .run();
  if (!result?.meta?.changes) {
    throw new ApiError(409, "El enlace ya no está disponible.", { code: "unavailable" });
  }
  return jsonResponse({ ok: true }, 200, headers);
}

// ---------------------------------------------------------------------------
// Validación de los datos del check-in
// ---------------------------------------------------------------------------

function cleanText(value, maxLength, label) {
  if (typeof value !== "string") {
    throw new ApiError(400, `El campo «${label}» es obligatorio.`, { code: "validation" });
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) {
    throw new ApiError(400, `El campo «${label}» es obligatorio.`, { code: "validation" });
  }
  if ([...cleaned].length > maxLength) {
    throw new ApiError(400, `El campo «${label}» es demasiado largo.`, { code: "validation" });
  }
  return cleaned;
}

function normalizeDocument(value) {
  return String(value).trim().toUpperCase().replace(/[\s-]/g, "");
}

function isValidNif(value) {
  const nif = normalizeDocument(value);
  if (!/^\d{8}[A-Z]$/.test(nif)) return false;
  return "TRWAGMYFPDXBNJZSQVHLCKE"[Number(nif.slice(0, 8)) % 23] === nif.at(-1);
}

function isValidNie(value) {
  const nie = normalizeDocument(value);
  if (!/^[XYZ]\d{7}[A-Z]$/.test(nie)) return false;
  const number = ({ X: "0", Y: "1", Z: "2" })[nie[0]] + nie.slice(1, 8);
  return "TRWAGMYFPDXBNJZSQVHLCKE"[Number(number) % 23] === nie.at(-1);
}

function isValidBirthDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  if (year < 1900) return false;
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return date.getTime() <= todayUtc;
}

function validateGuest(rawGuest, index) {
  const prefix = `Viajero ${index + 1}: `;
  if (!rawGuest || typeof rawGuest !== "object" || Array.isArray(rawGuest)) {
    throw new ApiError(400, `${prefix}los datos no son válidos.`, { code: "validation" });
  }

  const guest = {};
  for (const field of GUEST_KEYS) {
    const [label, maxLength] = GUEST_FIELDS[field];
    guest[field] = cleanText(rawGuest[field], maxLength, `${prefix}${label}`);
  }

  if (!SEX_VALUES.has(guest.sex)) {
    throw new ApiError(400, `${prefix}selecciona una opción de sexo válida.`, {
      code: "validation",
    });
  }
  if (!DOCUMENT_TYPES.has(guest.documentType)) {
    throw new ApiError(400, `${prefix}selecciona un tipo de documento válido.`, {
      code: "validation",
    });
  }
  if (guest.documentType === "NIF") {
    guest.document = normalizeDocument(guest.document);
    if (!isValidNif(guest.document)) {
      throw new ApiError(400, `${prefix}el NIF no es válido.`, { code: "validation" });
    }
  } else if (guest.documentType === "NIE (Extranjero)") {
    guest.document = normalizeDocument(guest.document);
    if (!isValidNie(guest.document)) {
      throw new ApiError(400, `${prefix}el NIE no es válido.`, { code: "validation" });
    }
  } else if (guest.document.length < 2) {
    throw new ApiError(400, `${prefix}el documento no es válido.`, { code: "validation" });
  }

  if (!isValidBirthDate(guest.birth)) {
    throw new ApiError(400, `${prefix}la fecha de nacimiento no es válida.`, {
      code: "validation",
    });
  }
  if (!/^[+\d][\d\s().-]{4,29}$/.test(guest.phone)) {
    throw new ApiError(400, `${prefix}el teléfono no es válido.`, { code: "validation" });
  }
  return guest;
}

function validateCheckinPayload(body) {
  if (body.privacyAccepted !== true) {
    throw new ApiError(400, "Debes leer y aceptar la información de privacidad para continuar.", {
      code: "privacy_required",
    });
  }
  if (!Number.isInteger(body.travelerCount) || body.travelerCount < 1 || body.travelerCount > 6) {
    throw new ApiError(400, "El número de viajeros no es válido.", { code: "validation" });
  }
  if (!Array.isArray(body.guests) || body.guests.length !== body.travelerCount) {
    throw new ApiError(400, "Faltan datos de algún viajero.", { code: "validation" });
  }
  return {
    travelerCount: body.travelerCount,
    guests: body.guests.map(validateGuest),
  };
}

// ---------------------------------------------------------------------------
// Aviso por correo
// ---------------------------------------------------------------------------

function buildEmailContent(env, row) {
  const baseUrl = getPublicBaseUrl(env);
  const receivedAt = new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date(Number(row.created_at)));
  const subject = "Nuevo check-in completado · Casa Mugardos";
  const text = [
    "Hola,",
    "",
    "Se ha recibido un nuevo check-in en Casa Mugardos.",
    "",
    `Referencia: ${row.label}`,
    `Viajeros: ${row.traveler_count}`,
    `Recibido: ${receivedAt} (hora peninsular española)`,
    "",
    "Por seguridad, este correo no incluye datos personales de los viajeros.",
    "Puedes consultar el detalle en el panel privado:",
    `${baseUrl}/admin.html`,
    "",
    "Este aviso se ha enviado automáticamente.",
  ].join("\n");
  return { subject, text };
}

export async function sendEmail(env, { subject, text }) {
  const provider = String(env.EMAIL_PROVIDER || "brevo").trim().toLowerCase();
  const apiKey = env.EMAIL_API_KEY;
  const ownerEmail = env.OWNER_EMAIL;
  const fromAddress = env.EMAIL_FROM_ADDRESS;
  const fromName = env.EMAIL_FROM_NAME || "Casa Mugardos";
  if (!apiKey) throw new Error("Falta configurar EMAIL_API_KEY");
  if (!ownerEmail) throw new Error("Falta configurar OWNER_EMAIL");
  if (!fromAddress) throw new Error("Falta configurar EMAIL_FROM_ADDRESS");

  let url;
  let headers;
  let payload;
  if (provider === "brevo") {
    url = env.EMAIL_API_URL || "https://api.brevo.com/v3/smtp/email";
    headers = {
      "api-key": apiKey,
      "content-type": "application/json",
      accept: "application/json",
    };
    payload = {
      sender: { name: fromName, email: fromAddress },
      to: [{ email: ownerEmail }],
      subject,
      textContent: text,
    };
  } else if (provider === "resend") {
    url = env.EMAIL_API_URL || "https://api.resend.com/emails";
    headers = {
      Authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    };
    payload = {
      from: `${fromName} <${fromAddress}>`,
      to: [ownerEmail],
      subject,
      text,
    };
  } else {
    throw new Error("EMAIL_PROVIDER debe ser «brevo» o «resend»");
  }

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`No se pudo contactar con el proveedor de correo (${error?.name || "error"})`);
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 300).replace(/\s+/g, " ");
    } catch {
      // Sin detalle adicional.
    }
    throw new Error(`El proveedor de correo respondió ${response.status}${detail ? `: ${detail}` : ""}`);
  }
}

async function attemptEmail(env, row) {
  const previousAttempts = Number(row.email_attempts || 0);
  const attempts = previousAttempts + 1;
  let status = "sent";
  let errorMessage = null;
  let sentAt = null;
  try {
    const content = buildEmailContent(env, row);
    await sendEmail(env, content);
    sentAt = Date.now();
  } catch (error) {
    errorMessage = String(error?.message || error).replace(/\s+/g, " ").slice(0, 500);
    status = attempts >= EMAIL_MAX_ATTEMPTS ? "failed" : "pending";
  }

  const now = Date.now();
  let nextAttemptAt = now;
  if (status !== "sent") {
    const delay = getRetryBaseMs(env) * 2 ** Math.min(attempts - 1, 5);
    nextAttemptAt = now + Math.min(delay, 24 * 60 * 60 * 1000);
  }

  await env.DB.prepare(
    "UPDATE checkins SET email_status = ?, email_attempts = ?, next_email_attempt_at = ?, email_last_error = ?, email_sent_at = ? WHERE id = ?",
  )
    .bind(status, attempts, nextAttemptAt, errorMessage, sentAt, row.id)
    .run();
  return status;
}

async function retryPendingEmails(env) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT c.id, i.label, c.traveler_count, c.created_at, c.email_attempts
     FROM checkins c
     INNER JOIN invitations i ON i.id = c.invitation_id
     WHERE c.email_status = 'pending' AND c.email_attempts < ? AND c.next_email_attempt_at <= ?
     ORDER BY c.next_email_attempt_at ASC
     LIMIT 25`,
  )
    .bind(EMAIL_MAX_ATTEMPTS, now)
    .all();
  for (const row of results || []) {
    try {
      await attemptEmail(env, row);
    } catch (error) {
      console.error("No se pudo reintentar un aviso de check-in:", error?.message || error);
    }
  }
}

// ---------------------------------------------------------------------------
// Envío de un check-in
// ---------------------------------------------------------------------------

async function submitCheckin(request, env, headers) {
  // Comprobamos la clave de cifrado antes de aceptar el check-in.
  await importDataKey(env);
  const body = await readJson(request);
  const token = readToken(body.token);
  const { travelerCount, guests } = validateCheckinPayload(body);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();

  const invitation = await env.DB.prepare(
    "SELECT id, label, expires_at, used_at, revoked_at FROM invitations WHERE token_hash = ?",
  )
    .bind(tokenHash)
    .first();
  if (!invitation) {
    throw new ApiError(404, "El enlace no es válido.", { code: "invalid" });
  }
  if (invitation.used_at !== null || invitation.revoked_at !== null || Number(invitation.expires_at) <= now) {
    if (invitation.used_at !== null) {
      throw new ApiError(409, "Este enlace ya se ha utilizado. Si ya enviaste el formulario, tus datos están recibidos.", {
        code: "used",
      });
    }
    assertInvitationAvailable(invitation, now);
  }

  const checkinId = crypto.randomUUID();
  const additionalData = `checkin:v1:${checkinId}:${invitation.id}`;
  let encrypted;
  try {
    encrypted = await encryptJson(env, { version: 1, guests }, additionalData);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, "No se pudieron proteger los datos. Inténtalo de nuevo.", {
      code: "encryption_failed",
    });
  }

  const insert = env.DB.prepare(
    `INSERT INTO checkins
      (id, invitation_id, traveler_count, payload_iv, payload_ciphertext, created_at,
       email_status, email_attempts, next_email_attempt_at)
     SELECT ?, ?, ?, ?, ?, ?, 'pending', 0, ?
     FROM invitations
     WHERE id = ? AND token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
  ).bind(
    checkinId,
    invitation.id,
    travelerCount,
    encrypted.iv,
    encrypted.ciphertext,
    now,
    now,
    invitation.id,
    tokenHash,
    now,
  );
  const markUsed = env.DB.prepare(
    "UPDATE invitations SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
  ).bind(now, invitation.id, now);

  let results;
  try {
    results = await env.DB.batch([insert, markUsed]);
  } catch (error) {
    const message = String(error?.message || error);
    if (/UNIQUE constraint failed:\s*checkins\.invitation_id/i.test(message)) {
      throw new ApiError(409, "Este enlace ya se ha utilizado. Si ya enviaste el formulario, tus datos están recibidos.", {
        code: "used",
      });
    }
    throw error;
  }
  if (!results?.[0]?.meta?.changes) {
    throw new ApiError(409, "Este enlace ya no está disponible. Solicita uno nuevo al alojamiento.", {
      code: "unavailable",
    });
  }

  // El check-in ya está guardado. Un fallo de correo no debe hacer que el
  // cliente vuelva a enviarlo: queda pendiente y se reintenta cada 5 minutos.
  try {
    const emailRow = await env.DB.prepare(
      `SELECT c.id, i.label, c.traveler_count, c.created_at, c.email_attempts
       FROM checkins c
       INNER JOIN invitations i ON i.id = c.invitation_id
       WHERE c.id = ?`,
    )
      .bind(checkinId)
      .first();
    if (emailRow) await attemptEmail(env, emailRow);
  } catch (error) {
    console.error("No se pudo programar el aviso por correo:", error?.message || error);
  }

  return jsonResponse({ ok: true }, 201, headers);
}

// ---------------------------------------------------------------------------
// Rutas privadas del propietario
// ---------------------------------------------------------------------------

function checkinSummary(row) {
  return {
    id: row.id,
    invitationId: row.invitation_id,
    label: row.label,
    travelerCount: Number(row.traveler_count),
    createdAt: Number(row.created_at),
    emailStatus: row.email_status,
    emailAttempts: Number(row.email_attempts || 0),
    emailSentAt: row.email_sent_at === null || row.email_sent_at === undefined ? null : Number(row.email_sent_at),
  };
}

async function listCheckins(env, headers) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.invitation_id, i.label, c.traveler_count, c.created_at,
            c.email_status, c.email_attempts, c.email_sent_at
     FROM checkins c
     INNER JOIN invitations i ON i.id = c.invitation_id
     ORDER BY c.created_at DESC
     LIMIT 200`,
  ).all();
  return jsonResponse({ ok: true, checkins: (results || []).map(checkinSummary) }, 200, headers);
}

async function getCheckin(env, id, headers) {
  const row = await env.DB.prepare(
    `SELECT c.id, c.invitation_id, i.label, c.traveler_count, c.created_at, c.payload_iv,
            c.payload_ciphertext, c.email_status, c.email_attempts, c.email_sent_at
     FROM checkins c
     INNER JOIN invitations i ON i.id = c.invitation_id
     WHERE c.id = ?`,
  )
    .bind(id)
    .first();
  if (!row) throw new ApiError(404, "Check-in no encontrado.", { code: "not_found" });

  let decoded;
  try {
    decoded = await decryptJson(
      env,
      row.payload_iv,
      row.payload_ciphertext,
      `checkin:v1:${row.id}:${row.invitation_id}`,
    );
  } catch {
    throw new ApiError(
      500,
      "No se pudieron descifrar los datos. Comprueba que DATA_ENCRYPTION_KEY no haya cambiado.",
      { code: "decryption_failed" },
    );
  }
  const guests = Array.isArray(decoded?.guests)
    ? decoded.guests.map((guest) =>
        Object.fromEntries(GUEST_KEYS.map((key) => [key, String(guest?.[key] ?? "")])),
      )
    : [];
  return jsonResponse({ ok: true, checkin: { ...checkinSummary(row), guests } }, 200, headers);
}

async function notifyCheckin(env, id, headers) {
  const row = await env.DB.prepare(
    `SELECT c.id, i.label, c.traveler_count, c.created_at, c.email_attempts, c.email_status
     FROM checkins c
     INNER JOIN invitations i ON i.id = c.invitation_id
     WHERE c.id = ?`,
  )
    .bind(id)
    .first();
  if (!row) throw new ApiError(404, "Check-in no encontrado.", { code: "not_found" });
  if (row.email_status === "sent") {
    return jsonResponse({ ok: true, emailStatus: "sent", alreadySent: true }, 200, headers);
  }
  const emailStatus = await attemptEmail(env, row);
  return jsonResponse({ ok: true, emailStatus }, 200, headers);
}

async function deleteCheckin(env, id, headers) {
  const row = await env.DB.prepare("SELECT invitation_id FROM checkins WHERE id = ?")
    .bind(id)
    .first();
  if (!row) throw new ApiError(404, "Check-in no encontrado.", { code: "not_found" });
  await env.DB.batch([
    env.DB.prepare("DELETE FROM checkins WHERE id = ?").bind(id),
    env.DB.prepare("DELETE FROM invitations WHERE id = ?").bind(row.invitation_id),
  ]);
  return jsonResponse({ ok: true }, 200, headers);
}

// ---------------------------------------------------------------------------
// Enrutado
// ---------------------------------------------------------------------------

async function handleRequest(request, env, ctx) {
  const baseHeaders = buildBaseHeaders(request, env);

  if (request.method === "OPTIONS") {
    if (!isOriginAllowed(request, env)) {
      return new Response(null, { status: 403, headers: baseHeaders });
    }
    return new Response(null, {
      status: 204,
      headers: {
        ...baseHeaders,
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
      },
    });
  }
  if (!isOriginAllowed(request, env)) {
    return jsonResponse({ ok: false, error: "Origen no permitido.", code: "origin" }, 403, baseHeaders);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/g, "") || "/";
  const method = request.method;

  if (path === "/api/health" && method === "GET") {
    await env.DB.prepare("SELECT 1 AS ok").first();
    return jsonResponse({ ok: true }, 200, baseHeaders);
  }

  if (path === "/api/invite/validate" && method === "POST") {
    return validateInvitation(request, env, baseHeaders);
  }
  if (path === "/api/checkin" && method === "POST") {
    return submitCheckin(request, env, baseHeaders);
  }
  if (path === "/api/admin/login" && method === "POST") {
    return handleLogin(request, env, baseHeaders);
  }

  if (path.startsWith("/api/admin/")) {
    await requireAdmin(request, env);
  }

  if (path === "/api/admin/invitations" && method === "GET") {
    return listInvitations(env, baseHeaders);
  }
  if (path === "/api/admin/invitations" && method === "POST") {
    return createInvitation(request, env, baseHeaders);
  }
  const revokeMatch = path.match(new RegExp(`^/api/admin/invitations/${UUID_FRAGMENT}/revoke$`, "i"));
  if (revokeMatch && method === "POST") {
    return revokeInvitation(env, revokeMatch[1], baseHeaders);
  }
  if (path === "/api/admin/checkins" && method === "GET") {
    return listCheckins(env, baseHeaders);
  }
  const notifyMatch = path.match(new RegExp(`^/api/admin/checkins/${UUID_FRAGMENT}/notify$`, "i"));
  if (notifyMatch && method === "POST") {
    return notifyCheckin(env, notifyMatch[1], baseHeaders);
  }
  const checkinMatch = path.match(new RegExp(`^/api/admin/checkins/${UUID_FRAGMENT}$`, "i"));
  if (checkinMatch && method === "GET") {
    return getCheckin(env, checkinMatch[1], baseHeaders);
  }
  if (checkinMatch && method === "DELETE") {
    return deleteCheckin(env, checkinMatch[1], baseHeaders);
  }

  throw new ApiError(404, "Recurso no encontrado.", { code: "not_found" });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (error) {
      const baseHeaders = buildBaseHeaders(request, env);
      if (error instanceof ApiError) {
        return jsonResponse(
          {
            ok: false,
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...error.extra,
          },
          error.status,
          { ...baseHeaders, ...error.headers },
        );
      }
      console.error("Error interno no controlado:", error?.message || error);
      return jsonResponse(
        { ok: false, error: "Error interno del servidor.", code: "internal" },
        500,
        baseHeaders,
      );
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          await retryPendingEmails(env);
        } catch (error) {
          console.error("Error en el reintento programado de avisos:", error?.message || error);
        }
      })(),
    );
  },
};
