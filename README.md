# Asistente Personal en Telegram (GAS + Gemini + Cloudflare Workers)

Asistente personal **serverless a coste 0 €** en Telegram que conecta la API de **Gemini** (`gemini-3.5-flash-lite`) con **Google Workspace** (Calendar, Gmail, Drive, Docs y Sheets) utilizando **Google Apps Script (GAS)** como backend y **Cloudflare Workers** como proxy de entrada.

Soporta texto, imágenes, notas de voz/audio y documentos PDF, y utiliza **Function Calling (Tool Calling)** para consultar y modificar tus servicios de Google **únicamente bajo demanda**.

---

## 📑 Tabla de contenidos

1. [Decisiones de arquitectura y por qué cada pieza](#decisiones-de-arquitectura-y-por-qu%C3%A9-cada-pieza)
2. [Flujo de paquetes y comunicación entre APIs](#flujo-de-paquetes-y-comunicaci%C3%B3n-entre-apis)
3. [Endpoints y variables de entorno](#endpoints-y-variables-de-entorno)
4. [Cómo funciona el Tool Calling (Function Calling)](#c%C3%B3mo-funciona-el-tool-calling-function-calling)
5. [Guía de instalación paso a paso](#gu%C3%ADa-de-instalaci%C3%B3n-paso-a-paso)
6. [Estructura del repositorio](#estructura-del-repositorio)
7. [Limitaciones conocidas y cómo mitigarlas](#limitaciones-conocidas-y-c%C3%B3mo-mitigarlas)

---

## Decisiones de arquitectura y por qué cada pieza

| Componente | ¿Por qué se usa? | Alternativa descartada y motivo |
| :--- | :--- | :--- |
| **Telegram Bot API** | Interfaz gratuita, rápida, multiplataforma, soporta notas de voz, fotos y PDFs de forma nativa sin crear una app. | WhatsApp Business API (más compleja de configurar, requiere verificación y plantillas). |
| **Cloudflare Workers (Proxy)** | Telegram **no sigue redirecciones HTTP `302`** y exige un `200 OK` rápido; de lo contrario reintenta el mismo mensaje en bucle. El Worker valida la cabecera secreta, responde `200 OK` inmediato a Telegram y reenvía el JSON a Apps Script en segundo plano (`ctx.waitUntil`). | Apuntar Telegram directamente a `/exec` de Google Apps Script (genera errores de redirección `302` y mensajes duplicados). |
| **Google Apps Script (GAS)** | Ejecución gratuita en la nube con **acceso nativo y autenticado** a Calendar, Gmail, Drive, Docs y Sheets sin tener que gestionar OAuth 2.0 manual ni servidores propios. | Servidor Node.js/Python (requiere hosting, renovación de tokens OAuth y mantenimiento). |
| **Gemini (`gemini-3.5-flash-lite`)** | Excelente latencia, soporte multimodal nativo (audio/imagen/PDF en base64) y soporte robusto de *Function Calling*. | Cargar todos los datos de Workspace en cada prompt (muy lento, consume más tokens y falla si crecen los correos o notas). |
| **`PropertiesService` + Secrets** | Separa el código de las credenciales (`TELEGRAM_TOKEN`, `GEMINI_API_KEY`, `TELEGRAM_SECRET`, etc.), permitiendo subir el proyecto a Git de forma segura. | Constantes escritas en el código fuente (riesgo de filtración de claves). |
| **Activadores de tiempo (0 tokens)** | Los resúmenes diarios/semanales y las alertas previas a eventos se construyen con código puro en GAS, sin llamar a la IA. | Llamar a Gemini para redactar cada recordatorio (latencia innecesaria y consumo de cuota). |

---

## Flujo de paquetes y comunicación entre APIs

El ciclo completo de un mensaje desde que el usuario lo envía en Telegram hasta que recibe la respuesta es el siguiente:

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuario (Telegram)
    participant TG as Telegram Bot API
    participant CF as Cloudflare Worker
    participant GAS as Google Apps Script (doPost)
    participant AI as Gemini API
    participant WS as Google Workspace<br/>(Calendar/Gmail/Drive/Sheets)

    U->>TG: Envía texto / voz / imagen / PDF
    TG->>CF: POST / (Header: X-Telegram-Bot-Api-Secret-Token)
    
    alt Token secreto inválido
        CF-->>TG: 403 Forbidden
    else Token secreto válido
        CF-->>TG: 200 OK inmediato (evita error 302 y reintentos)
        CF->>GAS: POST env.GAS_WEBAPP_URL (ctx.waitUntil)
        
        Note over GAS: Valida ALLOWED_CHAT_ID, ignora bots<br/>y mensajes > 2 min. Freno antibucle (LockService).

        alt Comando rápido (/start o /reset)
            GAS->>TG: POST /sendMessage (respuesta directa)
        else Mensaje normal o multimedia
            opt Incluye foto / audio / PDF
                GAS->>TG: GET /getFile + descarga binario (< 10 MB -> Base64)
            end
            GAS->>TG: POST /sendChatAction (action: "typing")
            GAS->>AI: POST generateContent (prompt + historial 30m + base64 + tools)

            loop Máximo 5 rondas (Tool Calling)
                AI-->>GAS: functionCall(s) (ej. leer_correos, crear_evento)
                GAS->>TG: POST /sendChatAction (renueva "typing")
                GAS->>WS: Ejecuta acción solicitada
                WS-->>GAS: Resultado JSON
                GAS->>AI: Reenvía functionResponse
            end

            AI-->>GAS: Texto de respuesta final
            GAS->>TG: POST /sendMessage (respuesta final)
        end
        TG-->>U: Muestra la respuesta en el chat
    end
```

### Flujo de tareas programadas (sin intervención de Telegram ni Gemini)

```mermaid
flowchart LR
    T1(["Trigger cada 15 min<br/>revisarAlertasProximas()"]) --> C1["Lee Google Calendar<br/>(próximas 6 h)"]
    C1 --> K1{"¿Ya notificado<br/>en CacheService (6 h)?"}
    K1 -- "Sí" --> S1["Ignora"]
    K1 -- "No" --> M["Telegram sendMessage"]

    T2(["Trigger mañana<br/>enviarResumenDiario()"]) --> C2["Calendar (hoy) +<br/>Sheets (Tareas) +<br/>Gmail (sin leer)"]
    C2 --> M

    T3(["Trigger domingos<br/>enviarResumenSemanal()"]) --> C3["Calendar (7 días) +<br/>Sheets (Tareas)"]
    C3 --> M
```

---

## Endpoints y variables de entorno

### Endpoints utilizados

| Servicio | Método | Endpoint | Propósito |
| :--- | :--- | :--- | :--- |
| **Cloudflare Worker** | `POST` | `https://<tu-worker>.workers.dev` | Webhook registrado en Telegram. |
| **Google Apps Script** | `POST` | `https://script.google.com/macros/s/<ID>/exec` | Recepción interna del Update desde el Worker. |
| **Telegram API** | `POST` | `https://api.telegram.org/bot<TOKEN>/sendMessage` | Envío de respuestas y alertas al usuario. |
| **Telegram API** | `POST` | `https://api.telegram.org/bot<TOKEN>/sendChatAction` | Mostrar indicador *«escribiendo…»* (`typing`). |
| **Telegram API** | `GET` | `https://api.telegram.org/bot<TOKEN>/getFile?file_id=<ID>` | Obtener la ruta interna de un archivo multimedia. |
| **Telegram API** | `GET` | `https://api.telegram.org/file/bot<TOKEN>/<file_path>` | Descargar imagen, nota de voz, audio o PDF. |
| **Telegram API** | `GET` | `https://api.telegram.org/bot<TOKEN>/setWebhook` | Vincular el Worker y el `secret_token`. |
| **Telegram API** | `GET` | `https://api.telegram.org/bot<TOKEN>/getWebhookInfo` | Diagnóstico de cola (`pending_update_count`) y errores. |
| **Gemini API** | `POST` | `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=<API_KEY>` | Razonamiento, análisis multimodal y *Function Calling*. |

### Variables y secretos

**En Cloudflare Worker (`Settings → Variables and Secrets`):**

* `GAS_WEBAPP_URL`: URL terminada en `/exec` de tu implementación web en Apps Script.
* `TELEGRAM_SECRET`: Cadena aleatoria (solo letras, números, `_` o `-`).

**En Google Apps Script (`Configuración del proyecto → Propiedades de secuencia de comandos`):**

* `TELEGRAM_TOKEN`: Token entregado por `@BotFather`.
* `ALLOWED_CHAT_ID`: Tu ID numérico de Telegram (seguridad de usuario único).
* `GEMINI_API_KEY`: Clave de API de Google AI Studio.
* `TELEGRAM_SECRET`: Exactamente la misma clave configurada en Cloudflare.
* `WEBAPP_URL`: URL pública de tu Worker (`https://<tu-worker>.workers.dev`).

*(El propio script crea y gestiona automáticamente `ASSISTANT_FOLDER_ID`, `ASSISTANT_SHEET_ID` y `PROCESSED_UPDATES` en `PropertiesService`).*

---

## Cómo funciona el Tool Calling (Function Calling)

En lugar de leer tu calendario, 30 correos, tareas y archivos en cada mensaje, el bot envía a Gemini una lista de **13 herramientas** con su descripción y parámetros en formato JSON Schema.

El modelo decide **por sí mismo** si necesita alguna herramienta:

* **Charla normal / saludo (`"Hola"`):** Gemini no invoca ninguna herramienta y responde en \~1–2 segundos.
* **Consulta específica (`"¿Qué apunté en Ideas?"`):** Gemini devuelve `{ functionCall: { name: "leer_nota_drive", args: { title: "Ideas" } } }`. GAS abre únicamente ese documento en Drive, devuelve el texto como `functionResponse` y Gemini redacta la respuesta.
* **Encadenamiento de acciones (`"Revisa si hay algún correo urgente y apúntalo en tareas"`):** En la ronda 1 Gemini llama a `leer_correos`, en la ronda 2 a `leer_correo_completo` si hace falta, y en la ronda 3 a `gestionar_tarea` para añadirla.

### Catálogo de herramientas disponibles

| Categoría | Herramienta | Acción |
| :--- | :--- | :--- |
| **Calendario** | `ver_calendario` | Lista eventos próximos (por defecto 45 días). |
|  | `crear_evento` | Crea evento o recordatorio con `remindBeforeMin` dinámico. |
|  | `mover_evento` | Cambia fecha, hora, ubicación o aviso por `id`. |
|  | `borrar_evento` | Elimina un evento por `id`. |
| **Sheets (Tareas)** | `ver_tareas` | Devuelve las tareas pendientes. |
|  | `gestionar_tarea` | Añade (`add`) o tacha (`complete`) una tarea. |
| **Sheets (Gastos)** | `ver_gastos` | Suma total del mes actual y últimos 8 movimientos. |
|  | `registrar_gasto` | Añade fila con fecha, concepto, importe y categoría. |
| **Drive y Docs** | `listar_archivos_drive` | Lista archivos en la carpeta `Asistente Personal` (o todo Drive si `ALLOW_FULL_DRIVE_READ = true`). |
|  | `leer_nota_drive` | Lee el texto de un Google Doc (hasta 6.000 caracteres). |
|  | `guardar_nota_drive` | Crea o añade un párrafo con fecha en un Google Doc. |
| **Gmail** | `leer_correos` | Lista hasta 30 correos recientes (leídos, sin leer e importantes). |
|  | `leer_correo_completo` | Lee el cuerpo completo de un hilo concreto por `threadId`. |

---

## Guía de instalación paso a paso

1. **Crear el bot en Telegram:**

   * Habla con `@BotFather`, envía `/newbot` y guarda el `TELEGRAM_TOKEN`.
   * Obtén tu ID numérico con `@userinfobot`.
   * *(Opcional)* Registra los comandos en `@BotFather` con `/setcommands`:

     ```text
     start - Comprobar estado del asistente
     reset - Borrar memoria de la conversación
     ```

2. **Configurar Google Apps Script:**

   * Crea un proyecto nuevo en [script.google.com](https://script.google.com) y pega el contenido de `apps-script/Code.gs`.
   * Ve a **Configuración del proyecto → Propiedades de secuencia de comandos** y añade `TELEGRAM_TOKEN`, `ALLOWED_CHAT_ID`, `GEMINI_API_KEY`, `TELEGRAM_SECRET` y `WEBAPP_URL`.
   * Ve a **Implementar → Nueva implementación → Aplicación web**:
     * *Ejecutar como:* **Yo**
     * *Quién tiene acceso:* **Cualquier persona**
   * Copia la URL generada terminada en `/exec`.

3. **Desplegar el Proxy en Cloudflare Workers:**

   * Crea un Worker en Cloudflare y pega el contenido de `cloudflare-worker/worker.js`.
   * En **Settings → Variables and Secrets**, añade `GAS_WEBAPP_URL` (la URL `/exec`) y `TELEGRAM_SECRET` (exactamente igual que en GAS).
   * Pulsa **Deploy** y copia la URL pública del Worker (`https://<tu-worker>.workers.dev`). Asegúrate de que ese valor está en la propiedad `WEBAPP_URL` de Apps Script.

4. **Inicializar permisos y conectar el Webhook:**

   * En Apps Script, selecciona la función `inicializarTodo` y pulsa **Ejecutar**.
   * Acepta los permisos de Calendar, Gmail, Drive, Docs y Sheets. Esto creará la carpeta `Asistente Personal` en tu Drive, la hoja de `Tareas y Gastos`, el documento `Notas rápidas` y vinculará el webhook seguro con Telegram.

5. **Configurar activadores automáticos (Triggers):** En el menú **Activadores** de Apps Script, añade 3 activadores basados en el tiempo:

   * `revisarAlertasProximas` — Temporizador por minutos (cada **15 minutos**).
   * `enviarResumenDiario` — Temporizador por día (ej. **08:00 – 09:00**).
   * `enviarResumenSemanal` — Temporizador semanal (ej. **Domingo 19:00 – 20:00**).

---

## Estructura del repositorio

```text
asistente-telegram-gas/
├── apps-script/
│   └── Code.gs           # Backend GAS: doPost, Function Calling, Workspace y triggers
├── cloudflare-worker/
│   └── worker.js         # Proxy de entrada con validación X-Telegram-Bot-Api-Secret-Token
├── .gitignore
└── README.md
```

> **Nota sobre despliegues en Apps Script:** Cada vez que modifiques `Code.gs`, actualiza siempre la implementación existente en **Implementar → Gestionar implementaciones → icono del lápiz (Editar) → Versión: Nueva versión → Implementar**. Así conservarás la misma URL `/exec` en Cloudflare sin romper el webhook.

---

## Limitaciones conocidas y cómo mitigarlas

* **Solo accede a una cuenta de Google:** El bot solo lee el Gmail, Calendar y Drive de la cuenta propietaria del script. *Mitigación para correo universitario/externo:* configurar una regla de reenvío automático hacia tu Gmail personal.
* **Tiempo límite de Apps Script y Cloudflare:** En tareas en segundo plano o peticiones largas pueden producirse cortes si se encadenan demasiadas llamadas. *Mitigación:* el bucle de *Function Calling* está limitado a 5 rondas por mensaje y `leer_correos` evita descargar los cuerpos completos hasta que se invoca `leer_correo_completo`.
* **Tamaño de archivos multimedia:** Límite de **10 MB** por archivo (fotos, audios, PDFs) impuesto por el script para evitar desbordar memoria al convertir a base64.
* **Memoria conversacional efímera:** El historial se guarda en `CacheService` durante **30 minutos** (últimos 2–3 intercambios). El comando `/reset` permite limpiarla manualmente al instante.
* **Acceso a Drive acotado por defecto:** `ALLOW_FULL_DRIVE_READ` está en `false` para que la IA solo vea y lea archivos dentro de `Asistente Personal`. Puedes cambiarlo a `true` si deseas búsquedas globales en tu Drive.
* **Deduplicación de alertas dependiente de caché:** Las notificaciones ya enviadas se guardan en `CacheService` durante **6 horas**; en la práctica envía un único aviso entre 20 y 35 minutos antes de cada evento (con el activador cada 15 minutos).
* **Sin sincronización automática Git ↔ Apps Script:** Los cambios en `Code.gs` se actualizan manualmente en el repositorio (o usando `clasp` si prefieres trabajar desde terminal).
