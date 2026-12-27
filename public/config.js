/*
 * Configuración pública de la web. Este archivo NO contiene secretos.
 *
 * En local se usa el Worker de desarrollo en http://127.0.0.1:8787.
 * Antes de publicar, sustituye la URL de ejemplo por la URL real que te
 * muestre `wrangler deploy` (por ejemplo:
 * https://casa-mugardos-checkin.tu-subdominio.workers.dev).
 */
(function () {
  var isLocal =
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";

  window.CHECKIN_CONFIG = {
    apiBaseUrl: isLocal
      ? "http://127.0.0.1:8787"
      : "https://casa-mugardos-checkin.casamugardos.workers.dev",
  };
})();
