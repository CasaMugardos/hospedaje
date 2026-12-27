(function () {
  "use strict";

  var API_BASE = String(
    (window.CHECKIN_CONFIG && window.CHECKIN_CONFIG.apiBaseUrl) || "",
  ).replace(/\/+$/g, "");

  var formState = {
    count: 0,
    guests: [],
    page: 0,
    inviteToken: "",
    inviteValid: false,
    submitting: false,
  };

  var progress = document.getElementById("progress");
  var progressText = document.getElementById("progressText");
  var progressBar = document.getElementById("progressBar");
  var welcomePage = document.getElementById("welcomePage");
  var travelerPage = document.getElementById("travelerPage");
  var thankYouPage = document.getElementById("thankYouPage");
  var inviteStatus = document.getElementById("inviteStatus");
  var travelerCount = document.getElementById("travelerCount");
  var privacyAccepted = document.getElementById("privacyAccepted");
  var startButton = document.getElementById("startButton");

  function RequestError(status, code, message) {
    this.name = "RequestError";
    this.status = status;
    this.code = code || "";
    this.message = message;
  }
  RequestError.prototype = Object.create(Error.prototype);
  RequestError.prototype.constructor = RequestError;

  function friendlyServerError(status, message) {
    if (status >= 500 || status === 0) {
      return "El formulario no está disponible en este momento. Inténtalo de nuevo en unos minutos.";
    }
    return message || "No se pudo completar la operación. Inténtalo de nuevo.";
  }

  async function apiPost(path, payload) {
    if (!API_BASE || API_BASE.indexOf("REEMPLAZA-CON-TU-WORKER") !== -1) {
      throw new RequestError(
        0,
        "not_configured",
        "El formulario no está disponible en este momento. Contacta con el alojamiento.",
      );
    }

    var options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    };
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      options.signal = AbortSignal.timeout(20000);
    }

    var response;
    try {
      response = await fetch(API_BASE + path, options);
    } catch (error) {
      throw new RequestError(
        0,
        "network",
        "No se pudo conectar. Revisa tu conexión e inténtalo de nuevo.",
      );
    }

    var data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }

    if (!response.ok) {
      var serverMessage =
        data && typeof data.error === "string" ? data.error : "";
      throw new RequestError(
        response.status,
        data && typeof data.code === "string" ? data.code : "",
        friendlyServerError(response.status, serverMessage),
      );
    }
    return data || {};
  }

  function formatDate(timestamp) {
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

  function setInviteStatus(message, state) {
    if (!inviteStatus) return;
    inviteStatus.hidden = !message;
    inviteStatus.dataset.state = state || "checking";
    inviteStatus.textContent = message || "";
  }

  function totalPages() {
    return formState.count ? formState.count + 2 : 8;
  }

  function renderProgress(pageNumber) {
    var total = totalPages();
    var shown = Math.max(1, Math.min(total, pageNumber + 1));
    progress.max = total;
    progress.value = shown;
    progress.textContent = "Página " + shown + " de " + total;
    progressText.textContent = "Página " + shown + " de " + total;
    progressBar.style.width = (shown / total) * 100 + "%";
  }

  function showPage(pageNumber, element) {
    document.querySelectorAll(".page").forEach(function (page) {
      page.classList.remove("active");
    });
    element.classList.add("active");
    formState.page = pageNumber;
    renderProgress(pageNumber);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function travelerMarkup(number) {
    return (
      '<h1>Viajero ' + number + "</h1>" +
      '<h2>Datos del viajero</h2>' +
      '<form id="guestForm" novalidate>' +
        '<div class="question">' +
          '<p class="question-label"><label for="guestName">Nombre <span class="required">*</span></label></p>' +
          '<input id="guestName" name="name" placeholder="Nombre completo" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestSurname1">Primer apellido <span class="required">*</span></label></p>' +
          '<input id="guestSurname1" name="surname1" placeholder="Primer apellido" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestSurname2">Segundo apellido <span class="required">*</span></label></p>' +
          '<input id="guestSurname2" name="surname2" placeholder="Segundo apellido" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestBirth">Fecha de nacimiento <span class="required">*</span></label></p>' +
          '<input id="guestBirth" name="birth" type="date" required>' +
        "</div>" +
        '<div class="columns">' +
          '<div class="question">' +
            '<p class="question-label"><label for="guestNationality">Nacionalidad <span class="required">*</span></label></p>' +
            '<input id="guestNationality" name="nationality" placeholder="Nacionalidad" autocomplete="off" required>' +
          "</div>" +
          '<div aria-hidden="true"></div>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label">Sexo <span class="required">*</span></p>' +
          '<div class="sex-options" role="radiogroup" aria-label="Sexo">' +
            '<label class="sex-option"><input type="radio" name="sex" value="Mujer" required> Mujer</label>' +
            '<label class="sex-option"><input type="radio" name="sex" value="Hombre" required> Hombre</label>' +
            '<label class="sex-option"><input type="radio" name="sex" value="Otro" required> Otro</label>' +
          "</div>" +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestDocumentType">Tipo de documento <span class="required">*</span></label></p>' +
          '<select id="guestDocumentType" name="documentType" required>' +
            '<option value="">Selecciona una opción</option>' +
            '<option value="NIE (Extranjero)">NIE (Extranjero)</option>' +
            '<option value="NIF">NIF</option>' +
            '<option value="Pasaporte">Pasaporte</option>' +
            '<option value="Otro documento extranjero">Otro documento extranjero</option>' +
          "</select>" +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestDocument">Documento <span class="required">*</span></label></p>' +
          '<input id="guestDocument" name="document" placeholder="Nº del documento" autocomplete="off" required>' +
          '<div class="field-error" id="documentFeedback" aria-live="polite"></div>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestSupport">Soporte del documento <span class="required">*</span></label></p>' +
          '<input id="guestSupport" name="support" placeholder="Ej.: DNI, pasaporte" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestPhone">Teléfono <span class="required">*</span></label></p>' +
          '<input id="guestPhone" name="phone" type="tel" placeholder="Ej.: +34 600 000 000" autocomplete="off" required>' +
        "</div>" +
        '<h2 class="section-heading">Dirección del viajero</h2>' +
        '<div class="question">' +
          '<p class="question-label"><label for="guestAddress">Dirección <span class="required">*</span></label></p>' +
          '<input id="guestAddress" name="address" placeholder="Calle Nº" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestAddressExtra">Información adicional <span class="required">*</span></label></p>' +
          '<input id="guestAddressExtra" name="addressExtra" placeholder="Piso, bloque, puerta, escalera…" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestCountry">País <span class="required">*</span></label></p>' +
          '<input id="guestCountry" name="country" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestProvince">Provincia <span class="required">*</span></label></p>' +
          '<input id="guestProvince" name="province" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestMunicipality">Municipio <span class="required">*</span></label></p>' +
          '<input id="guestMunicipality" name="municipality" autocomplete="off" required>' +
        "</div>" +
        '<div class="question">' +
          '<p class="question-label"><label for="guestPostalCode">Código postal <span class="required">*</span></label></p>' +
          '<input id="guestPostalCode" name="postalCode" inputmode="numeric" autocomplete="off" required>' +
        "</div>" +
        '<div class="form-error" id="formError" role="alert" hidden></div>' +
        '<div class="submit-row">' +
          '<button type="button" class="secondary" id="backButton">Atrás</button>' +
          "<div>" +
            '<button type="button" id="nextButton"></button>' +
          "</div>" +
        "</div>" +
      "</form>"
    );
  }

  function isValidNif(value) {
    var nif = value.trim().toUpperCase().replace(/[\s-]/g, "");
    if (!/^\d{8}[A-Z]$/.test(nif)) return false;
    return "TRWAGMYFPDXBNJZSQVHLCKE"[Number(nif.slice(0, 8)) % 23] === nif.slice(-1);
  }

  function isValidNie(value) {
    var nie = value.trim().toUpperCase().replace(/[\s-]/g, "");
    if (!/^[XYZ]\d{7}[A-Z]$/.test(nie)) return false;
    var number = ({ X: "0", Y: "1", Z: "2" })[nie[0]] + nie.slice(1, 8);
    return "TRWAGMYFPDXBNJZSQVHLCKE"[Number(number) % 23] === nie.slice(-1);
  }

  function validateDocument(showMessage) {
    var typeField = document.getElementById("guestDocumentType");
    var input = document.getElementById("guestDocument");
    var message = document.getElementById("documentFeedback");
    var value = input.value.trim();
    var valid;
    if (typeField.value === "NIF") valid = isValidNif(value);
    else if (typeField.value === "NIE (Extranjero)") valid = isValidNie(value);
    else valid = value.length > 0;

    input.setAttribute("aria-invalid", String(!valid));
    message.textContent =
      showMessage && !valid
        ? typeField.value === "NIF" || typeField.value === "NIE (Extranjero)"
          ? "El número o su letra de control no son válidos."
          : "Completa este campo."
        : "";
    return valid;
  }

  function saveGuest() {
    var guestForm = document.getElementById("guestForm");
    if (!guestForm) return;
    var data = Object.fromEntries(new FormData(guestForm).entries());
    formState.guests[formState.page - 1] = data;
  }

  function restoreGuest(number) {
    travelerPage.innerHTML = travelerMarkup(number);
    var prior = formState.guests[number - 1];
    if (prior) {
      Object.keys(prior).forEach(function (name) {
        var value = prior[name];
        if (name === "sex") {
          travelerPage.querySelectorAll('input[name="sex"]').forEach(function (radio) {
            radio.checked = radio.value === value;
          });
        } else {
          var field = travelerPage.querySelector('[name="' + name + '"]');
          if (field) field.value = value;
        }
      });
    }

    var docType = document.getElementById("guestDocumentType");
    var docValue = document.getElementById("guestDocument");
    var backButton = document.getElementById("backButton");
    var nextButton = document.getElementById("nextButton");
    var formError = document.getElementById("formError");

    nextButton.textContent =
      number === formState.count ? "Enviar check-in" : "Siguiente →";

    docType.addEventListener("change", function () {
      docValue.setAttribute("aria-invalid", "false");
      document.getElementById("documentFeedback").textContent = "";
    });
    docValue.addEventListener("input", function () {
      if (docType.value === "NIF" || docType.value === "NIE (Extranjero)") {
        validateDocument(true);
      }
    });
    docValue.addEventListener("blur", function () {
      if (docType.value === "NIF" || docType.value === "NIE (Extranjero)") {
        validateDocument(true);
      }
    });

    backButton.addEventListener("click", function () {
      if (formState.submitting) return;
      saveGuest();
      if (formState.page === 1) {
        showPage(0, welcomePage);
      } else {
        var previous = formState.page - 1;
        restoreGuest(previous);
        showPage(previous, travelerPage);
      }
    });

    nextButton.addEventListener("click", async function () {
      if (formState.submitting) return;
      var guestForm = document.getElementById("guestForm");
      if (!guestForm.reportValidity()) return;
      if (!validateDocument(true)) {
        docValue.focus();
        return;
      }
      saveGuest();

      if (formState.page < formState.count) {
        var next = formState.page + 1;
        restoreGuest(next);
        showPage(next, travelerPage);
        return;
      }

      formState.submitting = true;
      formError.hidden = true;
      formError.textContent = "";
      backButton.disabled = true;
      nextButton.disabled = true;
      nextButton.textContent = "Enviando…";

      try {
        await apiPost("/api/checkin", {
          token: formState.inviteToken,
          travelerCount: formState.count,
          guests: formState.guests.slice(0, formState.count),
          privacyAccepted: privacyAccepted.checked === true,
        });

        // Limpiamos los datos personales de la página tras recibir confirmación.
        formState.guests = [];
        formState.inviteToken = "";
        formState.inviteValid = false;
        formState.submitting = false;
        travelerPage.innerHTML = "";
        try {
          window.history.replaceState({}, "", window.location.pathname);
        } catch (error) {
          // La URL conserva el enlace ya utilizado; no afecta al resultado.
        }
        showPage(formState.count + 1, thankYouPage);
      } catch (error) {
        formState.submitting = false;
        backButton.disabled = false;
        nextButton.disabled = false;
        nextButton.textContent = "Enviar check-in";
        var fatal = error.status === 404 || error.status === 409 || error.status === 410;
        var message = error.message;
        if (error.code === "used") {
          message =
            "Este enlace ya se ha utilizado. Si acabas de enviar el formulario, tus datos están recibidos; si no, solicita un nuevo enlace al alojamiento.";
        } else if (error.status === 0 && error.code === "network") {
          message =
            "No se pudo conectar. Tus datos siguen en este formulario: revisa la conexión y pulsa «Enviar check-in» de nuevo.";
        }
        if (fatal) {
          backButton.disabled = true;
          nextButton.disabled = true;
          formState.inviteValid = false;
        }
        formError.textContent = message;
        formError.hidden = false;
        formError.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    });
  }

  async function validateInvite() {
    var token = formState.inviteToken;
    if (!token) {
      setInviteStatus(
        "Este formulario solo puede abrirse desde el enlace personal que te ha enviado Casa Mugardos. Si no lo tienes, pide uno nuevo al alojamiento.",
        "error",
      );
      return;
    }

    travelerCount.disabled = true;
    privacyAccepted.disabled = true;
    startButton.disabled = true;
    setInviteStatus("Comprobando el enlace…", "checking");

    try {
      var data = await apiPost("/api/invite/validate", { token: token });
      formState.inviteValid = true;
      travelerCount.disabled = false;
      privacyAccepted.disabled = false;
      startButton.disabled = false;
      setInviteStatus(
        "Enlace válido. Puedes completar el check-in hasta el " +
          formatDate(data.expiresAt) +
          ".",
        "ok",
      );
    } catch (error) {
      formState.inviteValid = false;
      var message = error.message;
      if (error.status === 0 && error.code === "network") {
        message =
          "No se pudo conectar para comprobar el enlace. Revisa tu conexión y recarga la página.";
      }
      setInviteStatus(message, "error");
    }
  }

  travelerCount.addEventListener("change", function () {
    if (formState.page === 0) {
      var selected = Number(travelerCount.value);
      var total = selected ? selected + 2 : 8;
      var shown = 1;
      progress.max = total;
      progress.value = shown;
      progressText.textContent = "Página " + shown + " de " + total;
      progress.textContent = "Página " + shown + " de " + total;
      progressBar.style.width = (shown / total) * 100 + "%";
    }
  });

  startButton.addEventListener("click", function () {
    if (!formState.inviteValid || formState.submitting) return;
    var count = Number(travelerCount.value);
    if (!count) {
      travelerCount.reportValidity();
      travelerCount.focus();
      return;
    }
    if (!privacyAccepted.checked) {
      privacyAccepted.reportValidity();
      privacyAccepted.focus();
      return;
    }
    if (formState.count !== count) {
      formState.guests = [];
    }
    formState.count = count;
    restoreGuest(1);
    showPage(1, travelerPage);
  });

  formState.inviteToken = String(
    new URLSearchParams(window.location.search).get("invite") || "",
  ).trim();
  renderProgress(0);
  validateInvite();
})();
