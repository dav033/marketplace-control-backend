# Marketplace Control
# proovedores

Panel interno para revisar proveedores candidatos, campañas de contacto y formularios recibidos.

## Arranque local

```bash
npm install
copy .env.example .env
npm run dev
```

Sin `DATABASE_URL`, la interfaz usa datos de demostración y sigue permitiendo revisar el flujo visual.

En esta sesión el panel está corriendo en `http://127.0.0.1:4321/` conectado al PostgreSQL remoto. La contraseña del usuario técnico no se guardó en el proyecto; para reiniciar el panel hay que inyectar `DATABASE_URL` desde un gestor de secretos o una variable de entorno segura.

## Separación frontend / backend

Este repositorio es solo el backend: sirve `/api/**` y `/t/:token`, y no contiene ninguna página
(`.astro`). El panel completo vive en un repositorio aparte,
[`marketplace-control-frontend`](https://github.com/dav033/marketplace-control-frontend),
desplegado en Vercel. Se comunican por HTTP: el frontend pide a `/api/v1/*` de este backend
autenticándose con `BACKEND_SERVICE_TOKEN`, y este backend no sirve ni conoce ninguna página del
panel.

```bash
npm run dev   # backend -> http://127.0.0.1:4321 (solo API)
```

Para levantar el panel en local, clona el repo del frontend aparte y sigue su propio README.

### Por qué el frontend tiene un proxy

Los scripts de las páginas del panel llaman a rutas del mismo origen (`/api/ai/curation`,
`/api/campaigns`…). Con el panel en Vercel esas rutas no existen ahí, así que el repo del frontend
tiene un proxy (`src/pages/api/[...path].ts`) que reenvía cualquier `/api/*` a este backend
**añadiendo el token del lado del servidor**. Las alternativas —llamar al backend desde el navegador
o reescribir cada `fetch`— obligan a CORS y dejan el token de servicio a la vista en el JavaScript de
la página.

### Dominios

`FRONTEND_URL` en este backend es obligatorio: `/t/:token` registra el clic del correo y redirige al
formulario del panel, que ya no se sirve desde aquí. Sin esa variable, el proveedor acaba en un 404.

## PostgreSQL

`sql/schema.sql` crea el esquema `marketplace` de forma idempotente. El esquema ya fue aplicado en la instancia EC2 de marketplace y sus tablas fueron verificadas.

Para conectar la aplicación, define `DATABASE_URL` con la credencial guardada en el servidor. No la subas al repositorio ni la uses con prefijo `PUBLIC_`.

## Datos cargados

Primer lote importado desde `C:\Users\davidt\Downloads\omnisend-playground\leads_barranquilla.csv`: 25 proveedores de Barranquilla, 25 fuentes y 9 contactos. Los contactos quedaron con `consent_status = unknown`; no son elegibles para campañas hasta obtener consentimiento.

## Flujos MVP

- `/proveedores`: candidatos, búsqueda, estados e importación estricta del TSV de 20 columnas de curaduría (incluye reputación multiplataforma y categorías adicionales).
- `/proveedores/:id`: evidencia y siguiente acción.
- `/mayoristas`: quién puede vender globos en Venezuela, desde Google Maps vía Serper (6 créditos por categoría y ciudad). Se guardan los que interesan o son dudosos como vendedores de globos o artículos de fiesta (`src/lib/wholesale-relevance.ts`). Viven en `marketplace.wholesalers` (`sql/wholesalers.sql`), fuera de campañas, mensajes y resumen; las categorías están en `src/lib/wholesale-catalog.ts`.
- Contactos de mayoristas: tras cada búsqueda (o con `POST /api/wholesalers` `{action:'find_contacts'}`) un trabajo en segundo plano, uno a la vez, juzga los guardados sin veredicto y busca correo y WhatsApp de los que interesan en su web, Linktree e Infoguía; solo si no sale correo hace una búsqueda Serper (1 crédito por negocio, tope por corrida `WHOLESALE_CONTACT_MAX_CREDITS`, 50). Cada contacto lleva nivel A/B/C y la página de origen. Lo que no terminó queda pendiente para la siguiente corrida. No consulta Instagram ni envía mensajes. Los «no interesa» no se listan, salvo que haya conversación o estén marcados como interesados.
- Distribuidores: desde `/mayoristas` se seleccionan negocios, se revisa el nombre propuesto y sale en lote la presentación de Sempertex (`src/lib/distributor-intro.ts`), con opción de probarla en un número propio; quien acepta responde tres preguntas, deja su correo y queda «por contactar» en `marketplace.distributor_leads` (`sql/distributors.sql`). El cierre incluye el formulario si `DISTRIBUTOR_FORM_URL` es una URL https. Tope diario: `DISTRIBUTOR_DAILY_INVITE_LIMIT` (30).
- Contestadores y correo: las respuestas automáticas (`src/lib/distributor-auto.ts`) no cuentan como respuesta. Con `DISTRIBUTOR_AUTO_REPLY_ENABLED=true` se contestan una sola vez. Con `DISTRIBUTOR_EMAIL_FALLBACK_ENABLED=true` y un buzón (Microsoft 365 por Graph, `DISTRIBUTOR_GRAPH_*`, o SMTP), si ninguna persona contesta en `DISTRIBUTOR_EMAIL_AFTER_HOURS` (4) sale la presentación por correo (`src/lib/distributor-email.ts`, cada 5 min, máx. 20/día), solo a negocios «interesa» invitados con el respaldo ya encendido. Las bajas pedidas por correo las gestiona quien lea el buzón. Variables en `deploy/marketplace-control.env.example`.
- `/t/:token`: registra clic con token opaco y envía al formulario.
- `/registro/:token`: formulario público con consentimiento separado.
- `/formularios`: bandeja de respuestas para revisión humana.
- `/campanas`: composición y envío por Omnisend con confirmación explícita; solo se muestran contactos con consentimiento de marketing concedido y sin supresión.
- Gemini: el panel permite escoger ciudad y categoría, genera una vista previa de curaduría, separa empresas para correo corporativo de empresas para WhatsApp, valida el TSV localmente y solo importa proveedores como `candidate` después de una confirmación explícita.

La primera versión no convierte un correo público en permiso de marketing: los contactos descubiertos por curaduría quedan en `unknown`. Solo el formulario público con la casilla de marketing marcada los vuelve elegibles para una campaña.

## Agente de conversación (WhatsApp)

Cuando un proveedor contesta por WhatsApp, lo atiende un agente que conversa libremente: no hay
guion ni orden de preguntas. Vive en `src/lib/conversation-agent.ts` y usa la API de Gemini
(`GEMINI_API_KEY`, modelo `GEMINI_CHAT_MODEL`, por defecto `gemini-3.5-flash-lite`), ~1.5-3 s por
respuesta. El chat de prueba del panel pasa por el mismo motor (`conversation-runner.ts`).

- **Personalizado:** en cada turno recibe la ficha del proveedor que dejó la curaduría (reputación
  por plataforma, zona, Instagram, web, por qué nos interesó), una guía de qué importa en su
  categoría, lo ya anotado y los últimos 40 mensajes.
- **Libre:** nada es obligatorio. Lo que el proveedor cuenta se anota con la herramienta
  `anotar_datos`, que valida cada campo con las reglas del formulario web; una persona del equipo
  completa lo que falte. Para guardar solo hacen falta el nombre del negocio y la autorización.
- **La autorización la decide el código:** el agente solo puede pedirla (`pedir_autorizacion`); el
  texto legal lo añade el código y el sí o el no se leen del mensaje literal (`readConsentReply`).
  Con el sí, la ficha se guarda antes de que el agente conteste.
- **Seguimiento:** guardar no cierra la conversación. El agente conoce el estado de la revisión y,
  si el proveedor cambia algo, actualiza la ficha mientras esté en `new`/`reviewing` (con el antes y
  el después en `audit_log`).
- **Límites:** las bajas ("no me escriban") se atienden antes del modelo. El agente no tiene más
  herramientas que esas tres: no lee disco, no navega ni consulta la base.

### Simular un contacto desde el panel

"Simular WhatsApp" (en la lista de proveedores y en su ficha) abre WhatsApp con `id: <proveedor>`
hacia el número de Happia. Al enviarlo, el sistema responde como si le hubiera escrito primero a ese
proveedor: la misma invitación que recibe el proveedor real y la conversación reiniciada con su
ficha precargada. Desde ahí, quien prueba contesta en el papel del proveedor. Cada nuevo `id: ...`
reinicia la conversación, así que se pueden probar varios proveedores desde un mismo teléfono.

Funciona desde cualquier número. Para restringirlo, `WHATSAPP_SIMULATION_NUMBERS` con la lista de
números separados por comas; `off` lo desactiva. La ficha que resulte se guarda con
`consent_source = 'whatsapp-simulacion'` y no cambia el estado del proveedor real; decir "no me
interesa" en una simulación no bloquea el número.

### Contacto saliente y estados

Desde la tabla de proveedores se eligen uno, varios, los visibles o los primeros 10 y se les manda
la plantilla aprobada (`WHATSAPP_OUTREACH_TEMPLATE`, hoy `invitacion_happia_2`) por
`POST /api/whatsapp/outreach` (tandas de 50, detrás del Basic Auth del panel y respetando el cupo).
Cada proveedor guarda en `providers.whatsapp_status` en qué punto está:

`mensaje_enviado` → `conversacion_iniciada` (contestó) → `conversacion_aceptada` (mostró interés) →
`inscrito`; o `conversacion_rechazada` (dijo que no antes de aceptar conversar) y `rechazado` (aceptó
conversar pero no la inscripción, o comportamiento inadecuado). Lo clasifica el agente con sus
herramientas y las transiciones las decide `src/lib/conversation-status.ts`; cada cambio queda en
`audit_log` (`whatsapp.status_changed`).

### El cupo de invitaciones: ritmo diario y pool semanal

Meta sube o baja el cupo de una cuenta según su calidad, y la calidad baja cuando la gente bloquea o
reporta: gastarlo de golpe el primer día es la forma rápida de que lo recorten. Pero un número fijo
por día desperdicia la semana, porque los días sin candidatos listos no se recuperan nunca. Por eso
el cupo tiene tres topes, cada uno con un trabajo distinto:

| Variable | Por defecto | Qué hace |
|---|---|---|
| `WHATSAPP_DAILY_OUTREACH_LIMIT` | 30 | **El ritmo**: lo que sale en 24 h sin tocar el pool. |
| `WHATSAPP_WEEKLY_OUTREACH_LIMIT` | 7 × el diario (210) | **El presupuesto**: nada puede pasarse de aquí. |
| `WHATSAPP_DAILY_OUTREACH_BURST` | 2 × el diario (60) | **El techo de un día** tomando prestado del pool. |
| `WHATSAPP_QUOTA_EPOCH` | sin valor | **Desde cuándo cuenta.** Lo enviado antes de ese instante no resta. |

Un día puede pasarse del ritmo mientras quede pool, hasta el techo: así un día con muchos candidatos
listos recupera lo que no se envió en los días flojos — eso es "tomar prestado". El techo existe para
que un día con el pool intacto no dispare la semana entera de una sentada, que es justo lo que hunde
la calidad de la cuenta. Un valor ilegible en cualquiera de las tres no ensancha el cupo: se cae al
de respaldo; y el techo se recorta solo para no quedar por debajo del ritmo ni por encima del
presupuesto semanal.

Las dos ventanas son **móviles** —últimas 24 h y últimos 7 días, contadas sobre
`providers.whatsapp_sent_at`—, así que el pool se recupera solo y no hay día de reinicio en el que se
pierda lo no usado.

Eso también quiere decir que **subir el ritmo no borra lo ya enviado**: los envíos del ritmo anterior
siguen restando hasta que la ventana pase por encima de ellos. Para empezar de cero se pone
`WHATSAPP_QUOTA_EPOCH` con un instante ISO-8601 (`2026-09-29T14:30:00Z`) y lo anterior deja de contar.
No borra nada: `whatsapp_sent_at` sigue siendo el historial de cuándo se contactó a cada proveedor, y
lo único que cambia es desde dónde cuenta el cupo. Se apaga solo — pasados 7 días queda por detrás de
las dos ventanas y deja de restar. Un valor ilegible o en el futuro se ignora: es el único ajuste que
ensancha el cupo, así que equivocarse tiene que contar de más. Mientras esté activo,
`GET /api/whatsapp/outreach` lo devuelve en `desde` y el panel lo dice en el tooltip del cupo. Un envío rechazado por cupo devuelve `DAILY_LIMIT_REACHED` (se puede reintentar
mañana) o `WEEKLY_LIMIT_REACHED` (hay que esperar a que la ventana corra). `GET /api/whatsapp/outreach`
devuelve el desglose que pinta el panel: `disponibles` es lo que se puede enviar ahora mismo, partido
en `base` (del ritmo) y `prestado` (del pool), más `semana` con el estado del presupuesto. La
aritmética está aislada en `computeAllowance` y se prueba sin base de datos en
[`scripts/whatsapp-quota.test.ts`](scripts/whatsapp-quota.test.ts).

**Modo prueba:** con `WHATSAPP_REDIRECT_ALL_TO`, todo mensaje que sale va a ese número. Los estados
se guardan igual (es lo que se prueba) y quedan marcados `test: true` en `audit_log`; las fichas que
salgan se guardan como prueba y no inscriben al proveedor. Antes de escribir a proveedores reales:
quitar la variable y limpiar los estados de prueba.

## Envío de campañas (Omnisend)

El envío real de campañas (`/api/campaigns`, `sendCampaign` en `src/lib/campaigns.ts`) y la prueba QA
(`/api/campaigns/qa-test`) usan exclusivamente **Omnisend**; no hay ninguna dependencia de AWS SES en
el código (el SDK `@aws-sdk/client-sesv2` fue removido de `package.json`).

Cada destinatario recibe contenido único (su propio enlace de registro con token de tracking), y
Omnisend no tiene un endpoint de "correo transaccional suelto": el envío real crea una plantilla y un
borrador de campaña por destinatario (`importEmailTemplate` + `createEmailCampaignDraft`) y lo entrega
con `sendEmailCampaignTest` (el único endpoint de Omnisend que acepta una lista explícita de
direcciones en vez de un segmento de audiencia). Con un lote de N contactos esto crea N campañas en el
panel de Omnisend; es intencional, no un error.

Variables relevantes: `OMNISEND_API_KEY`, `OMNISEND_SENDER_NAME`, `OMNISEND_SENDER_EMAIL` (remitente
verificado en la cuenta; `info@happia.co` es el que ya está verificado), `OMNISEND_REPLY_TO_EMAIL`
(opcional), y `QA_TEST_RECIPIENTS`/`QA_TEST_RECIPIENT` para la prueba QA.

## Seguridad pendiente antes de producción

- Configurar `ADMIN_ACCESS_KEY` y terminar autenticación por roles/sesiones.
- Cambiar el fallback `sslip.io` por `marketplace.sempertex.com` cuando el DNS real apunte a una Elastic IP estable.
- Configurar rebotes, quejas, bajas y lista de supresión del lado de Omnisend.
- Eliminar la regla antigua del Security Group cuando ya no sea necesaria; durante esta sesión se añadió `204.199.82.34/32` a 22 y 5432 para acceso temporal.

## Curaduría con Claude Code

El agente de curaduría lanza el CLI de Claude Code con `spawn`. Tres detalles del arranque no son
opcionales y hay pruebas que los protegen:

- `stdio[0]` va en `'ignore'`. Cerrar stdin con `.end()` depende de un turno libre del event loop y,
  con el servidor ocupado, el CLI alcanza a escribir `Warning: no stdin data received in 3s` en
  stderr. Ese aviso es informativo: el CLI continúa y termina con código 0.
- `--strict-mcp-config` evita cargar los servidores MCP de la cuenta. Sin él, cada proceso arranca
  con 197 herramientas en vez de 30 y tarda ~1.7s más.
- `--allowedTools` **no restringe nada**: es una lista de auto-aprobación. La restricción real es
  `--disallowedTools`, que aquí deniega `Task` (para que el agente no cree sus propios subagentes),
  `Bash`, `Write` y el resto de herramientas locales.

Cuando el CLI se queda sin turnos, el evento `result` llega con `subtype: "error_max_turns"`,
`is_error: true` y **sin** campo `result`. Ese caso se reporta como `CLAUDE_CODE_MAX_TURNS`; nunca se
debe atribuir el fallo al contenido de stderr.

Cada ejecución escribe una línea JSON `curation.claude_run` con job, escaneo, PID, comando sin
secretos, duración, conteo de WebSearch/WebFetch, último evento, código de salida y motivo del fallo.

### Proveedor alterno: Codex CLI

Con `CURATION_PROVIDER=codex` (`.env`), la curaduría lanza `codex exec --json` en vez de Gemini o
Claude Code. Detalles del arranque:

- El prompt viaja por **stdin** (`.write()` + `.end()`), nunca por argv: así el argv de Codex solo
  contiene literales fijos (`model`, `reasoningEffort`) y el texto libre de la curaduría no puede
  romper el comando. Sin stdin, Codex se queda esperando `Reading additional input from stdin...`.
- En Windows, `codex` se instala como shim `.cmd` y Node no puede ejecutarlo directamente
  (`EINVAL`); hace falta `shell: true`. Eso solo es seguro porque `model` y `reasoningEffort` se
  validan contra una lista blanca (`SAFE_CODEX_TOKEN`) antes de entrar al argv: Node no escapa los
  argumentos cuando `shell` está activo.
- El sandbox `--sandbox read-only` es el equivalente a `--disallowedTools`: impide que el agente
  escriba archivos o ejecute comandos; Codex no tiene una lista de herramientas denegadas explícita.
- Codex expone una sola herramienta de búsqueda web (`web_search`) con dos acciones —`search` y
  `open_page`— en vez de `WebSearch`/`WebFetch` separadas. Por eso el descubrimiento amplio en dos
  fases con subagentes (Barranquilla · Comida y Bebida) sigue siendo exclusivo de Claude Code; Codex
  siempre usa la investigación de un solo turno.
- `CODEX_MODEL` y `CODEX_REASONING_EFFORT` (por defecto `gpt-5.6-luna` y `medium`) se pasan como
  `-m` y `-c model_reasoning_effort="..."`. El fallo real llega en el evento `turn.failed` o en un
  `error` de nivel superior, con el detalle anidado como una cadena JSON dentro de `message`.
- Codex usa un prompt propio (`codexPrompt`, en inglés, distinto del prompt compartido en español de
  Gemini/Claude Code). Con esfuerzo `medium` y el prompt compartido, el agente no verificaba
  reputación antes de responder (buscaba poco y devolvía "Sin dato" aunque el dato existiera
  públicamente). `codexPrompt` añade un protocolo obligatorio y numerado: antes de incluir cualquier
  candidato, hacer una búsqueda dedicada solo para su reputación (no basta con la búsqueda general de
  descubrimiento), y solo usar "Sin dato" si esa búsqueda dedicada realmente no encuentra nada. Con
  esto, `medium` confirma reputación real en ~65s por escaneo quality-comparable a `xhigh` (~7 min)
  para categorías con reputación pública (ej. restaurantes). Para categorías sin reputación pública
  estructurada (ej. artistas/orquestas), sigue devolviendo "Sin dato" correctamente tras buscarlo: eso
  es el comportamiento esperado de `validateCurationBatch` (`src/lib/curation.ts`), no una falla del
  prompt.
- El mismo protocolo también corrigió un bug de formato: el prompt original decía que el ID debía
  tener el patrón `ABC-CC-###` sin aclarar que "ABC" era un placeholder, y el modelo lo copiaba
  literal (`ABC-02-001`, `ABC-02-002`, ...) en vez de generar tres letras propias por negocio. El
  prompt de Codex ahora lo prohíbe explícitamente y da un ejemplo concreto.

### Comandos

```bash
npm test                          # pruebas de validación, conteo y runner (lanza el CLI real)
npm run test:unit                 # solo las pruebas puras, sin red
npm run curation:smoke -- "Barranquilla" "Comida y Bebida" 20
npm run curation:release-blacklist -- "Barranquilla" "Comida y Bebida"          # simulación
npm run curation:release-blacklist -- "Barranquilla" "Comida y Bebida" --apply  # libera
```

`SKIP_CLI_TESTS=1` omite las pruebas que lanzan el binario de Claude Code.

### Lista negra

Un candidato rechazado no se vuelve a buscar. La excepción son los motivos que describen un fallo de
la herramienta de investigación, no del negocio: `not_returned_by_verification`, `pending_reputation_review`
y `missing_review_disclosure`. Estos solo bloquean dentro de la misma ejecución (`run_id`) y se pueden
reintentar en la siguiente. Al prompt solo viajan nombres; las URLs, los códigos y los motivos se
quedan en la base de datos y los aplica el servidor.

### Estándar de reputación

Un candidato listo necesita **calificación mínima 4.5 y 30 reseñas exactas en una sola plataforma**,
sin distinción por tipo de proveedor (`src/lib/curation.ts`). Nivel A = 50+ reseñas; Nivel B = 30-49
o reputación combinada.

**El operador puede cambiar el mínimo por búsqueda** (calificación y reseñas en el formulario de
"Traer proveedores"). Ese umbral viaja al prompt, al filtro del lote, al validador
(`parseCurationTsv(tsv, { minRating, minReviews })`) y a la importación (el panel lo manda con el
lote). Antes el validador tenía 4.5 fijo y un negocio de 4.0 con 40 reseñas salía "rechazado" aunque
la búsqueda lo hubiera traído a propósito con mínimo 3.5. Sin umbral explícito rige el estándar.

**El objetivo de una búsqueda son negocios que cumplen**, no filas: la corrida encadena escaneos
(hasta 12) hasta juntar `targetCount` candidatos aceptados con contacto, y solo se rinde antes tras 3
escaneos seguidos sin un negocio nuevo válido. Cada escaneo pide al agente lo que falta (mínimo 8,
máximo 20 por lote) en vez de "entre 3 y 8" fijos. Las filas en revisión se muestran detrás de las
válidas y no cuentan para el objetivo. Medido en Cartagena · Comida y Bebida con mínimo 3.5 y 30:
20 válidos en 5 escaneos y 294 s, 20 más en revisión, 0 llamadas a Places.

**Reputación combinada:** si ninguna plataforma sola llega a 30 reseñas, el candidato igual pasa si
2 o más plataformas con calificación 4.5+ suman **60 o más** reseñas combinadas. Esto vive en la
columna 19 del TSV, "Reputación Multiplataforma" (`Plataforma:Calificación:Reseñas;...`), que registra
TODAS las plataformas encontradas, no solo la mejor. La justificación debe decir "reputación
combinada" y el total exacto cuando aplica este camino; si no, `invalid_curation_reason` la rechaza.

**Sin reputación verificable no se aprueba, pero tampoco se pierde.** Una fila con calificación o
reseñas en "Sin dato" ya no se descarta en el filtro de umbral: se conserva, el validador la marca
`pending_reputation_review` y el panel la muestra como "Requiere revisión". El importador nunca la
acepta hasta que alguien confirme la cifra. Antes desaparecía en silencio (52 de 72 filas retiradas
en el benchmark de 10 categorías eran "sin dato", no "no cumple").

**Contacto comprobado en el sitio antes de aprobar (`src/lib/contact-verify.ts`):** una fila solo
queda válida si el correo o el móvil que dice el agente aparecen publicados en el sitio del negocio
(portada y páginas de contacto). Se acepta también un buzón genérico del propio dominio con MX;
nunca un buzón de RR. HH. o contabilidad, uno personal no publicado, ni uno de otro dominio. Si la
fuente es un perfil en redes o un agregador, o el sitio bloquea robots, el contacto queda "no
comprobado". La fila conserva sus datos y baja a revisión con el motivo (`contact_unverified`); al
importar se vuelve a comprobar, porque el lote llega del navegador y pudo editarse. Auditado antes de
existir este paso: el agente acertaba el contacto de forma comprobable en ~2 de cada 3 filas.
`CURATION_SKIP_CONTACT_VERIFY=1` lo apaga solo en la curaduría (medición), nunca en la importación.

Medido con este paso integrado (Cartagena, estándar 4.5/30, objetivo 10, Gemini, 2026-09-22):

| Categoría | Escaneos | s | Filas | Aceptadas | Contacto confirmado en 2.ª lectura | Places |
|---|---|---|---|---|---|---|
| Comida y Bebida | 4 | 272 | 20 | 10 | 10/10 | 0 |
| Fotografía y Video | 9 | 538 | 18 | 8 (la ciudad se agotó) | 8/8 | 0 |
| Lugar | 3 | 251 | 20 | 10 | 10/10 | 0 |

De las 30 filas en revisión: 19 sin calificación pública, 8 con contacto no comprobado (3 sitios
que bloquean robots, 2 móviles distintos al publicado, 2 correos de otro dominio o personales, 1
sitio caído) y 3 hoteles con solo teléfono fijo. Límite conocido: si el agente cita un portal como
fuente (p. ej. cartagenadeindias.travel), el correo del portal pasa la comprobación.

**Pista autodeclarada:** si el sitio del negocio publica `aggregateRating` en JSON-LD, la cifra se
anota en la justificación como "Pista sin verificar". No toca las columnas de calificación: la fila
sigue en revisión, pero quien revisa sabe dónde mirar.

**Instagram ausente:** el validador acepta tanto "Sin Redes" como "Sin dato" en la columna
Instagram. Gemini usa el segundo aunque el prompt pida el primero, y con la regla estricta tumbaba
lotes enteros con reputación y contacto válidos (medido en producción el 2026-09-22: 10 de 10).

### Google Places: apagado por defecto

Google Maps renderiza su calificación con JavaScript y no la expone como texto rastreable, así que
ningún prompt la consigue; la API oficial (Text Search) sí la devuelve estructurada
(`src/lib/google-places.ts` para una fila concreta, `src/lib/places-harvest.ts` para cosechar una
categoría). **Pero cuesta más de lo que decía este README.** Los campos que pide el código
(`rating`, `userRatingCount`, `nationalPhoneNumber`, `websiteUri`) pertenecen al SKU **Text Search
Enterprise**, y Google factura cada petición al SKU más alto de los campos solicitados. Precios
verificados en la tabla oficial el 2026-09-22 (tramo 0–100k al mes):

| SKU de Text Search | Campos que lo activan (los que usamos) | Gratis al mes | Después |
|---|---|---|---|
| Essentials (IDs only) | `places.id`, `nextPageToken` | 10.000 | sin cargo en este tramo |
| Pro | `displayName`, `formattedAddress`, `businessStatus`, `primaryType`, `googleMapsUri` | 5.000 | USD 32 / 1.000 |
| **Enterprise** | **`rating`, `userRatingCount`, `nationalPhoneNumber`, `websiteUri`** | **1.000** | **USD 35 / 1.000** |
| Enterprise + Atmosphere | `reviews`, `editorialSummary`, … | 1.000 | USD 40 / 1.000 |

No existe un SKU más barato que devuelva `rating`. Una búsqueda del panel podía lanzar hasta 10
escaneos × 4 consultas de cosecha, más hasta 4 búsquedas por fila sin reputación: el cupo gratuito
se agotaba en una tarde (incidente de 2026-09: ~150.000 COP en el proyecto `happia-provider-ia`).

Por eso ahora toda petición a `places.googleapis.com` pasa por una única puerta
(`src/lib/places-gate.ts`) y la clave, por sí sola, no activa nada:

| Variable | Efecto |
|---|---|
| `GOOGLE_PLACES_API_KEY` | Necesaria, pero **no suficiente**. |
| `GOOGLE_PLACES_OPT_IN=1` | Opt-in explícito. Sin él, cero peticiones aunque haya clave. |
| `GOOGLE_PLACES_KILL_SWITCH=1` | Interruptor de emergencia: apaga todo, gana sobre el opt-in. |
| `GOOGLE_PLACES_MAX_REQUESTS` | Tope duro de peticiones por proceso y día UTC (por defecto 50; un valor ilegible cierra la puerta). El contador vive en memoria y se reinicia con el proceso. |
| `CURATION_DISABLE_PLACES=1` / `CURATION_DISABLE_HARVEST=1` | Interruptores de medición, como antes; solo tienen efecto si la puerta está abierta. |

Cada intento se cuenta: `curation.places_request` cuando sale, `curation.places_request_blocked`
(con el motivo) cuando no, y cada escaneo escribe `curation.places_mode` con el estado de la puerta.
`GET /api/health` devuelve los contadores del día (`attempted`, `performed`, `blocked`,
`blockedByReason`). `POST /api/providers/harvest` responde 503 con el motivo cuando la puerta está
cerrada. El flujo normal de curaduría funciona sin Places: el agente descubre (Gemini lee la calificación de
Google en sus resultados de búsqueda) y lo que no trae cifra queda en revisión.

```bash
# Benchmark sin Places (4 categorías fijas, comprueba que no salió ninguna petición)
CURATION_PROVIDER=claude-code node --experimental-strip-types --import ./scripts/ts-resolver.mjs \
  scripts/bench-no-places.ts "Barranquilla" 5 salida.json
```

La ficha de proveedor (`/proveedores/:id`) y la lista (`/proveedores`) muestran el desglose de
reputación por plataforma leyendo `marketplace.provider_sources`, que guarda una fila por plataforma
observada (no solo la principal).
