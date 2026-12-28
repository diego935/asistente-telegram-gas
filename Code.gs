// ================= CONFIGURACIÓN =================

const PROPS = PropertiesService.getScriptProperties();
const TELEGRAM_TOKEN = PROPS.getProperty('TELEGRAM_TOKEN') || '';
const ALLOWED_CHAT_ID = PROPS.getProperty('ALLOWED_CHAT_ID') || '';
const GEMINI_API_KEY = PROPS.getProperty('GEMINI_API_KEY') || '';
const TELEGRAM_SECRET = PROPS.getProperty('TELEGRAM_SECRET') || '';
const WEBAPP_URL = PROPS.getProperty('WEBAPP_URL') || '';
const TIMEZONE = 'Europe/Madrid';
const MODEL = 'gemini-3.5-flash-lite'; // Cambia a 'gemini-3.8-flash' si necesitas razonamiento más complejo
const DEFAULT_ALERT_MIN = 35; // Colchón para avisarte típicamente entre 30 y 35 min antes
const MAX_LOOKAHEAD_MIN = 240; // Revisa avisos con hasta 4 horas de margen
const MAX_EMAILS_AI = 30;
const CALENDAR_LOOKAHEAD_DAYS = 45;  // Ventana de lectura para detectar y mover eventos
const MAX_FILE_BYTES = 10 * 1024 * 1024;  // Límite de 10 MB para fotos, audios y PDFs
const ALLOW_FULL_DRIVE_READ = false;      // false = solo carpeta "Asistente Personal" | true = todo tu Drive

// =================================================



function probarConfig() {
  Logger.log('TOKEN: ' + (TELEGRAM_TOKEN ? 'OK (len ' + TELEGRAM_TOKEN.length + ')' : 'VACÍO'));
  Logger.log('CHAT_ID: [' + ALLOWED_CHAT_ID + ']');
  Logger.log('GEMINI: ' + (GEMINI_API_KEY ? 'OK (len ' + GEMINI_API_KEY.length + ')' : 'VACÍO'));
  Logger.log('SECRET: ' + (TELEGRAM_SECRET ? 'OK (len ' + TELEGRAM_SECRET.length + ')' : 'VACÍO'));
  sendTelegram('Prueba directa desde Apps Script ✅');
}



// 1. RECIBIR TEXTO, FOTOS, NOTAS DE VOZ Y PDFs DE TELEGRAM
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return HtmlService.createHtmlOutput('OK');
    }

    const update = JSON.parse(e.postData.contents);
    const msg = update.message;
    if (!msg) return HtmlService.createHtmlOutput('OK');

    // Ignorar bots, otros usuarios y mensajes antiguos (> 2 min)
    if (msg.from && msg.from.is_bot) return HtmlService.createHtmlOutput('OK');
    const userId = String(msg.from ? msg.from.id : '');
    if (userId !== String(ALLOWED_CHAT_ID)) return HtmlService.createHtmlOutput('OK');
    const nowSec = Math.floor(Date.now() / 1000);
    if (msg.date && (nowSec - msg.date) > 120) return HtmlService.createHtmlOutput('OK');

    const hasText = typeof msg.text === 'string' && msg.text.trim().length > 0;
    const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
    const hasVoice = Boolean(msg.voice && msg.voice.file_id);
    const hasAudio = Boolean(msg.audio && msg.audio.file_id);
    const docMime = msg.document && msg.document.mime_type ? String(msg.document.mime_type) : '';
    const hasSupportedDoc = Boolean(
      msg.document &&
      msg.document.file_id &&
      (docMime.startsWith('image/') || docMime === 'application/pdf' || docMime.startsWith('audio/'))
    );

    if (!hasText && !hasPhoto && !hasVoice && !hasAudio && !hasSupportedDoc) {
      return HtmlService.createHtmlOutput('OK');
    }

    // Freno antibucle
    if (!registrarUpdateSiNuevo_(update.update_id)) {
      return HtmlService.createHtmlOutput('OK');
    }

    const replyChatId = String(msg.chat ? msg.chat.id : ALLOWED_CHAT_ID);
    let mediaData = null;
    let defaultPrompt = '';
    let mediaLabel = '';

    if (hasPhoto) {
      const bestPhoto = msg.photo[msg.photo.length - 1];
      mediaData = descargarArchivoTelegram_(bestPhoto.file_id, 'image/jpeg');
      defaultPrompt = 'Mira esta imagen y dime qué eventos, entregas o datos ves para apuntar.';
      mediaLabel = '[Imagen]';
    } else if (hasVoice) {
      mediaData = descargarArchivoTelegram_(msg.voice.file_id, msg.voice.mime_type || 'audio/ogg');
      defaultPrompt = 'Escucha esta nota de voz y haz lo que te pido.';
      mediaLabel = '[Nota de voz]';
    } else if (hasAudio) {
      mediaData = descargarArchivoTelegram_(msg.audio.file_id, msg.audio.mime_type || 'audio/mpeg');
      defaultPrompt = 'Escucha este audio y haz lo que te pido.';
      mediaLabel = '[Audio]';
    } else if (hasSupportedDoc) {
      mediaData = descargarArchivoTelegram_(msg.document.file_id, docMime);
      defaultPrompt = docMime === 'application/pdf'
        ? 'Lee este PDF y extrae las fechas, eventos o tareas relevantes.'
        : 'Analiza este archivo y dime qué debo apuntar.';
      mediaLabel = docMime === 'application/pdf' ? '[PDF]' : '[Archivo]';
    }

    if ((hasPhoto || hasVoice || hasAudio || hasSupportedDoc) && !mediaData) {
      sendTelegram(
        'No he podido descargar el archivo de Telegram (puede superar los 10 MB o haber fallado la conexión).',
        replyChatId
      );
      return HtmlService.createHtmlOutput('OK');
    }

    const userText = ((hasText ? msg.text : msg.caption) || defaultPrompt).trim();

    if (!mediaData && userText === '/start') {
      sendTelegram(
        '¡Listo! Ya funciono con herramientas bajo demanda: consulto tu calendario, Gmail, tareas, gastos y notas de Drive solo cuando hace falta.',
        replyChatId
      );
      return HtmlService.createHtmlOutput('OK');
    }
    if (!mediaData && userText === '/reset') {
      CacheService.getScriptCache().remove('chat_history');
      sendTelegram('Memoria borrada. Empezamos de cero.', replyChatId);
      return HtmlService.createHtmlOutput('OK');
    }

    sendTyping_(replyChatId);
    procesarConIA(userText, replyChatId, mediaData, mediaLabel);

  } catch (err) {
    console.error('Error en doPost:', err);
  }
  return HtmlService.createHtmlOutput('OK');
}

function registrarUpdateSiNuevo_(updateId) {
  if (updateId === undefined || updateId === null) return true;
  const idStr = String(updateId);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;

  try {
    const props = PropertiesService.getScriptProperties();
    let list = [];
    try {
      list = JSON.parse(props.getProperty('PROCESSED_UPDATES') || '[]');
    } catch (_) {
      list = [];
    }

    if (list.indexOf(idStr) !== -1) return false;

    list.push(idStr);
    if (list.length > 50) list = list.slice(-50);
    props.setProperty('PROCESSED_UPDATES', JSON.stringify(list));
    return true;
  } finally {
    lock.releaseLock();
  }
}

// 2. DEFINICIÓN DE HERRAMIENTAS PARA GEMINI (FUNCTION CALLING)
function obtenerHerramientasGemini_() {
  return [{
    function_declarations: [
      {
        name: 'ver_calendario',
        description: 'Consulta los eventos próximos del Google Calendar del usuario.',
        parameters: {
          type: 'OBJECT',
          properties: {
            daysAhead: { type: 'INTEGER', description: `Número de días hacia delante a consultar (por defecto ${CALENDAR_LOOKAHEAD_DAYS}).` }
          }
        }
      },
      {
        name: 'crear_evento',
        description: 'Crea un nuevo evento o recordatorio en Google Calendar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Título del evento.' },
            start: { type: 'STRING', description: 'Fecha/hora inicio en ISO8601 con zona horaria (ej. 2027-01-12T10:00:00+01:00) o YYYY-MM-DD si es todo el día.' },
            end: { type: 'STRING', description: 'Fecha/hora fin en ISO8601 (opcional si es todo el día; por defecto +1h).' },
            allDay: { type: 'BOOLEAN', description: 'true si es un evento de día completo.' },
            location: { type: 'STRING', description: 'Ubicación opcional.' },
            remindBeforeMin: { type: 'INTEGER', description: `Minutos de antelación para avisar (${DEFAULT_ALERT_MIN} por defecto, 45-60 con desplazamiento, 90+ viajes).` }

          },
          required: ['title', 'start']
        }
      },
      {
        name: 'mover_evento',
        description: 'Modifica la fecha, hora o ubicación de un evento existente (consulta primero ver_calendario para obtener su id).',
        parameters: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING', description: 'ID exacto del evento devuelto por ver_calendario.' },
            start: { type: 'STRING', description: 'Nueva fecha/hora inicio en ISO8601 o YYYY-MM-DD.' },
            end: { type: 'STRING', description: 'Nueva fecha/hora fin en ISO8601.' },
            allDay: { type: 'BOOLEAN', description: 'true si pasa a ser de día completo.' },
            location: { type: 'STRING', description: 'Nueva ubicación opcional.' },
            remindBeforeMin: { type: 'INTEGER', description: 'Nuevo aviso en minutos (solo si piden cambiarlo).' }
          },
          required: ['id', 'start']
        }
      },
      {
        name: 'borrar_evento',
        description: 'Elimina un evento de Google Calendar por su ID.',
        parameters: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING', description: 'ID exacto del evento devuelto por ver_calendario.' }
          },
          required: ['id']
        }
      },
      {
        name: 'ver_tareas',
        description: 'Devuelve la lista de tareas pendientes de la hoja de Google Sheets.'
      },
      {
        name: 'gestionar_tarea',
        description: 'Añade una nueva tarea o marca una existente como completada.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', description: '"add" para añadir o "complete" para tachar.' },
            title: { type: 'STRING', description: 'Texto de la tarea.' }
          },
          required: ['action', 'title']
        }
      },
      {
        name: 'ver_gastos',
        description: 'Consulta el total gastado en el mes actual y los últimos gastos registrados.'
      },
      {
        name: 'registrar_gasto',
        description: 'Registra un gasto nuevo en Google Sheets.',
        parameters: {
          type: 'OBJECT',
          properties: {
            concept: { type: 'STRING', description: 'En qué se gastó.' },
            amount: { type: 'NUMBER', description: 'Importe numérico en euros.' },
            category: { type: 'STRING', description: 'Comida, Transporte, Ocio, Casa, Estudios u Otros.' }
          },
          required: ['concept', 'amount']
        }
      },
      {
        name: 'listar_archivos_drive',
        description: 'Lista los documentos y archivos en la carpeta del asistente en Google Drive (o busca por texto).',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Texto opcional para filtrar por nombre de archivo.' }
          }
        }
      },
      {
        name: 'leer_nota_drive',
        description: 'Lee el contenido de texto de un Google Doc guardado en Drive.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Nombre exacto o parcial del documento a leer.' }
          },
          required: ['title']
        }
      },
      {
        name: 'guardar_nota_drive',
        description: 'Crea o añade una entrada con fecha en un Google Doc dentro de la carpeta "Asistente Personal".',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Nombre del documento (ej. Notas rápidas, Ideas, Apuntes).' },
            content: { type: 'STRING', description: 'Texto a guardar en la nota.' }
          },
          required: ['title', 'content']
        }
      },
      {
        name: 'leer_correos',
        description: `Consulta los correos recientes de Gmail (hasta ${MAX_EMAILS_AI}, indicando leídos, no leídos e importantes).`,
        parameters: {
          type: 'OBJECT',
          properties: {
            maxCount: { type: 'INTEGER', description: `Cantidad de correos a revisar (por defecto ${MAX_EMAILS_AI}, máximo ${MAX_EMAILS_AI}).` },
            soloNoLeidos: { type: 'BOOLEAN', description: 'true para ver solo sin leer; false para ver leídos y no leídos.' },
            searchQuery: { type: 'STRING', description: 'Filtro opcional de Gmail (ej. remitente o palabra clave).' }
          }
        }
      },

      {
        name: 'leer_correo_completo',
        description: 'Lee el contenido completo de un correo específico usando el threadId devuelto por leer_correos.',
        parameters: {
          type: 'OBJECT',
          properties: {
            threadId: { type: 'STRING', description: 'ID del hilo de correo.' }
          },
          required: ['threadId']
        }
      }
    ]
  }];
}

function ejecutarHerramienta_(name, args) {
  const a = args || {};
  try {
    if (name === 'ver_calendario') {
      const days = Math.max(1, Math.min(90, Number(a.daysAhead) || CALENDAR_LOOKAHEAD_DAYS));
      return { events: obtenerEventosCalendario_(days) };
    }
    if (name === 'crear_evento') {
      return crearEventoCalendario_(a);
    }
    if (name === 'mover_evento') {
      return moverEventoCalendario_(a);
    }
    if (name === 'borrar_evento') {
      const ev = CalendarApp.getDefaultCalendar().getEventById(String(a.id || ''));
      if (!ev) return { ok: false, error: 'Evento no encontrado.' };
      ev.deleteEvent();
      return { ok: true };
    }
    if (name === 'ver_tareas') {
      return { pendingTasks: obtenerTareasPendientes_() };
    }
    if (name === 'gestionar_tarea') {
      if (a.action === 'complete') {
        const done = completarTarea_(String(a.title || ''));
        return { ok: done, message: done ? 'Tarea completada.' : 'No encontré esa tarea pendiente.' };
      }
      agregarTarea_(String(a.title || ''));
      return { ok: true, message: 'Tarea añadida.' };
    }
    if (name === 'ver_gastos') {
      return obtenerResumenGastos_();
    }
    if (name === 'registrar_gasto') {
      agregarGasto_(String(a.concept || 'Gasto'), Number(a.amount) || 0, String(a.category || 'Otros'));
      return { ok: true };
    }
    if (name === 'listar_archivos_drive') {
      return { files: listarArchivosDrive_(a.query ? String(a.query) : '') };
    }
    if (name === 'leer_nota_drive') {
      return leerNotaDeDrive_(String(a.title || ''));
    }
    if (name === 'guardar_nota_drive') {
      guardarNotaEnDrive_(String(a.title || 'Notas rápidas'), String(a.content || ''));
      return { ok: true };
    }
    if (name === 'leer_correos') {
      const count = Math.max(1, Math.min(MAX_EMAILS_AI, Number(a.maxCount) || MAX_EMAILS_AI));
      return { emails: obtenerCorreosRecientes_(count, Boolean(a.soloNoLeidos), a.searchQuery ? String(a.searchQuery) : '') };
    }

    if (name === 'leer_correo_completo') {
      return leerCorreoCompleto_(String(a.threadId || ''));
    }
    return { error: 'Herramienta desconocida: ' + name };
  } catch (err) {
    console.error('Error ejecutando herramienta ' + name + ':', err);
    return { error: String(err.message || err) };
  }
}

// 3. CEREBRO IA CON BUCLE DE HERRAMIENTAS BAJO DEMANDA
function procesarConIA(userText, replyChatId, mediaData, mediaLabel) {
  const now = new Date();
  const nowStr = Utilities.formatDate(now, TIMEZONE, "EEEE yyyy-MM-dd'T'HH:mm:ssXXX");

  const cache = CacheService.getScriptCache();
  let history = [];
  try {
    history = JSON.parse(cache.get('chat_history') || '[]');
  } catch (_) {
    history = [];
  }

  const systemPrompt =
    `Eres un asistente personal cercano, directo y natural en español. ` +
    `Hoy es ${nowStr} (${TIMEZONE}). ` +
    `Tienes herramientas para consultar y modificar Google Calendar, Tareas/Gastos en Sheets, Notas en Drive y Gmail. ` +
    `Úsalas SOLO cuando la petición del usuario lo necesite; para saludos o charla normal responde directamente sin llamar herramientas. ` +
    `Si el usuario pregunta por correos, diferencia claramente entre leídos y sin leer y destaca si hay algo importante o urgente; si necesita detalle de uno concreto, usa leer_correo_completo. ` +
    `Si una imagen o PDF tiene fechas sin mes, año u hora, pregunta antes de crear eventos salvo que pidan día completo. ` +
    `Responde de forma clara, breve y sin usar Markdown complejo que se vea mal en Telegram.`;

  const userParts = [];
  if (mediaData) {
    userParts.push({
      inline_data: {
        mime_type: mediaData.mimeType,
        data: mediaData.base64
      }
    });
  }
  userParts.push({ text: userText });

  const contents = [
    ...history,
    { role: 'user', parts: userParts }
  ];

  const tools = obtenerHerramientasGemini_();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${GEMINI_API_KEY}`;
  let finalReply = '';

  // Máximo 5 rondas de llamadas a herramientas por mensaje
  for (let step = 0; step < 5; step++) {
    const payload = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: contents,
      tools: tools,
      generationConfig: { temperature: 0.3 }
    };

    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });

    if (res.getResponseCode() !== 200) {
      console.error('Error HTTP Gemini:', res.getResponseCode(), res.getContentText());
      sendTelegram('Ahora mismo no he podido procesar el mensaje (error de conexión con la IA).', replyChatId);
      return;
    }

    const data = JSON.parse(res.getContentText());
    const candidateContent = data.candidates && data.candidates[0] && data.candidates[0].content
      ? data.candidates[0].content
      : null;

    if (!candidateContent || !Array.isArray(candidateContent.parts)) {
      console.error('Respuesta vacía de Gemini:', res.getContentText());
      sendTelegram('No te he entendido bien, ¿me lo repites?', replyChatId);
      return;
    }

    // Conservamos exactamente el bloque devuelto por el modelo
    contents.push(candidateContent);

    const functionCalls = candidateContent.parts.filter(p => p.functionCall);
    if (functionCalls.length > 0) {
      sendTyping_(replyChatId);
      const responseParts = functionCalls.map(part => {
        const fc = part.functionCall;
        const toolResult = ejecutarHerramienta_(fc.name, fc.args);
        return {
          functionResponse: {
            name: fc.name,
            response: { result: toolResult }
          }
        };
      });
      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    const textParts = candidateContent.parts.filter(p => typeof p.text === 'string').map(p => p.text);
    finalReply = textParts.join('\n').trim();
    break;
  }

  if (!finalReply) {
    finalReply = 'He hecho los cambios solicitados.';
  }

  // Guardar memoria corta limpia (sin trazas de herramientas ni base64)
  const historyUserText = mediaData ? `${mediaLabel} ${userText}` : userText;
  const newHistory = [
    ...history.slice(-4),
    { role: 'user', parts: [{ text: historyUserText }] },
    { role: 'model', parts: [{ text: finalReply }] }
  ];
  cache.put('chat_history', JSON.stringify(newHistory), 1800);

  sendTelegram(finalReply, replyChatId);
}

// 4. FUNCIONES DE GOOGLE CALENDAR
function obtenerEventosCalendario_(daysAhead) {
  const cal = CalendarApp.getDefaultCalendar();
  const now = new Date();
  const futureLimit = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

  return cal.getEvents(now, futureLimit).map(ev => {
    const allDay = ev.isAllDayEvent();
    return {
      id: ev.getId(),
      title: ev.getTitle(),
      allDay: allDay,
      location: ev.getLocation() || '',
      start: allDay
        ? Utilities.formatDate(ev.getAllDayStartDate(), TIMEZONE, 'yyyy-MM-dd')
        : Utilities.formatDate(ev.getStartTime(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"),
      end: allDay
        ? Utilities.formatDate(ev.getAllDayEndDate(), TIMEZONE, 'yyyy-MM-dd')
        : Utilities.formatDate(ev.getEndTime(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX")
    };
  });
}

function crearEventoCalendario_(a) {
  const cal = CalendarApp.getDefaultCalendar();
  const opts = a.location ? { location: String(a.location) } : {};

  if (a.allDay) {
    const dateStr = String(a.start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'Fecha inválida.' };
    const dayDate = Utilities.parseDate(dateStr + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
    const ev = cal.createAllDayEvent(String(a.title || 'Evento'), dayDate, opts);
    return { ok: true, id: ev.getId() };
  }

  const start = new Date(a.start);
  if (isNaN(start.getTime())) return { ok: false, error: 'Fecha de inicio inválida.' };
  let end = a.end ? new Date(a.end) : new Date(start.getTime() + 60 * 60 * 1000);
  if (isNaN(end.getTime()) || end <= start) end = new Date(start.getTime() + 60 * 60 * 1000);

  const ev = cal.createEvent(String(a.title || 'Recordatorio'), start, end, opts);
  const rawMins = Number(a.remindBeforeMin);
  const safeMins = Number.isFinite(rawMins) && rawMins > 0
    ? Math.max(1, Math.min(40320, Math.round(rawMins)))
    : DEFAULT_ALERT_MIN;

  ev.setTag('tg_alert_min', String(safeMins));
  ev.removeAllReminders();
  ev.addPopupReminder(safeMins);
  return { ok: true, id: ev.getId(), remindBeforeMin: safeMins };
}

function moverEventoCalendario_(a) {
  const cal = CalendarApp.getDefaultCalendar();
  const ev = cal.getEventById(String(a.id || ''));
  if (!ev) return { ok: false, error: 'Evento no encontrado.' };

  if (a.allDay) {
    const dateStr = String(a.start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'Fecha inválida.' };
    const dayDate = Utilities.parseDate(dateStr + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
    ev.setAllDayDate(dayDate);
    if (a.location) ev.setLocation(String(a.location));
    return { ok: true };
  }

  const start = new Date(a.start);
  if (isNaN(start.getTime())) return { ok: false, error: 'Fecha de inicio inválida.' };
  let end = a.end ? new Date(a.end) : new Date(start.getTime() + 60 * 60 * 1000);
  if (isNaN(end.getTime()) || end <= start) end = new Date(start.getTime() + 60 * 60 * 1000);

  ev.setTime(start, end);
  if (a.location) ev.setLocation(String(a.location));
  if (a.remindBeforeMin !== undefined && a.remindBeforeMin !== null) {
    const safeMins = Math.max(1, Math.min(40320, Math.round(Number(a.remindBeforeMin))));
    if (Number.isFinite(safeMins)) {
      ev.setTag('tg_alert_min', String(safeMins));
      ev.removeAllReminders();
      ev.addPopupReminder(safeMins);
    }
  }
  return { ok: true };
}

// 5. RESUMEN DIARIO, SEMANAL Y RECORDATORIOS DINÁMICOS (0 TOKENS)
function enviarResumenDiario() {
  const cal = CalendarApp.getDefaultCalendar();
  const events = cal.getEventsForDay(new Date());
  const tasks = obtenerTareasPendientes_();
  const unreadEmails = obtenerCorreosRecientes_(6, true, '');

  const bloques = [];

  if (events.length === 0) {
    bloques.push('📅 Hoy tienes el calendario despejado.');
  } else {
    const lines = events.map(ev => {
      const hora = ev.isAllDayEvent()
        ? 'Todo el día'
        : Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm');
      const lugar = ev.getLocation() ? ` (${ev.getLocation()})` : '';
      return `• ${hora} — ${ev.getTitle()}${lugar}`;
    });
    bloques.push(`📅 Agenda de hoy:\n${lines.join('\n')}`);
  }

  if (tasks.length > 0) {
    bloques.push(`✅ Tareas pendientes (${tasks.length}):\n${tasks.slice(0, 8).map(t => `• ${t}`).join('\n')}`);
  }

  if (unreadEmails.length > 0) {
    const mailLines = unreadEmails.map(m => `• ${m.from}: ${m.subject}`);
    bloques.push(`📧 Correos sin leer:\n${mailLines.join('\n')}`);
  }

  sendTelegram(`Buenos días.\n\n${bloques.join('\n\n')}`);
}

function enviarResumenSemanal() {
  const cal = CalendarApp.getDefaultCalendar();
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
  const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
  const events = cal.getEvents(start, end);
  const tasks = obtenerTareasPendientes_();

  const bloques = [];

  if (events.length === 0) {
    bloques.push('📅 No tienes nada apuntado para los próximos 7 días.');
  } else {
    const lines = events.map(ev => {
      const dia = Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'EEE dd/MM');
      const hora = ev.isAllDayEvent()
        ? 'Todo el día'
        : Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm');
      return `• ${dia} (${hora}) — ${ev.getTitle()}`;
    });
    bloques.push(`📅 Próximos 7 días:\n${lines.join('\n')}`);
  }

  if (tasks.length > 0) {
    bloques.push(`✅ Tareas pendientes:\n${tasks.slice(0, 10).map(t => `• ${t}`).join('\n')}`);
  }

  sendTelegram(`Resumen de la semana que viene:\n\n${bloques.join('\n\n')}`);
}

function revisarAlertasProximas() {
  const cal = CalendarApp.getDefaultCalendar();
  const now = new Date();
  const maxEnd = new Date(now.getTime() + MAX_LOOKAHEAD_MIN * 60 * 1000);
  const cache = CacheService.getScriptCache();

  cal.getEvents(now, maxEnd).forEach(ev => {
    if (ev.isAllDayEvent()) return;

    const minsUntil = (ev.getStartTime().getTime() - now.getTime()) / 60000;
    if (minsUntil <= 0) return;

    const tagMin = Number(ev.getTag('tg_alert_min'));
    const popupMins = ev.getPopupReminders() || [];
    const targetMin = (Number.isFinite(tagMin) && tagMin > 0)
      ? tagMin
      : Math.max(DEFAULT_ALERT_MIN, ...popupMins, 0);

    if (minsUntil > targetMin) return;

    const key = 'notified_' + ev.getId() + '_' + ev.getStartTime().getTime() + '_' + targetMin;
    if (cache.get(key)) return;

    const hora = Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm');
    const restan = Math.max(1, Math.round(minsUntil));
    const lugar = ev.getLocation() ? `\nLugar: ${ev.getLocation()}` : '';

    sendTelegram(`Recordatorio (en ~${restan} min, a las ${hora}): ${ev.getTitle()}${lugar}`);
    cache.put(key, '1', 21600);
  });
}

// 6. GOOGLE DRIVE (CARPETA PROPIA), SHEETS (TAREAS/GASTOS) Y NOTAS (DOCS)
function obtenerOCrearCarpeta_() {
  const props = PropertiesService.getScriptProperties();
  const folderId = props.getProperty('ASSISTANT_FOLDER_ID');
  if (folderId) {
    try {
      return DriveApp.getFolderById(folderId);
    } catch (e) {
      console.error('No se encontró la carpeta guardada, creando nueva:', e);
    }
  }
  const folder = DriveApp.createFolder('Asistente Personal');
  props.setProperty('ASSISTANT_FOLDER_ID', folder.getId());
  return folder;
}

function obtenerOCrearHoja_() {
  const props = PropertiesService.getScriptProperties();
  const folder = obtenerOCrearCarpeta_();
  const sheetId = props.getProperty('ASSISTANT_SHEET_ID');

  if (sheetId) {
    try {
      return SpreadsheetApp.openById(sheetId);
    } catch (e) {
      console.error('No se pudo abrir la hoja guardada, creando nueva:', e);
    }
  }

  const ss = SpreadsheetApp.create('Asistente Personal - Tareas y Gastos');
  const tareasSheet = ss.getSheets()[0];
  tareasSheet.setName('Tareas');
  tareasSheet.appendRow(['Fecha', 'Tarea', 'Estado']);

  const gastosSheet = ss.insertSheet('Gastos');
  gastosSheet.appendRow(['Fecha', 'Concepto', 'Importe (€)', 'Categoría']);

  DriveApp.getFileById(ss.getId()).moveTo(folder);
  props.setProperty('ASSISTANT_SHEET_ID', ss.getId());
  return ss;
}

function obtenerTareasPendientes_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Tareas');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  return rows
    .filter(r => r[1] && String(r[2]).toLowerCase() !== 'hecha')
    .map(r => String(r[1]));
}

function agregarTarea_(titulo) {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Tareas');
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');
  sheet.appendRow([fecha, titulo, 'Pendiente']);
}

function completarTarea_(tituloBuscado) {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Tareas');
  if (!sheet || sheet.getLastRow() < 2) return false;

  const target = tituloBuscado.toLowerCase().trim();
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  for (let i = 0; i < rows.length; i++) {
    const text = String(rows[i][1] || '').toLowerCase();
    const status = String(rows[i][2] || '').toLowerCase();
    if (status !== 'hecha' && (text.includes(target) || target.includes(text))) {
      sheet.getRange(i + 2, 3).setValue('Hecha');
      return true;
    }
  }
  return false;
}

function obtenerResumenGastos_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Gastos');
  if (!sheet || sheet.getLastRow() < 2) return { totalMesActual: 0, ultimos: [] };

  const mesActual = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
  let totalMes = 0;

  rows.forEach(r => {
    const fechaStr = r[0] instanceof Date
      ? Utilities.formatDate(r[0], TIMEZONE, 'yyyy-MM')
      : String(r[0] || '').slice(0, 7);
    if (fechaStr === mesActual) totalMes += Number(r[2]) || 0;
  });

  const ultimos = rows.slice(-8).map(r => ({
    fecha: r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'dd/MM') : String(r[0]).slice(0, 10),
    concepto: String(r[1]),
    importe: Number(r[2]) || 0,
    categoria: String(r[3] || 'Otros')
  }));

  return { totalMesActual: Number(totalMes.toFixed(2)), ultimos: ultimos };
}

function agregarGasto_(concepto, importe, categoria) {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Gastos');
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');
  sheet.appendRow([fecha, concepto, importe, categoria]);
}

function listarArchivosDrive_(query) {
  const q = String(query || '').toLowerCase().trim();
  const files = ALLOW_FULL_DRIVE_READ && q
    ? DriveApp.searchFiles(`trashed = false and title contains '${q.replace(/'/g, "\\'")}'`)
    : obtenerOCrearCarpeta_().getFiles();

  const names = [];
  while (files.hasNext() && names.length < 25) {
    const f = files.next();
    if (!q || f.getName().toLowerCase().includes(q)) {
      names.push({ name: f.getName(), type: f.getMimeType() });
    }
  }
  return names;
}

function leerNotaDeDrive_(titulo) {
  const target = String(titulo || '').toLowerCase().trim();
  if (!target) return { error: 'Falta el nombre de la nota.' };

  const files = ALLOW_FULL_DRIVE_READ
    ? DriveApp.searchFiles(`trashed = false and mimeType = '${MimeType.GOOGLE_DOCS}' and title contains '${target.replace(/'/g, "\\'")}'`)
    : obtenerOCrearCarpeta_().getFiles();

  while (files.hasNext()) {
    const f = files.next();
    if (f.getMimeType() === MimeType.GOOGLE_DOCS && f.getName().toLowerCase().includes(target)) {
      const text = DocumentApp.openById(f.getId()).getBody().getText();
      return { title: f.getName(), content: text.slice(0, 6000) };
    }
  }
  return { error: `No encontré ningún Google Doc llamado "${titulo}".` };
}

function guardarNotaEnDrive_(titulo, contenido) {
  const folder = obtenerOCrearCarpeta_();
  const cleanTitle = String(titulo || 'Notas rápidas').trim();
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'dd/MM/yyyy HH:mm');
  const existing = folder.getFilesByName(cleanTitle);
  let doc = null;

  while (existing.hasNext()) {
    const file = existing.next();
    if (file.getMimeType() === MimeType.GOOGLE_DOCS) {
      doc = DocumentApp.openById(file.getId());
      break;
    }
  }

  if (!doc) {
    doc = DocumentApp.create(cleanTitle);
    DriveApp.getFileById(doc.getId()).moveTo(folder);
  }

  doc.getBody().appendParagraph(`[${fecha}] ${String(contenido)}`);
  doc.saveAndClose();
}

// 7. GMAIL BAJO DEMANDA (RÁPIDO + LECTURA COMPLETA DE UN HILO)
function obtenerCorreosRecientes_(maxCount, soloNoLeidos, searchQuery) {
  const baseQuery = soloNoLeidos
    ? 'is:unread -category:promotions -category:social'
    : 'in:inbox -category:promotions -category:social';
  const query = searchQuery ? `${baseQuery} ${searchQuery}` : baseQuery;

  const threads = GmailApp.search(query, 0, maxCount);
  if (!threads || threads.length === 0) return [];

  const allMsgs = GmailApp.getMessagesForThreads(threads);
  return threads.map((th, idx) => {
    const msgs = allMsgs[idx];
    const m = msgs[msgs.length - 1];
    const fromClean = String(m.getFrom()).replace(/<.*?>/g, '').replace(/"/g, '').trim();
    return {
      threadId: th.getId(),
      from: fromClean || m.getFrom(),
      subject: m.getSubject() || '(Sin asunto)',
      date: Utilities.formatDate(m.getDate(), TIMEZONE, 'dd/MM HH:mm'),
      unread: th.isUnread(),
      important: th.isImportant()
    };
  });
}

function leerCorreoCompleto_(threadId) {
  const th = GmailApp.getThreadById(threadId);
  if (!th) return { error: 'Correo no encontrado.' };
  const msgs = th.getMessages();
  const m = msgs[msgs.length - 1];
  return {
    from: m.getFrom(),
    subject: m.getSubject(),
    date: Utilities.formatDate(m.getDate(), TIMEZONE, 'dd/MM/yyyy HH:mm'),
    body: String(m.getPlainBody() || '').replace(/\s+/g, ' ').trim().slice(0, 3500)
  };
}

// 8. DESCARGAR FOTOS, AUDIOS Y PDFs DE TELEGRAM
function descargarArchivoTelegram_(fileId, fallbackMime) {
  const infoRes = UrlFetchApp.fetch(
    `https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { muteHttpExceptions: true }
  );
  if (infoRes.getResponseCode() !== 200) return null;

  const info = JSON.parse(infoRes.getContentText());
  if (!info.ok || !info.result || !info.result.file_path) return null;

  const filePath = info.result.file_path;
  const fileRes = UrlFetchApp.fetch(
    `https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${filePath}`,
    { muteHttpExceptions: true }
  );
  if (fileRes.getResponseCode() !== 200) return null;

  const blob = fileRes.getBlob();
  const bytes = blob.getBytes();
  if (bytes.length > MAX_FILE_BYTES) return null;

  let mimeType = fallbackMime || blob.getContentType() || 'application/octet-stream';
  const lower = filePath.toLowerCase();
  if (mimeType === 'application/octet-stream') {
    if (lower.endsWith('.ogg') || lower.endsWith('.oga')) mimeType = 'audio/ogg';
    else if (lower.endsWith('.mp3')) mimeType = 'audio/mpeg';
    else if (lower.endsWith('.m4a')) mimeType = 'audio/mp4';
    else if (lower.endsWith('.pdf')) mimeType = 'application/pdf';
    else if (lower.endsWith('.png')) mimeType = 'image/png';
    else if (lower.endsWith('.webp')) mimeType = 'image/webp';
    else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mimeType = 'image/jpeg';
  }

  return {
    mimeType: mimeType,
    base64: Utilities.base64Encode(bytes)
  };
}

// 9. ENVÍO SEGURO A TELEGRAM
function sendTelegram(text, targetChatId) {
  const safeText = String(text).slice(0, 4000);
  const res = UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      chat_id: String(targetChatId || ALLOWED_CHAT_ID),
      text: safeText
    }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    console.error('Error enviando a Telegram:', res.getResponseCode(), res.getContentText());
  }
}
function sendTyping_(targetChatId) {
  try {
    UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendChatAction`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        chat_id: String(targetChatId || ALLOWED_CHAT_ID),
        action: 'typing'
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('Error enviando typing:', err);
  }
}


// 10. INICIALIZAR PERMISOS, CARPETA Y WEBHOOK
function inicializarTodo() {
  CalendarApp.getDefaultCalendar();
  GmailApp.search('in:inbox', 0, 1);
  const folder = obtenerOCrearCarpeta_();
  const ss = obtenerOCrearHoja_();
  DriveApp.getFileById(ss.getId()).moveTo(folder);

  if (!folder.getFilesByName('Notas rápidas').hasNext()) {
    guardarNotaEnDrive_('Notas rápidas', 'Carpeta del asistente inicializada.');
  }

  conectarWebhook();
  Logger.log('Carpeta en Drive: ' + folder.getUrl());
  Logger.log('Hoja de Tareas y Gastos: ' + ss.getUrl());
}

function conectarWebhook() {
  let url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook` +
    `?url=${encodeURIComponent(WEBAPP_URL)}` +
    `&drop_pending_updates=true` +
    `&allowed_updates=${encodeURIComponent(JSON.stringify(['message']))}`;

  if (TELEGRAM_SECRET) {
    url += `&secret_token=${encodeURIComponent(TELEGRAM_SECRET)}`;
  }

  const res = UrlFetchApp.fetch(url);
  Logger.log(res.getContentText());
}

function detenerBot() {
  const res = UrlFetchApp.fetch(
    `https://api.telegram.org/bot${TELEGRAM_TOKEN}/deleteWebhook?drop_pending_updates=true`
  );
  Logger.log(res.getContentText());
}
