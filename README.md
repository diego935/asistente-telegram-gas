# Asistente Personal en Telegram (GAS + Gemini + Cloudflare Workers)

Asistente personal **serverless a coste 0 €** en Telegram que conecta la API de **Gemini** (con modelo principal + *fallback* automático) con **Google Workspace** (Calendar, Gmail, Google Tasks, Drive, Docs y Sheets) utilizando **Google Apps Script (GAS)** como backend modular y **Cloudflare Workers** como proxy de entrada.

Soporta texto, imágenes (incluyendo **tickets de compra**), notas de voz/audio y documentos PDF. Combina **comandos rápidos a 0 tokens con botones inline**, **automatizaciones programadas**, un **sistema de roles (RBAC)** para compartir funciones concretas con otras personas sin exponer datos privados y **Function Calling (Tool Calling)** bajo demanda.

---

## 📑 Tabla de contenidos

 1. [Funcionalidades clave](#funcionalidades-clave)
 2. [Decisiones de arquitectura y por qué cada pieza](#decisiones-de-arquitectura-y-por-qu%C3%A9-cada-pieza)
 3. [Cómo funciona cada módulo](#c%C3%B3mo-funciona-cada-m%C3%B3dulo)
 4. [Flujo de paquetes y comunicación entre APIs](#flujo-de-paquetes-y-comunicaci%C3%B3n-entre-apis)
 5. [Comandos rápidos (0 tokens) y sistema de roles (RBAC)](#comandos-r%C3%A1pidos-0-tokens-y-sistema-de-roles-rbac)
 6. [Endpoints y variables de entorno](#endpoints-y-variables-de-entorno)
 7. [Cómo funciona el Tool Calling (Function Calling)](#c%C3%B3mo-funciona-el-tool-calling-function-calling)
 8. [Guía de instalación paso a paso](#gu%C3%ADa-de-instalaci%C3%B3n-paso-a-paso)
 9. [Estructura del repositorio](#estructura-del-repositorio)
10. [Limitaciones conocidas y cómo mitigarlas](#limitaciones-conocidas-y-c%C3%B3mo-mitigarlas)

---

## Funcionalidades clave

* **Arquitectura modular (5 archivos `.gs` + Worker):** separación clara entre configuración/cuotas, interfaz de Telegram, motor de Gemini, integraciones de Workspace y tareas programadas.
* **Sistema de roles genéricos (RBAC):** permisos granulares configurables en `00_Config.gs` y asignables desde Telegram con `/roles`. Si escribe un usuario desconocido, el propietario recibe una tarjeta con botones para asignarle un rol o bloquearlo. Historial, memoria y límites diarios completamente aislados por `chat_id`.
* **Google Tasks nativo:** gestión de tareas mediante la API oficial de **Google Tasks**, sincronizada con el móvil y con botones para tachar o posponer desde Telegram.
* **Universidad y seguimiento de plazos por rango:** filtrado de correos bajo la etiqueta `Universidad`, extracción de fechas bajo demanda (`📅 Extraer fechas` / `📌 Seguir plazo`) y cuenta atrás unificada (`/entregas` y `/examenes`) con soporte para **rangos de fechas** (`FechaInicio` y `FechaLimite`, indicando cuándo abre y cuándo cierra cada plazo).
* **Gastos, tickets y suscripciones:** envío de foto de ticket con extracción automática y botones (`Personal` / `Compartido` / `Descartar`), balance compartido entre roles autorizados y pestaña `Suscripciones` con apunte automático el día de cobro y aviso 3 días antes en renovaciones anuales/semestrales.
* **Cierre nocturno + puente de alarma (MacroDroid):** resumen nocturno a 0 tokens con tareas sin tachar (`➡️ Pasar a mañana`) y propuesta de alarma según el primer evento del día siguiente, exponiendo un endpoint `GET /alarm` protegido en el Worker para automatizar el reloj de Android.
* **Resiliencia y telemetría (`/cuota` y `/estado`):** reintentos y *fallback* automático de modelo en Gemini; reintentos y troceado automático (>4.000 caracteres) en Telegram; registro diario de peticiones, tokens (`usageMetadata`), llamadas HTTP y tiempo de triggers.

---

## Decisiones de arquitectura y por qué cada pieza

| Componente | ¿Por qué se usa? | Alternativa descartada y motivo |
| :--- | :--- | :--- |
| **Telegram Bot API** | Interfaz gratuita, multiplataforma, con botones inline (`callback_query`), notas de voz, fotos y PDFs sin crear una app propia. | WhatsApp Business API (más compleja de configurar, requiere verificación y plantillas). |
| **Cloudflare Workers (Proxy)** | Telegram **no sigue redirecciones HTTP `302`** y exige un `200 OK` rápido; de lo contrario reintenta en bucle. El Worker valida `X-Telegram-Bot-Api-Secret-Token`, responde `200 OK` inmediato y reenvía el JSON a GAS en segundo plano (`ctx.waitUntil`). Además protege el endpoint `GET /alarm` para MacroDroid. | Apuntar Telegram directamente a `/exec` de Google Apps Script (errores `302` y mensajes duplicados). |
| **Google Apps Script (GAS)** | Ejecución gratuita en la nube con **acceso nativo y autenticado** a Calendar, Gmail, Tasks, Drive, Docs y Sheets sin gestionar servidores ni OAuth manual. | Servidor Node.js/Python (requiere hosting, renovación de tokens OAuth y mantenimiento). |
| **Gemini + Fallback automático** | Baja latencia, soporte multimodal nativo (audio/imagen/PDF) y *Function Calling*. Si el modelo principal devuelve `429`/`5xx`, reintenta y salta automáticamente a `FALLBACK_MODEL`. | Cargar todos los datos de Workspace en cada prompt o depender de un único modelo sin respaldo. |
| **Comandos y Triggers a 0 tokens** | Las vistas rápidas (`/hoy`, `/tareas`, `/uni`, `/entregas`, `/examenes`, `/gastos`, `/cuota`), los resúmenes y las alertas se construyen con código puro en GAS, sin gastar cuota de IA. | Llamar a Gemini para cada recordatorio o consulta rutinaria. |
| **`PropertiesService` + Secrets** | Separa el código de las credenciales (`TELEGRAM_TOKEN`, `GEMINI_API_KEY`, `TELEGRAM_SECRET`, etc.), permitiendo versionar el proyecto en Git de forma segura. | Constantes escritas en el código fuente (riesgo de filtración de claves). |

---

## Cómo funciona cada módulo

El proyecto divide la lógica en **6 archivos** con responsabilidades acotadas:

1. **`cloudflare-worker/worker.js` (Proxy de entrada):** recibe el webhook de Telegram (`POST /`), valida el secreto en cabecera, responde `200 OK` al instante y reenvía el payload a Apps Script en segundo plano. También expone `GET /alarm` protegido con `X-Alarm-Secret` para que MacroDroid consulte la alarma del día siguiente sin exponer la URL de Apps Script.
2. **`00_Config.gs` (Configuración, RBAC, Cuotas y Base de datos):** centraliza constantes, modelos de Gemini, definición de roles (`ROLE_DEFINITIONS`), telemetría diaria de consumo (`/cuota`), registro de logs y la creación/mantenimiento automático de la hoja de cálculo en Google Sheets con sus 6 pestañas:
   * `Gastos` y `GastosCompartidos` (movimientos y balance).
   * `Suscripciones` (pagos recurrentes y renovaciones).
   * `Plazos` (cuenta atrás con `FechaInicio` opcional y `FechaLimite`).
   * `Memoria` (datos persistentes aislados por usuario).
   * `Logs` (auditoría de errores y eventos del sistema).
3. **`01_Telegram.gs` (Interfaz, Seguridad y Botones):** contiene `doGet` (alarma) y `doPost` (mensajes y `callback_query`). Aplica el control de acceso por roles, evita duplicados con `LockService`, resuelve los comandos rápidos a 0 tokens, gestiona todos los botones inline (confirmaciones, tareas, correos, roles) y envía mensajes con reintentos y troceado automático si superan los 4.000 caracteres.
4. **`02_Gemini.gs` (Motor de IA y Tool Calling):** construye el catálogo de herramientas filtrado según los permisos del usuario, gestiona el historial conversacional aislado por `chat_id` en `CacheService`, descarga adjuntos multimedia (<10 MB a base64), ejecuta el bucle de *Function Calling* (hasta 5 rondas) con reintentos y *fallback* automático, e incluye el extractor de fechas/rangos de correos bajo demanda.
5. **`03_Workspace.gs` (Integraciones con Google):** encapsula toda la interacción con Google Workspace: multi-calendario y disponibilidad ciega para invitados, Google Tasks API, lógica de rangos y cuenta atrás de `Plazos`, lectura y borradores en Gmail, notas en Drive/Docs y gestión de gastos, tickets y suscripciones.
6. **`04_Triggers.gs` (Automatizaciones programadas):** ejecuta sin intervención del usuario ni consumo de IA el resumen diario, el resumen semanal, el cierre nocturno (con cálculo de alarma para el día siguiente), el apunte automático de suscripciones y el chequeo cada 15 minutos de eventos próximos y correos prioritarios/Universidad.

---

## Flujo de paquetes y comunicación entre APIs

### Ciclo de mensajes y botones en Telegram

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuario (Telegram)
    participant TG as Telegram Bot API
    participant CF as Cloudflare Worker
    participant GAS as Google Apps Script (doPost)
    participant AI as Gemini API (+ Fallback)
    participant WS as Google Workspace<br/>(Calendar/Tasks/Gmail/Drive/Sheets)

    U->>TG: Envía texto / voz / foto / PDF o pulsa botón
    TG->>CF: POST / (Header: X-Telegram-Bot-Api-Secret-Token)

    alt Token secreto inválido
        CF-->>TG: 403 Forbidden
    else Token secreto válido
        CF-->>TG: 200 OK inmediato (evita 302 y reintentos)
        CF->>GAS: POST env.GAS_WEBAPP_URL (ctx.waitUntil)

        Note over GAS: Valida RBAC por chat_id, ignora bots<br/>y duplicados (LockService). Registra cuota.

        alt Comando rápido (0 tokens) o Callback (botón)
            GAS->>WS: Consulta/actualiza Workspace directamente
            GAS->>TG: sendMessage / editMessageText (con troceado >4000 chars)
        else Mensaje normal o multimedia (IA)
            opt Incluye foto / audio / PDF
                GAS->>TG: GET /getFile + descarga binario (< 10 MB -> Base64)
            end
            GAS->>TG: POST /sendChatAction (action: "typing")
            GAS->>AI: POST generateContent (prompt + historial aislado + tools filtradas por rol)

            loop Máximo 5 rondas (Tool Calling)
                AI-->>GAS: functionCall(s)
                GAS->>TG: Renueva "typing"
                GAS->>WS: Ejecuta acción permitida al rol
                WS-->>GAS: Resultado JSON
                GAS->>AI: Reenvía functionResponse
            end

            AI-->>GAS: Respuesta final (+ usageMetadata)
            GAS->>TG: POST /sendMessage (con reintentos)
        end
        TG-->>U: Muestra la respuesta en el chat
    end
```

### Flujo de tareas programadas y puente de alarma (0 tokens)

```mermaid
flowchart LR
    T1(["Trigger cada 15 min<br/>revisarAlertasProximas()"]) --> C1["Calendar (próximas horas)<br/>+ Gmail (Universidad / VIP)"]
    C1 --> M["Telegram sendMessage<br/>(botones +15 min / Leer / Seguir plazo)"]

    T2(["Trigger mañana<br/>enviarResumenDiario()"]) --> C2["Calendar (hoy) + Tasks +<br/>Plazos próximos + Suscripciones"]
    C2 --> M

    T3(["Trigger domingos<br/>enviarResumenSemanal()"]) --> C3["Calendar (7 días) + Tasks +<br/>Plazos y gastos"]
    C3 --> M

    T4(["Trigger noche<br/>enviarCierreNocturno()"]) --> C4["Tareas pendientes +<br/>1.er evento de mañana"]
    C4 --> M

    MD(["MacroDroid (Android)<br/>GET /alarm"]) --> CF["Cloudflare Worker<br/>(valida X-Alarm-Secret)"]
    CF --> GAS["GAS doGet(?action=alarm)"]
    GAS --> MD
```

---

## Comandos rápidos (0 tokens) y sistema de roles (RBAC)

### Comandos disponibles en Telegram

| Comando | Qué hace | Coste IA |
| :--- | :--- | :---: |
| `/hoy` | Resumen del día: eventos, tareas pendientes y plazos que abren hoy/mañana o cierran en ≤ 3 días. | 0 tokens |
| `/tareas` | Lista de Google Tasks pendientes con botones para tachar al momento. | 0 tokens |
| `/uni` | Últimos correos de la etiqueta `Universidad` con botones `📖 Leer` y `📅 Extraer fechas`. | 0 tokens\* |
| `/entregas` | Cuenta atrás unificada (hoja `Plazos` con rangos + Tasks con fecha + Calendar) con badges de estado (`Abre`, `Abierto`, `Cierra`, `HOY`). | 0 tokens |
| `/examenes` | Igual que `/entregas`, filtrado exclusivamente a exámenes, parciales, controles y defensas. | 0 tokens |
| `/gastos` | Resumen de gastos del mes (personales y balance compartido si aplica). | 0 tokens |
| `/memoria` | Muestra los datos persistentes guardados en la hoja `Memoria` para ese chat. | 0 tokens |
| `/cuota` | Telemetría diaria: peticiones/tokens de Gemini por modelo y rol, llamadas HTTP y tiempo de triggers frente al límite de 90 min/día. | 0 tokens |
| `/estado` | Diagnóstico rápido del sistema (Tasks API, etiqueta `Universidad`, calendario compartido, plazos activos). | 0 tokens |
| `/roles` | Panel del propietario para ver usuarios autorizados, cambiar roles o revocar accesos. | 0 tokens |
| `/reset` | Limpia el historial conversacional efímero del chat actual. | 0 tokens |

*\*`/uni` lista los correos a 0 tokens; solo consume Gemini si pulsas el botón `📅 Extraer fechas`.*

### Sistema de roles (RBAC)

Los roles se definen en `ROLE_DEFINITIONS` dentro de `00_Config.gs` combinando permisos atómicos (por ejemplo: `admin`, `cal:ver_huecos`, `cal:crear_compartido`, `cal:crear_con_aprobacion`, `tasks:compartido`, `gastos:compartido`, `recados:enviar`, `uni:ver`).

* Cada `chat_id` tiene su propio historial en caché, su propia memoria y un tope diario de peticiones configurado por rol.
* Los invitados con `cal:ver_huecos` solo ven franjas libres/ocupadas (disponibilidad ciega), nunca los títulos ni detalles de eventos privados.

---

## Endpoints y variables de entorno

### Endpoints utilizados

| Servicio | Método | Endpoint | Propósito |
| :--- | :--- | :--- | :--- |
| **Cloudflare Worker** | `POST` | `https://<tu-worker>.workers.dev` | Webhook registrado en Telegram. |
| **Cloudflare Worker** | `GET` | `https://<tu-worker>.workers.dev/alarm` | Puente protegido para MacroDroid (alarma de mañana). |
| **Google Apps Script** | `POST` / `GET` | `https://script.google.com/macros/s/<ID>/exec` | Recepción de updates de Telegram (`doPost`) y consulta de alarma (`doGet`). |
| **Telegram API** | `POST` / `GET` | `https://api.telegram.org/bot<TOKEN>/...` | `sendMessage`, `editMessageText`, `answerCallbackQuery`, `sendChatAction`, `getFile`, `setWebhook`, `setMyCommands`. |
| **Gemini API** | `POST` | `https://generativelanguage.googleapis.com/v1beta/models/<MODEL>:generateContent` | Razonamiento, análisis multimodal (tickets/PDF/voz) y *Function Calling*. |

### Variables y secretos

**En Cloudflare Worker (`Settings → Variables and Secrets`):**

* `GAS_WEBAPP_URL`: URL terminada en `/exec` de tu implementación web en Apps Script.
* `TELEGRAM_SECRET`: Cadena aleatoria (letras, números, `_` o `-`).
* `ALARM_SECRET` *(opcional)*: Clave independiente para la cabecera `X-Alarm-Secret` de MacroDroid. Si no se define, el Worker acepta `TELEGRAM_SECRET`.

**En Google Apps Script (`Configuración del proyecto → Propiedades de secuencia de comandos`):**

* `TELEGRAM_TOKEN`: Token entregado por `@BotFather`.
* `ALLOWED_CHAT_ID`: Tu ID numérico de Telegram (rol `owner`).
* `GEMINI_API_KEY`: Clave de API de Google AI Studio.
* `TELEGRAM_SECRET`: Exactamente la misma clave configurada en Cloudflare.
* `WEBAPP_URL`: URL pública de tu Worker (`https://<tu-worker>.workers.dev`).
* `VIP_EMAIL_SENDERS` *(opcional)*: Lista separada por comas de remitentes o dominios prioritarios para alertas de correo.

*(El script crea y gestiona automáticamente `ASSISTANT_FOLDER_ID`, `ASSISTANT_SHEET_ID`, `USER_ROLES`, `PROCESSED_UPDATES` y la telemetría diaria en `PropertiesService`).*

---

## Cómo funciona el Tool Calling (Function Calling)

En cada mensaje que requiere IA, `02_Gemini.gs` filtra el catálogo de herramientas según los **permisos del rol del usuario** y envía únicamente las autorizadas en formato JSON Schema. Gemini decide si invocarlas (hasta 5 rondas encadenadas por mensaje).

### Catálogo principal de herramientas

| Categoría | Herramientas | Acción |
| :--- | :--- | :--- |
| **Calendario** | `ver_calendario`, `ver_disponibilidad`, `crear_evento`, `mover_evento`, `borrar_evento` | Consulta multi-calendario, huecos ciegos para invitados, creación/edición y borrado con confirmación por botones. |
| **Google Tasks** | `ver_tareas`, `gestionar_tarea` | Lista, añade o completa tareas en Google Tasks (y lista compartida según rol). |
| **Plazos (Sheets)** | `gestionar_plazo` | Añade (con `startDate` opcional y `dueDate`) o marca como resuelto un plazo en la pestaña `Plazos`. |
| **Gastos y Suscripciones** | `ver_gastos`, `registrar_gasto`, `ver_suscripciones` | Control de gastos personales y compartidos (con confirmación en tickets) y pagos fijos. |
| **Gmail** | `leer_correos`, `leer_correo_completo`, `crear_borrador_correo` | Lectura filtrada (incluyendo `Universidad`) y creación de borradores seguros (nunca envía correos automáticamente). |
| **Drive y Notas** | `listar_archivos_drive`, `leer_nota_drive`, `guardar_nota_drive` | Gestión de notas en Google Docs dentro de la carpeta del asistente. |
| **Memoria y Web** | `guardar_memoria`, `buscar_web`, `leer_url`, `enviar_recado` | Memoria persistente por usuario, búsqueda web, lectura de enlaces y recados entre roles. |

---

## Guía de instalación paso a paso

### 1. Crear el bot en Telegram

* Habla con `@BotFather`, envía `/newbot` y guarda tu `TELEGRAM_TOKEN`.
* Obtén tu ID numérico con `@userinfobot`.

### 2. Configurar Google Apps Script

1. Crea un proyecto en [script.google.com](https://script.google.com) y añade los **5 archivos** de `apps-script/` (`00_Config`, `01_Telegram`, `02_Gemini`, `03_Workspace`, `04_Triggers`).
2. **Activa Google Tasks API:** en el menú izquierdo pulsa **Servicios (`+`) → Tasks API → Añadir** (manteniendo el identificador `Tasks`).
3. En **Configuración del proyecto → Propiedades de secuencia de comandos**, añade `TELEGRAM_TOKEN`, `ALLOWED_CHAT_ID`, `GEMINI_API_KEY`, `TELEGRAM_SECRET` y `WEBAPP_URL`.
4. Revisa las constantes iniciales de `00_Config.gs` (`PRIMARY_MODEL`, `FALLBACK_MODEL`, `UNI_CALENDAR_NAME`, `SHARED_CALENDAR_NAME`, `ALARM_LEAD_MIN` y `ROLE_DEFINITIONS`).
5. Ve a **Implementar → Nueva implementación → Aplicación web** (*Ejecutar como:* **Yo**; *Quién tiene acceso:* **Cualquier persona**) y copia la URL `/exec`.

### 3. Desplegar el Proxy en Cloudflare Workers

1. Crea un Worker y pega el contenido de `cloudflare-worker/worker.js`.
2. En **Settings → Variables and Secrets**, añade `GAS_WEBAPP_URL`, `TELEGRAM_SECRET` (y opcionalmente `ALARM_SECRET`).
3. Pulsa **Deploy** y asegúrate de que la URL pública del Worker coincide con `WEBAPP_URL` en Apps Script.

### 4. Inicializar hojas, permisos y Webhook

1. En Apps Script, selecciona la función **`inicializarTodo`** y pulsa **Ejecutar**.
2. Acepta los permisos de Calendar, Gmail, Tasks, Drive, Docs y Sheets. Esto crea la carpeta del asistente, la hoja de cálculo con las pestañas (`Gastos`, `GastosCompartidos`, `Suscripciones`, `Plazos`, `Memoria`, `Logs`), registra los comandos `/` en Telegram y configura el webhook con soporte para `callback_query`.

### 5. Configurar los 4 activadores (Triggers)

En el menú **Activadores** de Apps Script, añade 4 activadores basados en el tiempo:

* `revisarAlertasProximas` — Cada **15 minutos** (alertas de calendario y correos importantes/Universidad).
* `enviarResumenDiario` — Diario (ej. **07:00 – 08:00**).
* `enviarCierreNocturno` — Diario (ej. **21:00 – 22:00**).
* `enviarResumenSemanal` — Semanal (ej. **Domingo 19:00 – 20:00**).

### 6. Correo de la universidad y MacroDroid (opcionales)

* **Correo universitario:** configura el reenvío automático desde tu cuenta institucional hacia tu Gmail personal y crea un filtro en Gmail (por campo *Para: tu correo universitario*) que aplique la etiqueta exacta **`Universidad`**.
* **Alarma automática en Android (MacroDroid):** crea una macro diaria antes de medianoche (ej. **23:45**) con **Petición HTTP (`GET https://<tu-worker>.workers.dev/alarm` + cabecera `X-Alarm-Secret`)** → **Analizar JSON** → **Si `enabled == true`, Establecer alarma** con `hour`, `minute` y `label`.

---

## Estructura del repositorio

```text
asistente-telegram-gas/
├── apps-script/
│   ├── 00_Config.gs       # Constantes, RBAC, telemetría de cuotas, logs y creación de hojas
│   ├── 01_Telegram.gs     # doGet (/alarm), doPost, comandos a 0 tokens, botones y envío resiliente
│   ├── 02_Gemini.gs       # Catálogo de tools por rol, reintentos + fallback, extractor de fechas e historial
│   ├── 03_Workspace.gs    # Multi-calendario, Google Tasks, Plazos por rango, Gmail, Drive y finanzas
│   └── 04_Triggers.gs     # Resúmenes diario/semanal, cierre nocturno, suscripciones y alertas cada 15 min
├── cloudflare-worker/
│   └── worker.js          # Proxy webhook Telegram (POST /) y puente MacroDroid (GET /alarm)
├── .gitignore
└── README.md
```

> **Nota sobre despliegues en Apps Script:** Cada vez que modifiques los archivos `.gs`, actualiza la implementación existente en **Implementar → Gestionar implementaciones → icono del lápiz → Versión: Nueva versión → Implementar** para conservar la misma URL `/exec` en Cloudflare sin romper el webhook.

---

## Limitaciones conocidas y cómo mitigarlas

* **Solo accede a una cuenta de Google:** el bot lee el Gmail, Calendar, Tasks y Drive de la cuenta propietaria. *Mitigación:* reenvío automático con etiqueta `Universidad` para correo institucional y calendarios compartidos para terceros.
* **Cuotas de Apps Script y Gemini:** Apps Script limita los triggers a 90 min/día y las llamadas `UrlFetchApp` diarias. *Mitigación:* los comandos frecuentes y los triggers operan a 0 tokens, y `/cuota` avisa automáticamente al superar el 80%.
* **Tamaño de archivos multimedia:** límite de **10 MB** por archivo (fotos, audios, PDFs) para evitar desbordar memoria al convertir a base64.
* **Memoria conversacional efímera:** el historial de chat se guarda en `CacheService` (aislado por `chat_id`); para datos duraderos existe la hoja `Memoria` (`/memoria`).
* **Alarmas en Android:** MacroDroid requiere permisos de batería *Sin restricciones* y *Mostrar sobre otras aplicaciones* en algunas capas (MIUI/HyperOS, One UI) para crear la alarma en segundo plano, y debe ejecutarse antes de las 00:00 (ej. 23:45) para coincidir con el cálculo del día siguiente.
* **Sin envío directo de correos:** por seguridad (y prevención de *prompt injection* en correos entrantes), el bot solo crea borradores en Gmail (`crear_borrador_correo`).
