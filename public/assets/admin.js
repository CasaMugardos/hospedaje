(function () {
  "use strict";

  var API_BASE = String(
    (window.CHECKIN_CONFIG && window.CHECKIN_CONFIG.apiBaseUrl) || "",
  ).replace(/\/+$/g, "");
  var TOKEN_KEY = "casaMugardosAdminToken";

  var state = {
    token: readStoredToken(),
    currentInviteLink: "",
    currentInviteMessage: "",
  };
  var noticeTimer = null;

  var loginView = document.getElementById("loginView");
  var dashboardView = document.getElementById("dashboardView");
  var loginForm = document.getElementById("loginForm");
  var adminKey = document.getElementById("adminKey");
  var loginError = document.getElementById("loginError");
  var loginButton = document.getElementById("loginButton");
  var logoutButton = document.getElementById("logoutButton");
  var adminNotice = document.getElementById("adminNotice");
  var createInviteForm = document.getElementById("createInviteForm");
  var inviteLabel = document.getElementById("inviteLabel");
  var createInviteButton = document.getElementById("createInviteButton");
  var createError = document.getElementById("createError");
  var newInvitePanel = document.getElementById("newInvitePanel");
  var newInviteMeta = document.getElementById("newInviteMeta");
  var inviteUrl = document.getElementById("inviteUrl");
  var copyLinkButton = document.getElementById("copyLinkButton");
  var copyMessageButton = document.getElementById("copyMessageButton");
  var whatsappButton = document.getElementById("whatsappButton");
  var refreshButton = document.getElementById("refreshButton");
  var checkinsList = document.getElementById("checkinsList");
  var invitationsList = document.getElementById("invitationsList");

  var FIELD_LABELS = {
    name: "Nombre",
    surname1: "Primer apellido",
    surname2: "Segundo apellido",
    birth: "Fecha de nacimiento",
    nationality: "Nacionalidad",
    sex: "Sexo",
    documentType: "Tipo de documento",
    document: "Documento",
    support: "Soporte del documento",
    phone: "Teléfono",
    address: "Dirección",
    addressExtra: "Información adicional",
    country: "País",
    province: "Provincia",
    municipality: "Municipio",
    postalCode: "Código postal",
  };
  var MONTH_NAMES = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  ];

  function AdminError(status, message, handled, data) {
    this.name = "AdminError";
    this.status = status;
    this.message = message;
    this.handled = Boolean(handled);
    this.data = data || null;
  }
  AdminError.prototype = Object.create(Error.prototype);
  AdminError.prototype.constructor = AdminError;

  function readStoredToken() {
    try {
      return window.sessionStorage.getItem(TOKEN_KEY) || "";
    } catch (error) {
      return "";
    }
  }

  function storeToken(token) {
    try {
      if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
      else window.sessionStorage.removeItem(TOKEN_KEY);
    } catch (error) {
      // Si el navegador bloquea sessionStorage, la sesión dura solo esta vista.
    }
  }

  function createEl(tagName, className, text) {
    var element = document.createElement(tagName);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function formatDate(timestamp) {
    if (!timestamp) return "—";
    try {
      return new Intl.DateTimeFormat("es-ES", {
        timeZone: "Europe/Madrid",
        dateStyle: "long",
        timeStyle: "short",
      }).format(new Date(timestamp));
    } catch (error) {
      return new Date(timestamp).toLocaleString("es-ES");
    }
  }

  function formatBirthDate(value) {
    if (!value) return "—";
    var match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return String(value);
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return String(value);
    return day + " de " + MONTH_NAMES[month - 1] + " de " + year;
  }

  function setBusy(button, busy, busyText, idleText) {
    if (!button) return;
    button.disabled = busy;
    if (busy) button.textContent = busyText;
    else if (idleText) button.textContent = idleText;
  }

  function showNotice(message, type) {
    adminNotice.className = "notice " + (type || "info");
    adminNotice.textContent = message;
    adminNotice.hidden = false;
    if (noticeTimer) window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(function () {
      adminNotice.hidden = true;
    }, type === "error" ? 10000 : 6000);
  }

  function setLoginError(message) {
    loginError.textContent = message || "";
    loginError.hidden = !message;
  }

  function setCreateError(message) {
    createError.textContent = message || "";
    createError.hidden = !message;
  }

  function clearDashboardData() {
    checkinsList.replaceChildren();
    invitationsList.replaceChildren();
    newInvitePanel.hidden = true;
    inviteUrl.value = "";
    state.currentInviteLink = "";
    state.currentInviteMessage = "";
    inviteLabel.value = "";
    setCreateError("");
    adminNotice.hidden = true;
    if (noticeTimer) window.clearTimeout(noticeTimer);
  }

  function expireSession() {
    state.token = "";
    storeToken("");
    clearDashboardData();
    dashboardView.hidden = true;
    logoutButton.hidden = true;
    loginView.hidden = false;
    adminKey.value = "";
    setLoginError(
      "La sesión no es válida o ha caducado. Introduce de nuevo la clave de acceso.",
    );
    window.scrollTo(0, 0);
  }

  function logout() {
    state.token = "";
    storeToken("");
    clearDashboardData();
    dashboardView.hidden = true;
    logoutButton.hidden = true;
    loginView.hidden = false;
    adminKey.value = "";
    setLoginError("");
    window.scrollTo(0, 0);
  }

  async function api(path, options) {
    options = options || {};
    if (!API_BASE || API_BASE.indexOf("REEMPLAZA-CON-TU-WORKER") !== -1) {
      throw new AdminError(
        0,
        "El panel no está configurado. Indica la URL del Worker en config.js.",
        false,
      );
    }

    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.token) headers.Authorization = "Bearer " + state.token;

    var fetchOptions = {
      method: options.method || "GET",
      headers: headers,
      cache: "no-store",
    };
    if (options.body !== undefined) fetchOptions.body = JSON.stringify(options.body);
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      fetchOptions.signal = AbortSignal.timeout(20000);
    }

    var response;
    try {
      response = await fetch(API_BASE + path, fetchOptions);
    } catch (error) {
      throw new AdminError(
        0,
        "No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.",
        false,
      );
    }

    var data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }

    if (!response.ok) {
      var message =
        data && typeof data.error === "string" && data.error
          ? data.error
          : "No se pudo completar la operación.";
      var isLogin = path === "/api/admin/login";
      var error = new AdminError(response.status, message, false, data);
      if (response.status === 401 && !isLogin) {
        expireSession();
        error.handled = true;
      }
      throw error;
    }
    return data || {};
  }

  function invitationStatus(status) {
    if (status === "used") return { label: "Completado", tone: "used" };
    if (status === "revoked") return { label: "Anulado", tone: "revoked" };
    if (status === "expired") return { label: "Caducado", tone: "expired" };
    return { label: "Disponible", tone: "active" };
  }

  function emailStatus(status) {
    if (status === "sent") return { label: "Aviso enviado", tone: "sent" };
    if (status === "failed") return { label: "Aviso no enviado", tone: "failed" };
    return { label: "Aviso pendiente", tone: "pending" };
  }

  function renderInvitations(list) {
    invitationsList.replaceChildren();
    if (!list.length) {
      invitationsList.append(createEl("p", "empty", "Todavía no has creado ningún enlace."));
      return;
    }
    list.forEach(function (invitation) {
      var info = invitationStatus(invitation.status);
      var article = createEl("article", "list-item");
      var main = createEl("div", "item-main");
      var heading = createEl("div", "item-heading");
      heading.append(
        createEl("strong", "item-title", invitation.label),
        createEl("span", "badge badge-" + info.tone, info.label),
      );

      var meta =
        "Creado: " + formatDate(invitation.createdAt) +
        " · Caduca: " + formatDate(invitation.expiresAt);
      if (invitation.usedAt) meta += " · Usado: " + formatDate(invitation.usedAt);
      if (invitation.revokedAt) meta += " · Anulado: " + formatDate(invitation.revokedAt);
      main.append(heading, createEl("p", "item-meta", meta));

      var actions = createEl("div", "item-actions");
      if (invitation.status === "active") {
        var revokeButton = createEl("button", "button danger small", "Anular");
        revokeButton.type = "button";
        revokeButton.dataset.action = "revoke-invite";
        revokeButton.dataset.id = invitation.id;
        actions.append(revokeButton);
      }

      article.append(main, actions);
      invitationsList.append(article);
    });
  }

  function renderCheckins(list) {
    checkinsList.replaceChildren();
    if (!list.length) {
      checkinsList.append(createEl("p", "empty", "Todavía no se ha recibido ningún check-in."));
      return;
    }
    list.forEach(function (checkin) {
      var mailInfo = emailStatus(checkin.emailStatus);
      var article = createEl("article", "list-item");
      var main = createEl("div", "item-main");
      var heading = createEl("div", "item-heading");
      heading.append(
        createEl("strong", "item-title", checkin.label),
        createEl("span", "badge badge-" + mailInfo.tone, mailInfo.label),
      );
      var travelers = checkin.travelerCount + (checkin.travelerCount === 1 ? " viajero" : " viajeros");
      main.append(
        heading,
        createEl("p", "item-meta", travelers + " · Recibido: " + formatDate(checkin.createdAt)),
      );

      var actions = createEl("div", "item-actions");
      var viewButton = createEl("button", "button secondary small", "Ver datos");
      viewButton.type = "button";
      viewButton.dataset.action = "view-checkin";
      viewButton.dataset.id = checkin.id;
      actions.append(viewButton);

      if (checkin.emailStatus !== "sent") {
        var notifyButton = createEl("button", "button secondary small", "Reintentar aviso");
        notifyButton.type = "button";
        notifyButton.dataset.action = "notify-checkin";
        notifyButton.dataset.id = checkin.id;
        actions.append(notifyButton);
      }

      var deleteButton = createEl("button", "button danger small", "Borrar");
      deleteButton.type = "button";
      deleteButton.dataset.action = "delete-checkin";
      deleteButton.dataset.id = checkin.id;
      actions.append(deleteButton);

      var details = createEl("div", "checkin-details");
      details.hidden = true;
      article.append(main, actions, details);
      checkinsList.append(article);
    });
  }

  function renderCheckinDetails(container, checkin) {
    container.replaceChildren();
    container.append(createEl("h3", "", "Datos de los viajeros"));
    var guests = Array.isArray(checkin.guests) ? checkin.guests : [];
    if (!guests.length) {
      container.append(createEl("p", "empty", "No hay viajeros en este check-in."));
      return;
    }
    guests.forEach(function (guest, index) {
      var card = createEl("section", "guest-card");
      card.append(createEl("h3", "guest-title", "Viajero " + (index + 1)));
      var grid = createEl("dl", "guest-grid");
      Object.keys(FIELD_LABELS).forEach(function (key) {
        var field = createEl("div", "guest-field");
        var value = key === "birth" ? formatBirthDate(guest[key]) : guest[key] || "—";
        field.append(
          createEl("dt", "", FIELD_LABELS[key]),
          createEl("dd", "", value),
        );
        grid.append(field);
      });
      card.append(grid);
      container.append(card);
    });
  }

  async function loadInvitations() {
    var data = await api("/api/admin/invitations");
    renderInvitations(Array.isArray(data.invitations) ? data.invitations : []);
  }

  async function loadCheckins() {
    var data = await api("/api/admin/checkins");
    renderCheckins(Array.isArray(data.checkins) ? data.checkins : []);
  }

  function markListsLoadError() {
    [checkinsList, invitationsList].forEach(function (list) {
      if (list.textContent.trim() === "Cargando…") {
        list.replaceChildren(
          createEl("p", "empty", "No se pudieron cargar los datos. Pulsa «Actualizar»."),
        );
      }
    });
  }

  async function refreshAll() {
    setBusy(refreshButton, true, "Actualizando…", "Actualizar");
    try {
      await Promise.all([loadCheckins(), loadInvitations()]);
    } catch (error) {
      if (!error.handled) {
        showNotice(error.message, "error");
        markListsLoadError();
      }
    } finally {
      setBusy(refreshButton, false, "", "Actualizar");
    }
  }

  function buildInviteMessage(link, expiresAt) {
    return (
      "Hola, para agilizar tu check-in en Casa Mugardos, abre este enlace personal y completa el formulario. " +
      "Caduca el " + formatDate(expiresAt) + " y solo puede usarse una vez:\n" +
      link +
      "\n\nGracias."
    );
  }

  function showNewInvite(data) {
    var invitation = data.invitation || {};
    state.currentInviteLink = data.link || "";
    state.currentInviteMessage = buildInviteMessage(state.currentInviteLink, invitation.expiresAt);
    inviteUrl.value = state.currentInviteLink;
    newInviteMeta.textContent =
      "Referencia: " + (invitation.label || "—") +
      " · Caduca: " + formatDate(invitation.expiresAt);
    whatsappButton.href = "https://wa.me/?text=" + encodeURIComponent(state.currentInviteMessage);
    newInvitePanel.hidden = false;
    if (typeof newInvitePanel.scrollIntoView === "function") {
      newInvitePanel.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }

  function legacyCopy(text) {
    var textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-1000px";
    textarea.style.left = "-1000px";
    document.body.append(textarea);
    textarea.focus();
    textarea.select();
    var copied = false;
    try {
      copied = document.execCommand("copy");
    } catch (error) {
      copied = false;
    }
    textarea.remove();
    return copied;
  }

  async function copyText(text, successMessage) {
    if (!text) return;
    try {
      if (
        window.isSecureContext &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(text);
        showNotice(successMessage, "success");
        return;
      }
    } catch (error) {
      // Probar el método clásico.
    }
    if (legacyCopy(text)) {
      showNotice(successMessage, "success");
      return;
    }
    window.prompt("Copia el texto manualmente:", text);
  }

  async function toggleCheckinDetails(button, id) {
    var article = button.closest(".list-item");
    if (!article) return;
    var details = article.querySelector(".checkin-details");
    if (!details) return;

    if (!details.hidden) {
      details.hidden = true;
      details.replaceChildren();
      button.textContent = "Ver datos";
      return;
    }

    button.disabled = true;
    button.textContent = "Cargando…";
    try {
      var data = await api("/api/admin/checkins/" + encodeURIComponent(id));
      renderCheckinDetails(details, data.checkin || {});
      details.hidden = false;
      button.textContent = "Ocultar datos";
    } catch (error) {
      button.textContent = "Ver datos";
      if (!error.handled) showNotice(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function resendEmail(button, id) {
    button.disabled = true;
    button.textContent = "Enviando…";
    try {
      var data = await api("/api/admin/checkins/" + encodeURIComponent(id) + "/notify", {
        method: "POST",
      });
      if (data.emailStatus === "sent") {
        showNotice("Aviso enviado correctamente a tu correo.", "success");
      } else if (data.emailStatus === "pending") {
        showNotice(
          "No se pudo enviar en este intento. Se volverá a intentar automáticamente en unos minutos.",
          "info",
        );
      } else {
        showNotice(
          "No se pudo enviar el aviso. Revisa la configuración del correo en el Worker.",
          "error",
        );
      }
      await loadCheckins();
    } catch (error) {
      button.disabled = false;
      button.textContent = "Reintentar aviso";
      if (!error.handled) showNotice(error.message, "error");
    }
  }

  async function deleteCheckinItem(button, id) {
    var confirmed = window.confirm(
      "¿Borrar definitivamente este check-in? Se eliminarán sus datos personales y el enlace asociado. Esta acción no se puede deshacer.",
    );
    if (!confirmed) return;
    button.disabled = true;
    button.textContent = "Borrando…";
    try {
      await api("/api/admin/checkins/" + encodeURIComponent(id), { method: "DELETE" });
      showNotice("Check-in y datos personales borrados definitivamente.", "success");
      await refreshAll();
    } catch (error) {
      button.disabled = false;
      button.textContent = "Borrar";
      if (!error.handled) showNotice(error.message, "error");
    }
  }

  async function revokeInvitation(button, id) {
    var confirmed = window.confirm("¿Anular este enlace? El cliente ya no podrá utilizarlo.");
    if (!confirmed) return;
    button.disabled = true;
    button.textContent = "Anulando…";
    try {
      await api("/api/admin/invitations/" + encodeURIComponent(id) + "/revoke", {
        method: "POST",
      });
      showNotice("Enlace anulado.", "success");
      await loadInvitations();
    } catch (error) {
      button.disabled = false;
      button.textContent = "Anular";
      if (!error.handled) showNotice(error.message, "error");
    }
  }

  loginForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    setLoginError("");
    var key = adminKey.value;
    if (!key) {
      setLoginError("Introduce la clave de acceso.");
      adminKey.focus();
      return;
    }
    setBusy(loginButton, true, "Entrando…", "Entrar");
    try {
      var data = await api("/api/admin/login", { method: "POST", body: { key: key } });
      state.token = data.token;
      storeToken(state.token);
      adminKey.value = "";
      loginView.hidden = true;
      dashboardView.hidden = false;
      logoutButton.hidden = false;
      checkinsList.replaceChildren(createEl("p", "empty", "Cargando…"));
      invitationsList.replaceChildren(createEl("p", "empty", "Cargando…"));
      await refreshAll();
    } catch (error) {
      setLoginError(error.message);
    } finally {
      setBusy(loginButton, false, "", "Entrar");
    }
  });

  createInviteForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    setCreateError("");
    var label = inviteLabel.value.trim();
    if (!label) {
      setCreateError("Escribe una referencia interna para identificar el enlace.");
      inviteLabel.focus();
      return;
    }
    setBusy(createInviteButton, true, "Creando…", "Crear enlace de 48 h");
    try {
      var data = await api("/api/admin/invitations", { method: "POST", body: { label: label } });
      inviteLabel.value = "";
      showNewInvite(data);
      showNotice("Enlace creado. Caduca en 48 horas.", "success");
      await loadInvitations();
    } catch (error) {
      if (!error.handled) setCreateError(error.message);
    } finally {
      setBusy(createInviteButton, false, "", "Crear enlace de 48 h");
    }
  });

  logoutButton.addEventListener("click", logout);
  refreshButton.addEventListener("click", refreshAll);
  copyLinkButton.addEventListener("click", function () {
    copyText(state.currentInviteLink, "Enlace copiado al portapapeles.");
  });
  copyMessageButton.addEventListener("click", function () {
    copyText(state.currentInviteMessage, "Mensaje de WhatsApp copiado al portapapeles.");
  });
  adminKey.addEventListener("input", function () {
    if (!loginError.hidden) setLoginError("");
  });
  inviteLabel.addEventListener("input", function () {
    if (!createError.hidden) setCreateError("");
  });

  checkinsList.addEventListener("click", function (event) {
    var button = event.target.closest("button[data-action]");
    if (!button) return;
    var action = button.dataset.action;
    var id = button.dataset.id;
    if (!id) return;
    if (action === "view-checkin") toggleCheckinDetails(button, id);
    else if (action === "notify-checkin") resendEmail(button, id);
    else if (action === "delete-checkin") deleteCheckinItem(button, id);
  });

  invitationsList.addEventListener("click", function (event) {
    var button = event.target.closest("button[data-action]");
    if (!button) return;
    if (button.dataset.action === "revoke-invite" && button.dataset.id) {
      revokeInvitation(button, button.dataset.id);
    }
  });

  if (state.token) {
    loginView.hidden = true;
    dashboardView.hidden = false;
    logoutButton.hidden = false;
    refreshAll();
  }
})();
