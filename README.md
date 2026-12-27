# Casa Mugardos · Check-in digital

Implementación lista para desplegar. Sustituye el envío de los datos por WhatsApp por un formulario con enlaces personales de 48 horas, un panel privado para el propietario y un aviso por correo cuando se completa un check-in.

> **Estado:** funcionando de extremo a extremo. Web publicada en GitHub Pages, Worker y base de datos D1 en Cloudflare y aviso por correo con Resend probado y recibido en `kioskeiro@gmail.com`. Falta completar la política de privacidad antes de usar el formulario con clientes reales.

## Estado de este despliegue

- **Web:** <https://casamugardos.github.io/hospedaje/>.
- **Repositorio:** <https://github.com/CasaMugardos/hospedaje>.
- **Worker:** <https://casa-mugardos-checkin.casamugardos.workers.dev>.
- **Correo:** Resend configurado y aviso real recibido en `kioskeiro@gmail.com`.
- **Pendiente:** completar y revisar `public/privacidad.html` (datos fiscales del titular y retirada del aviso de borrador).

## Cómo funciona

```text
Cliente (recibe un enlace por WhatsApp)
        │
        ▼
GitHub Pages  ·  public/index.html
        │  POST /api/checkin
        ▼
Cloudflare Worker  ·  worker/src/index.js
        ├── valida el enlace de invitación
        ├── cifra los datos personales
        ├── guarda el check-in en D1
        └── envía un aviso por correo al propietario
                    │
                    ▼
             kioskeiro@gmail.com
          (sin datos personales; solo te avisa)

Tú ──► GitHub Pages · public/admin.html
       └── inicio de sesión con clave ──► Worker ──► D1
                                         (descifra solo al pulsar «Ver datos»)
```

- **El cliente no necesita tu clave.** Recibe un enlace personal con un token aleatorio de 256 bits, que caduca a las 48 horas y solo puede usarse una vez. Desde ese enlace solo puede ver y completar su formulario.
- **El panel del propietario** está en `admin.html`. La clave se verifica en el Worker, nunca en el HTML. La sesión dura 8 horas, se guarda solo en la pestaña y se puede cerrar a mano.
- **Los datos personales se guardan cifrados** con AES-256-GCM. La clave de cifrado es un secreto del Worker. En D1 no se guardan nombres, documentos, direcciones ni teléfonos en claro. El token de invitación tampoco se guarda en claro: solo su hash SHA-256.
- **El aviso por correo no lleva datos personales:** solo la referencia interna, el número de viajeros, la fecha/hora y un enlace al panel. El detalle se consulta en el panel.
- **Si falla el envío del correo**, el check-in ya está guardado y no se pierde. El Worker comprueba cada 5 minutos los avisos pendientes y los reintenta con espera creciente hasta 5 intentos; el panel también tiene un botón «Reintentar aviso».
- **No hay cookies de analítica, publicidad ni seguimiento.** La web no carga fuentes, scripts ni imágenes de terceros.

## Vista previa

<p align="center">
  <img src="docs/capturas/formulario-movil.png" alt="Formulario de check-in en un móvil" width="255">
  &nbsp;&nbsp;
  <img src="docs/capturas/panel.png" alt="Panel privado con un check-in de prueba y sus datos descifrados bajo demanda" width="610">
</p>

*Capturas realizadas durante las pruebas locales, con datos ficticios.*

## Estructura

```text
public/                       ← esto es lo único que se publica en GitHub Pages
  index.html                  formulario para el cliente
  admin.html                  panel privado del propietario
  privacidad.html             borrador de política de privacidad (¡completar!)
  config.js                   URL pública del Worker (sin secretos)
  assets/                     CSS y JavaScript del formulario y del panel
  images/mugardos-ria.svg     ilustración provisional de portada
  favicon.svg
worker/                       ← backend que se despliega en Cloudflare
  src/index.js                API, seguridad, cifrado y correo
  migrations/0001_init.sql    tablas de D1
  wrangler.toml               configuración del Worker y variables públicas
  .dev.vars.example           ejemplo de variables para desarrollo local
tests/                        pruebas automáticas de la API y del navegador
scripts/serve-public.mjs      servidor local para probar la web
docs/capturas/                capturas de ejemplo con datos ficticios
.github/workflows/pages.yml   publicación automática de public/ en GitHub Pages
legacy/checkin-original-whatsapp.html   cuestionario original, no se publica
```

El cuestionario original se conserva en `legacy/` solo como referencia. La versión nueva está en `public/index.html`.

## Antes de publicar: lo que tienes que completar

1. **Datos legales en `public/privacidad.html`.** Sustituye `[NIF DEL TITULAR]`, `[DOMICILIO COMPLETO DEL ALOJAMIENTO]` y elige el proveedor de correo que uses en el apartado de destinatarios. Hay un aviso amarillo al principio del documento que debes eliminar cuando esté revisado. **No publiques el formulario con datos reales hasta que la política esté completa y revisada.** No es asesoramiento jurídico.
2. **Clave de acceso del panel, secreto de sesión y clave de cifrado.** Se generan en el paso 4 y se guardan en tu gestor de contraseñas, nunca en el repositorio. Si pierdes o cambias `DATA_ENCRYPTION_KEY` después de tener check-ins, los datos cifrados anteriores dejarán de poder descifrarse.
3. **Proveedor de correo.** El proyecto usa **Resend** por defecto en modo de prueba sin dominio: la cuenta se crea con `kioskeiro@gmail.com` y los avisos se envían desde `onboarding@resend.dev` a ese mismo correo. Para un negocio en producción es recomendable verificar un dominio propio y usarlo como remitente. También se admite Brevo (ver más abajo).
4. **URL de GitHub Pages y URL del Worker.** Hay que ponerlas en `worker/wrangler.toml`, `public/config.js` y en la lista de orígenes permitidos. Los pasos lo indican.

En este Windows, si PowerShell se queja de que no puede ejecutar `npm.ps1`, usa `npm.cmd` en lugar de `npm` y `npx.cmd` en lugar de `npx`.

## Puesta en marcha

### 1. Crear el repositorio y obtener la URL de GitHub Pages

Necesitas una cuenta de GitHub y un repositorio (por ejemplo, `checkin`). En planes gratuitos, el repositorio puede tener que ser público; no contiene secretos ni datos reales.

Crea el repositorio vacío en GitHub y, desde esta carpeta, sube el proyecto a la rama `main`. La carpeta todavía no es un repositorio Git; estos comandos lo inicializan:

```bash
git init -b main
git add .
git commit -m "Check-in digital de Casa Mugardos"
git remote add origin https://github.com/TU_USUARIO/TU_REPOSITORIO.git
git push -u origin main
```

También puedes usar GitHub Desktop: añade esta carpeta como repositorio local, crea el repositorio en tu cuenta y publica la rama `main`.

Después, en GitHub:

1. Entra en **Settings → Pages**.
2. En **Build and deployment → Source**, elige **GitHub Actions**.
3. Ve a la pestaña **Actions**, abre **«Publicar web en GitHub Pages»** y pulsa **Run workflow** si no se ha ejecutado ya.
4. Cuando termine, anota la URL que aparece. Normalmente será:

   `https://TU_USUARIO.github.io/TU_REPOSITORIO/`

Si el repositorio se llama `TU_USUARIO.github.io`, la URL será `https://TU_USUARIO.github.io/`.

El flujo de trabajo solo publica la carpeta `public/`. El Worker se despliega aparte en Cloudflare. Al principio la web mostrará que el formulario no está disponible porque aún falta configurar el Worker; es normal.

### 2. Crear la base de datos D1 y configurar el Worker

Requisitos: Node.js 20 o superior y una cuenta gratuita de Cloudflare.

```bash
npm install
npx wrangler login
npx wrangler d1 create casa-mugardos-checkin
```

El último comando muestra un `database_id`. Cópialo en `worker/wrangler.toml`, sustituyendo los ceros de `database_id = "00000000-0000-0000-0000-000000000000"`.

En el mismo archivo, revisa estas variables:

```toml
OWNER_EMAIL = "kioskeiro@gmail.com"
PUBLIC_BASE_URL = "https://TU_USUARIO.github.io/TU_REPOSITORIO"
ALLOWED_ORIGINS = "https://TU_USUARIO.github.io"
INVITE_TTL_HOURS = "48"
ADMIN_SESSION_HOURS = "8"
EMAIL_PROVIDER = "resend"
EMAIL_FROM_NAME = "Casa Mugardos"
EMAIL_FROM_ADDRESS = "onboarding@resend.dev"
```

- `PUBLIC_BASE_URL` es la URL de la web **sin barra final**. Se usa para construir los enlaces que envías a los clientes y el enlace al panel dentro del correo.
- `ALLOWED_ORIGINS` es solo el origen de la web: esquema + dominio, **sin la ruta del repositorio**. Ejemplo: si la web está en `https://ana.github.io/checkin/`, aquí va `https://ana.github.io`. Puedes dejar también los orígenes locales separados por comas para desarrollar: `https://ana.github.io,http://localhost:8788,http://127.0.0.1:8788`.
- Si más adelante usas un dominio propio, pon ese dominio en `PUBLIC_BASE_URL` y su origen en `ALLOWED_ORIGINS`, y vuelve a desplegar el Worker.

### 3. Configurar el correo

#### Opción A: Resend sin dominio propio (la opción por defecto)

1. Crea una cuenta en [Resend](https://resend.com/) usando **`kioskeiro@gmail.com`**. Es importante usar ese correo: en modo de prueba, Resend solo entrega en la dirección de la cuenta.
2. Crea una clave de API en Resend.
3. En `worker/wrangler.toml` deja los valores por defecto:

   ```toml
   EMAIL_PROVIDER = "resend"
   EMAIL_FROM_NAME = "Casa Mugardos"
   EMAIL_FROM_ADDRESS = "onboarding@resend.dev"
   ```

4. Cuando llegue el paso 4, guarda la clave de API como secreto `EMAIL_API_KEY`.

Con `onboarding@resend.dev` no necesitas dominio ni verificar un remitente. Es la forma más rápida de empezar y sirve para este caso porque el único destinatario es `kioskeiro@gmail.com`, la propia cuenta. El remitente visible será «Casa Mugardos» con la dirección `onboarding@resend.dev`.

Para producción es recomendable verificar un dominio propio en Resend (registros DNS que te indique), cambiar `EMAIL_FROM_ADDRESS` por `avisos@tudominio.com` y volver a desplegar el Worker. Así el remitente transmite más confianza y mejora la entrega.

#### Opción B: Brevo (remitente verificado sin dominio propio)

1. Crea una cuenta en [Brevo](https://www.brevo.com/) usando `kioskeiro@gmail.com`.
2. Verifica el remitente `kioskeiro@gmail.com` desde la sección de remitentes/dominios de Brevo y pulsa el enlace de verificación que te llegue al correo.
3. Crea una clave de API en la sección de SMTP y API.
4. En `worker/wrangler.toml` cambia:

   ```toml
   EMAIL_PROVIDER = "brevo"
   EMAIL_FROM_ADDRESS = "kioskeiro@gmail.com"
   ```

5. Guarda la clave como `EMAIL_API_KEY` en el paso 4 y vuelve a desplegar.

> **Recomendación:** con Brevo, verifica también un dominio propio (DKIM/SPF) y usa un remitente como `avisos@tudominio.com`. Con una dirección de Gmail la entregabilidad es más frágil y el aviso puede acabar en spam.

### 4. Generar secretos y desplegar el Worker

Genera tres valores aleatorios diferentes. Ejecuta esto en una terminal y guarda el resultado en tu gestor de contraseñas:

```bash
node -e "const c=require('node:crypto'); console.log('ADMIN_ACCESS_KEY='+c.randomBytes(24).toString('base64url')); console.log('SESSION_SECRET='+c.randomBytes(32).toString('base64url')); console.log('DATA_ENCRYPTION_KEY='+c.randomBytes(32).toString('base64'));"
```

Guarda cada secreto en Cloudflare. El comando te pedirá el valor; pega solo lo que va después del signo `=` de cada línea:

```bash
npx wrangler secret put ADMIN_ACCESS_KEY --config worker/wrangler.toml
npx wrangler secret put SESSION_SECRET --config worker/wrangler.toml
npx wrangler secret put DATA_ENCRYPTION_KEY --config worker/wrangler.toml
npx wrangler secret put EMAIL_API_KEY --config worker/wrangler.toml
```

- `ADMIN_ACCESS_KEY` es la clave que usarás para entrar en el panel. Usa la aleatoria generada, no una frase fácil de adivinar. Debe tener al menos 24 caracteres.
- `SESSION_SECRET` firma las sesiones del panel.
- `DATA_ENCRYPTION_KEY` cifra los datos personales de los viajeros. **Haz copia de seguridad y no la cambies una vez haya check-ins**, salvo que sepas que vas a perder el acceso a los antiguos.
- `EMAIL_API_KEY` es la clave de Resend o Brevo, según el proveedor elegido.

Aplica las tablas a la base de datos remota:

```bash
npm run db:migrate:remote
```

Despliega el Worker:

```bash
npm run worker:deploy
```

El comando te dará una URL parecida a:

`https://casa-mugardos-checkin.TU_SUBDOMINIO.workers.dev`

Cópiala.

Cada vez que cambies variables en `worker/wrangler.toml` tienes que volver a ejecutar `npm run worker:deploy`.

### 5. Conectar la web con el Worker y publicar

Edita `public/config.js` y sustituye la URL de ejemplo por la URL real del Worker (sin barra final al final):

```js
apiBaseUrl: "https://casa-mugardos-checkin.TU_SUBDOMINIO.workers.dev",
```

La política de seguridad de las páginas ya permite conexiones a `https://*.workers.dev`. Si usas un dominio propio para el Worker, añade ese dominio a `connect-src` en las etiquetas CSP de `public/index.html`, `public/admin.html` y `public/privacidad.html`.

Sube el cambio a GitHub:

```bash
git add .
git commit -m "Configurar URL del Worker"
git push
```

El flujo de trabajo de GitHub Actions volverá a publicar la web. Cuando termine, abre:

- Panel: `https://TU_USUARIO.github.io/TU_REPOSITORIO/admin.html`
- Formulario sin enlace: `https://TU_USUARIO.github.io/TU_REPOSITORIO/` (mostrará que hace falta un enlace personal).

### 6. Probar el flujo completo

1. Entra en el panel con la clave `ADMIN_ACCESS_KEY`.
2. Escribe una referencia interna, por ejemplo `Reserva 12 · 24–30 diciembre` (sin nombres ni datos personales), y pulsa **Crear enlace de 48 h**.
3. Copia el enlace y envíalo por WhatsApp al cliente. Puedes usar **Copiar mensaje de WhatsApp** o **Abrir en WhatsApp**.
4. Rellena el formulario desde el móvil con datos de prueba. Al terminar debe aparecer «¡Listo!» y el enlace ya no debe permitir otro envío.
5. Comprueba que llega un correo a `kioskeiro@gmail.com` con la referencia y el número de viajeros, sin nombres, documentos ni direcciones. Si no llega, mira en spam y en el panel: el estado del aviso será «Aviso pendiente» o «Aviso no enviado» y podrás pulsar **Reintentar aviso**.
6. Vuelve al panel, pulsa **Actualizar**, abre **Ver datos** y comprueba que se muestran los datos. Prueba **Borrar** con el check-in de prueba.

Si el correo no sale, revisa en Cloudflare los logs en tiempo real:

```bash
npx wrangler tail --config worker/wrangler.toml
```

## Uso diario

1. Abre el panel privado y entra con tu clave.
2. Crea un enlace para cada reserva, con una referencia interna sin datos personales.
3. Copia el enlace o el mensaje y envíalo por WhatsApp al cliente. El enlace caduca a las 48 horas, solo sirve una vez y es personal: no lo reutilices ni lo publiques.
4. Cuando el cliente termine, recibirás un correo con la referencia, el número de viajeros y la fecha/hora. Entra al panel para ver el detalle.
5. Cuando ya no necesites conservar los datos, pulsa **Borrar** en el check-in. Se eliminan de la base de datos el check-in y su enlace. Los avisos de correo no contienen datos personales.
6. Si un enlace no se ha usado y quieres invalidarlo, pulsa **Anular**. Por seguridad, el token no se vuelve a mostrar después de crearlo; si pierdes el enlace, anula la invitación y crea otra.

En un ordenador compartido, pulsa **Cerrar sesión** al terminar. La sesión caduca a las 8 horas y se borra al cerrar la pestaña.

## Privacidad y cumplimiento

- El formulario recoge datos de identidad y contacto (nombre, apellidos, fecha de nacimiento, nacionalidad, sexo, documento, soporte, teléfono y dirección). Están cifrados en la base de datos y solo se descifran al pulsar **Ver datos** en el panel.
- La web no incluye analítica ni cookies de seguimiento. El panel usa `sessionStorage` solo para mantener la sesión de la pestaña.
- El correo de aviso se envía al propietario y no incluye los datos del viajero. Aun así, **no pongas nombres ni datos personales en la referencia interna**, porque esa referencia sí aparece en el correo.
- Debes completar y revisar `public/privacidad.html`, indicar el proveedor de correo real y la información sobre conservación, destinatarios y derechos. Cloudflare y tu proveedor de correo (Resend o Brevo) actúan como encargados del tratamiento; comprueba sus condiciones y, si corresponde, suscribe los contratos de tratamiento de datos.
- El plazo de conservación debe ajustarse a la normativa aplicable al registro de viajeros. Borra los check-ins que ya no necesites. Para dudas legales concretas, consulta con un asesor.

## Seguridad: qué está protegido y qué no

- **GitHub Pages es estático.** El archivo `admin.html` se puede descargar, pero no contiene datos ni la clave. Los datos solo los devuelve el Worker tras verificar una sesión firmada. No pongas nunca datos, contraseñas ni claves en `public/`.
- Los enlaces de invitación son credenciales de un solo uso. Quien tenga un enlace sin usar puede completar ese check-in; por eso caducan a las 48 horas y conviene enviarlos solo al cliente.
- La clave del panel no está en el código. Se guarda como secreto cifrado en Cloudflare y se compara en el servidor. Los intentos fallidos se limitan a 8 por IP cada 15 minutos.
- Los datos personales se cifran con AES-256-GCM y la clave se guarda como secreto del Worker. El token de invitación se guarda solo como hash SHA-256.
- La API comprueba origen, sesión, formato, tamaños y todos los campos en el servidor. Los navegadores no pueden leer las respuestas desde otros orígenes gracias a CORS y a la política CSP.
- No hay recuperación automática de la clave del panel ni del correo. Si pierdes `ADMIN_ACCESS_KEY`, puedes cambiarla con `wrangler secret put`; si pierdes `DATA_ENCRYPTION_KEY`, los datos cifrados existentes dejarán de leerse.
- Este proyecto no presenta el check-in automáticamente a la Policía Nacional ni tramita el parte de viajeros. Solo guarda los datos y te avisa. La comunicación con las autoridades sigue siendo tu responsabilidad.

## Pruebas locales

Las pruebas no usan tus cuentas reales ni envían correos de verdad: levantan un Worker local con D1 local y un proveedor de correo simulado.

```bash
npm test
```

Comprueba, entre otras cosas: CORS y cabeceras, login y límite de intentos, creación y caducidad de enlaces de 48 horas, validación de datos, cifrado en D1 (comprueba directamente la base de datos), aviso sin datos personales, reintento automático del correo, anulación y borrado.

```bash
npm run test:e2e
```

Necesita Chrome o Edge instalado. Recorre la interfaz real: login, creación del enlace, formulario de dos viajeros, confirmación, panel privado, detalle bajo demanda y enlaces usados. En Windows, si el navegador está en una ruta distinta, puedes indicarla con la variable `BROWSER_PATH`. Las capturas se guardan en `tests/.tmp/screenshots/`.

### Desarrollo manual (opcional)

1. Copia `worker/.dev.vars.example` a `worker/.dev.vars` y rellena los valores. Ese archivo está en `.gitignore` y no se sube.
2. Aplica las migraciones locales: `npm run db:migrate:local`.
3. Arranca el Worker: `npm run worker:dev`.
4. En otra terminal, arranca la web: `npm run web:dev`.
5. Abre `http://127.0.0.1:8788/admin.html` e inicia sesión con la clave de `worker/.dev.vars`.

En local, `public/config.js` detecta `localhost`/`127.0.0.1` y usa `http://127.0.0.1:8787` como API.

## Límites y notas

- No se ha desplegado nada en GitHub ni en Cloudflare, y no se ha enviado ningún correo real. Hace falta crear las cuentas y ejecutar los pasos.
- El envío por WhatsApp es manual: crear el enlace, copiar el mensaje y pulsarlo en WhatsApp. No se usa la API de WhatsApp Business ni tiene coste de API.
- Los planes gratuitos de Cloudflare, Resend o Brevo pueden cambiar sus límites. Para un alojamiento pequeño suelen ser suficientes; para un volumen alto, revisa los límites vigentes.
- GitHub Pages no protege con contraseña el HTML del panel; la protección real está en la API del Worker y en el cifrado de los datos.
- La portada actual es una ilustración provisional (`public/images/mugardos-ria.svg`). Puedes sustituirla por una foto propia.
