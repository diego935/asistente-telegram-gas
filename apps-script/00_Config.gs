// =========================================================================
// 00_Config.gs — CONFIGURACIÓN, ROLES (RBAC), CUOTAS, LOGS Y SHEETS
// =========================================================================

const PROPS = PropertiesService.getScriptProperties();
const TELEGRAM_TOKEN = PROPS.getProperty('TELEGRAM_TOKEN') || '';
const ALLOWED_CHAT_ID = PROPS.getProperty('ALLOWED_CHAT_ID') || ''; // Propietario (owner)
const GEMINI_API_KEY = PROPS.getProperty('GEMINI_API_KEY') || '';
const TELEGRAM_SECRET = PROPS.getProperty('TELEGRAM_SECRET') || '';
const WEBAPP_URL = PROPS.getProperty('WEBAPP_URL') || '';

// Lista opcional de remitentes/dominios VIP separados por comas en Script Properties
const VIP_EMAIL_SENDERS = (PROPS.getProperty('VIP_EMAIL_SENDERS') || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

// --- Modelos y resiliencia ---
const TIMEZONE = 'Europe/Madrid';
const MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-2.5-flash'; // Modelo secundario ante errores 429/503
const GEMINI_MAX_RETRIES = 2;
const GEMINI_RETRY_DELAY_MS = 1800;

const TELEGRAM_MAX_RETRIES = 2;
const FALLBACK_EMAIL_ON_TG_FAIL = false;   // true = si falla Telegram en alertas críticas, envía copia a tu Gmail

// --- Ventanas y límites ---
const DEFAULT_ALERT_MIN = 35;
const MAX_LOOKAHEAD_MIN = 240;             // 4 horas
const MAX_EMAILS_AI = 30;
const CALENDAR_LOOKAHEAD_DAYS = 45;
const MAX_FILE_BYTES = 10 * 1024 * 1024;   // 10 MB
const ALLOW_FULL_DRIVE_READ = false;

// --- Universidad, Alarma y Compartidos ---
const UNI_GMAIL_LABEL = 'Universidad';
const UNI_CALENDAR_NAME = 'Universidad';   // Opcional: si tienes un calendario llamado así
const UNI_EMAIL_DOMAINS = [];              // Opcional: ej. ['tuuni.es']
const ALERTAR_CORREOS_URGENTES = true;

const SHARED_CALENDAR_NAME = 'Pareja';     // Calendario donde roles con cal:crear_compartido escriben directo
const SHARED_TASKS_LIST_NAME = 'Compartido'; // Lista de Google Tasks compartida
const ALARM_LEAD_MIN = 75;                 // Minutos antes del primer evento de mañana para proponer alarma

// --- Cuotas (umbrales de aviso para /cuota) ---
const GAS_DAILY_TRIGGER_LIMIT_SEC = 5400;  // 90 min/día (cuenta gratuita)
const GAS_DAILY_URLFETCH_LIMIT = 20000;
const DAILY_GEMINI_REQ_SOFT_LIMIT = 500;   // Ajusta según tu plan de AI Studio

// =========================================================================
// DEFINICIÓN DE ROLES GENÉRICOS (RBAC)
// =========================================================================
// Permisos disponibles:
// - admin                  : acceso total (owner)
// - cal:ver_huecos         : ver franjas ocupadas/libres sin títulos ni detalles
// - cal:crear_compartido   : crear eventos en SHARED_CALENDAR_NAME (avisa al owner)
// - cal:crear_aprobacion   : proponer eventos en tu calendario personal (con botones al owner)
// - tasks:compartido       : ver/añadir/completar tareas en SHARED_TASKS_LIST_NAME
// - gastos:compartido      : apuntar y ver gastos compartidos + balance
// - recados:enviar         : enviarte un recado directo a tu Telegram
// - uni:ver                : ver entregas y exámenes de la universidad

const ROLE_DEFINITIONS = {
  owner: {
    label: 'Propietario',
    dailyLimit: 9999,
    permissions: ['admin']
  },
  pareja: {
    label: 'Pareja',
    dailyLimit: 40,
    permissions: [
      'cal:ver_huecos',
      'cal:crear_compartido',
      'cal:crear_aprobacion',
      'tasks:compartido',
      'gastos:compartido',
      'recados:enviar'
    ]
  },
  familia: {
    label: 'Familia',
    dailyLimit: 20,
    permissions: ['cal:ver_huecos', 'cal:crear_aprobacion', 'recados:enviar']
  },
  compi_uni: {
    label: 'Compi Uni',
    dailyLimit: 20,
    permissions: ['uni:ver', 'recados:enviar']
  }
};

// =========================================================================
// GESTIÓN DE USUARIOS Y PERMISOS (GUARDADO EN Script Properties)
// =========================================================================

function obtenerMapaRoles_() {
  try {
    return JSON.parse(PROPS.getProperty('USER_ROLES_JSON') || '{}');
  } catch (_) {
    return {};
  }
}

function guardarMapaRoles_(map) {
  PROPS.setProperty('USER_ROLES_JSON', JSON.stringify(map || {}));
}

function obtenerUsuario_(chatId) {
  const id = String(chatId || '');
  if (!id) return null;
  if (id === String(ALLOWED_CHAT_ID)) {
    return { chatId: id, role: 'owner', name: 'Owner', blocked: false };
  }
  const map = obtenerMapaRoles_();
  const entry = map[id];
  if (!entry) return null;
  return {
    chatId: id,
    role: entry.role || '',
    name: entry.name || 'Usuario',
    blocked: Boolean(entry.blocked)
  };
}

function asignarRolUsuario_(chatId, roleName, displayName) {
  const id = String(chatId || '');
  if (!id || id === String(ALLOWED_CHAT_ID)) return { ok: false, error: 'No se puede reasignar al owner.' };
  const map = obtenerMapaRoles_();
  const prevName = (map[id] && map[id].name) || 'Usuario';

  if (roleName === 'blocked') {
    map[id] = { role: '', name: displayName || prevName, blocked: true };
  } else if (roleName === 'remove') {
    delete map[id];
  } else {
    if (!ROLE_DEFINITIONS[roleName]) return { ok: false, error: 'Rol desconocido: ' + roleName };
    map[id] = { role: roleName, name: displayName || prevName, blocked: false };
  }
  guardarMapaRoles_(map);
  return { ok: true };
}

function tienePermiso_(roleName, perm) {
  const def = ROLE_DEFINITIONS[roleName];
  if (!def || !Array.isArray(def.permissions)) return false;
  if (def.permissions.indexOf('admin') !== -1) return true;
  return def.permissions.indexOf(perm) !== -1;
}

function esOwner_(chatId) {
  return String(chatId || '') === String(ALLOWED_CHAT_ID);
}

// =========================================================================
// TELEMETRÍA DE CUOTAS DIARIAS (/cuota)
// =========================================================================

function hoyClaveFecha_() {
  return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
}

function leerCuotaHoy_() {
  const today = hoyClaveFecha_();
  let stats = null;
  try {
    stats = JSON.parse(PROPS.getProperty('QUOTA_STATS_JSON') || 'null');
  } catch (_) {
    stats = null;
  }
  if (!stats || stats.date !== today) {
    stats = {
      date: today,
      geminiReq: 0,
      geminiTokensIn: 0,
      geminiTokensOut: 0,
      byModel: {},
      byUser: {},
      triggerMs: 0,
      urlFetchCount: 0,
      warnedTrigger80: false,
      warnedGemini80: false
    };
  }
  return stats;
}

function actualizarCuota_(mutatorFn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return null;
  try {
    const stats = leerCuotaHoy_();
    mutatorFn(stats);
    PROPS.setProperty('QUOTA_STATS_JSON', JSON.stringify(stats));
    return stats;
  } finally {
    lock.releaseLock();
  }
}

function registrarUsoUrlFetch_(count) {
  actualizarCuota_(s => {
    s.urlFetchCount = (s.urlFetchCount || 0) + (count || 1);
  });
}

function registrarUsoGemini_(modelName, usageMetadata, userKey) {
  const inTok = Number(usageMetadata && usageMetadata.promptTokenCount) || 0;
  const outTok = Number(usageMetadata && usageMetadata.candidatesTokenCount) || 0;
  let shouldAlert = false;
  let reqTotal = 0;

  actualizarCuota_(s => {
    s.geminiReq = (s.geminiReq || 0) + 1;
    s.geminiTokensIn = (s.geminiTokensIn || 0) + inTok;
    s.geminiTokensOut = (s.geminiTokensOut || 0) + outTok;

    if (!s.byModel[modelName]) s.byModel[modelName] = { req: 0, tokens: 0 };
    s.byModel[modelName].req += 1;
    s.byModel[modelName].tokens += (inTok + outTok);

    const uk = String(userKey || 'owner');
    s.byUser[uk] = (s.byUser[uk] || 0) + 1;

    if (!s.warnedGemini80 && DAILY_GEMINI_REQ_SOFT_LIMIT > 0 && s.geminiReq >= Math.floor(DAILY_GEMINI_REQ_SOFT_LIMIT * 0.8)) {
      s.warnedGemini80 = true;
      shouldAlert = true;
      reqTotal = s.geminiReq;
    }
  });

  if (shouldAlert) {
    sendTelegram(`⚠️ Aviso de cuota: llevas ${reqTotal} peticiones a Gemini hoy (>80% de tu tope de ${DAILY_GEMINI_REQ_SOFT_LIMIT}).`, ALLOWED_CHAT_ID);
  }
}

function registrarTiempoTrigger_(elapsedMs) {
  let shouldAlert = false;
  let totalSec = 0;

  actualizarCuota_(s => {
    s.triggerMs = (s.triggerMs || 0) + Math.max(0, Number(elapsedMs) || 0);
    totalSec = Math.round(s.triggerMs / 1000);
    if (!s.warnedTrigger80 && totalSec >= Math.floor(GAS_DAILY_TRIGGER_LIMIT_SEC * 0.8)) {
      s.warnedTrigger80 = true;
      shouldAlert = true;
    }
  });

  if (shouldAlert) {
    sendTelegram(`⚠️ Aviso de cuota GAS: llevas ${totalSec}s / ${GAS_DAILY_TRIGGER_LIMIT_SEC}s de triggers hoy (>80%).`, ALLOWED_CHAT_ID);
  }
}

function comprobarLimiteUsuario_(user) {
  if (!user || user.role === 'owner') return { allowed: true };
  const def = ROLE_DEFINITIONS[user.role];
  const limit = def ? def.dailyLimit : 10;
  const stats = leerCuotaHoy_();
  const used = stats.byUser[user.chatId] || 0;
  if (used >= limit) {
    return { allowed: false, used: used, limit: limit };
  }
  return { allowed: true, used: used, limit: limit };
}

function formatearCuotaHoy_() {
  const s = leerCuotaHoy_();
  const trigSec = Math.round((s.triggerMs || 0) / 1000);
  const trigPct = ((trigSec / GAS_DAILY_TRIGGER_LIMIT_SEC) * 100).toFixed(1);
  const fetchPct = (((s.urlFetchCount || 0) / GAS_DAILY_URLFETCH_LIMIT) * 100).toFixed(1);
  const totalTok = (s.geminiTokensIn || 0) + (s.geminiTokensOut || 0);

  const lines = [
    `📊 Cuota aproximada de hoy (${s.date})`,
    `• Gemini total: ${s.geminiReq} req / ${DAILY_GEMINI_REQ_SOFT_LIMIT} (${(totalTok / 1000).toFixed(1)}k tokens)`
  ];

  Object.keys(s.byModel || {}).forEach(m => {
    const info = s.byModel[m];
    lines.push(`   ↳ ${m}: ${info.req} req (${(info.tokens / 1000).toFixed(1)}k tok)`);
  });

  lines.push(`• Triggers GAS: ${trigSec}s / ${GAS_DAILY_TRIGGER_LIMIT_SEC}s (${trigPct}%)`);
  lines.push(`• Llamadas HTTP: ${s.urlFetchCount || 0} / ${GAS_DAILY_URLFETCH_LIMIT} (${fetchPct}%)`);

  const userKeys = Object.keys(s.byUser || {});
  if (userKeys.length > 0) {
    const roleMap = obtenerMapaRoles_();
    const uParts = userKeys.map(k => {
      if (k === String(ALLOWED_CHAT_ID) || k === 'owner') return `Tú: ${s.byUser[k]}`;
      const name = (roleMap[k] && roleMap[k].name) || k;
      return `${name}: ${s.byUser[k]}`;
    });
    lines.push(`• Actividad IA: ${uParts.join(' | ')}`);
  }

  lines.push('\n(Estimación local del bot; la cuota oficial de Gemini está en AI Studio.)');
  return lines.join('\n');
}

// =========================================================================
// CARPETA DE DRIVE, HOJA DE CÁLCULO Y PESTAÑAS
// =========================================================================

function obtenerOCrearCarpeta_() {
  const folderId = PROPS.getProperty('ASSISTANT_FOLDER_ID');
  if (folderId) {
    try {
      return DriveApp.getFolderById(folderId);
    } catch (e) {
      console.error('No se encontró la carpeta guardada, creando nueva:', e);
    }
  }
  const folder = DriveApp.createFolder('Asistente Personal');
  PROPS.setProperty('ASSISTANT_FOLDER_ID', folder.getId());
  return folder;
}

function asegurarHoja_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (headers && headers.length > 0) sheet.appendRow(headers);
  } else if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    sheet.appendRow(headers);
  } else if (headers && headers.length > sheet.getLastColumn()) {
    // Añade columnas nuevas al final sin desplazar datos existentes (ej. FechaInicio en Plazos)
    const existingCols = sheet.getLastColumn();
    const missing = headers.slice(existingCols);
    sheet.getRange(1, existingCols + 1, 1, missing.length).setValues([missing]);
  }
  return sheet;
}

function obtenerOCrearHoja_() {
  const folder = obtenerOCrearCarpeta_();
  const sheetId = PROPS.getProperty('ASSISTANT_SHEET_ID');
  let ss = null;

  if (sheetId) {
    try {
      ss = SpreadsheetApp.openById(sheetId);
    } catch (e) {
      console.error('No se pudo abrir la hoja guardada, creando nueva:', e);
    }
  }

  if (!ss) {
    ss = SpreadsheetApp.create('Asistente Personal - Datos');
    const firstSheet = ss.getSheets()[0];
    firstSheet.setName('Gastos');
    firstSheet.appendRow(['Fecha', 'Concepto', 'Importe (€)', 'Categoría']);
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    PROPS.setProperty('ASSISTANT_SHEET_ID', ss.getId());
  }

  asegurarHoja_(ss, 'Gastos', ['Fecha', 'Concepto', 'Importe (€)', 'Categoría']);
  asegurarHoja_(ss, 'GastosCompartidos', ['Fecha', 'Concepto', 'Importe (€)', 'Categoría', 'PagadoPor']);
  asegurarHoja_(ss, 'Suscripciones', ['Nombre', 'Importe (€)', 'Categoría', 'Ciclo', 'ProximoCobro', 'Activa']);
  asegurarHoja_(ss, 'Plazos', ['Titulo', 'FechaLimite', 'Tipo', 'Origen', 'Estado', 'FechaInicio']);
  asegurarHoja_(ss, 'Memoria', ['Clave', 'Valor', 'Actualizado']);
  asegurarHoja_(ss, 'Logs', ['Fecha', 'Nivel', 'Origen', 'Mensaje']);

  return ss;
}

// =========================================================================
// LOGS Y DIAGNÓSTICO (/estado)
// =========================================================================

function registrarLog_(nivel, origen, mensaje) {
  const msgStr = String(mensaje || '').slice(0, 1000);
  if (nivel === 'ERROR') {
    console.error(`[${origen}] ${msgStr}`);
  } else {
    console.log(`[${nivel}][${origen}] ${msgStr}`);
  }

  try {
    const ss = obtenerOCrearHoja_();
    const sheet = asegurarHoja_(ss, 'Logs', ['Fecha', 'Nivel', 'Origen', 'Mensaje']);
    const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    sheet.appendRow([fecha, String(nivel || 'INFO'), String(origen || 'GAS'), msgStr]);

    const lastRow = sheet.getLastRow();
    if (lastRow > 301) {
      sheet.deleteRows(2, lastRow - 301);
    }
  } catch (err) {
    console.error('No se pudo escribir en Logs:', err);
  }
}

function obtenerUltimosLogs_(limit) {
  try {
    const ss = obtenerOCrearHoja_();
    const sheet = ss.getSheetByName('Logs');
    if (!sheet || sheet.getLastRow() < 2) return [];
    const total = sheet.getLastRow() - 1;
    const count = Math.min(limit || 5, total);
    const startRow = sheet.getLastRow() - count + 1;
    const rows = sheet.getRange(startRow, 1, count, 4).getValues();
    return rows.map(r => ({
      fecha: r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'dd/MM HH:mm') : String(r[0]).slice(5, 16),
      nivel: String(r[1]),
      origen: String(r[2]),
      mensaje: String(r[3]).slice(0, 120)
    }));
  } catch (_) {
    return [];
  }
}

function obtenerEstadoSistema_() {
  const lineas = ['🩺 Estado del asistente (v3)'];

  const propsOk = Boolean(TELEGRAM_TOKEN && ALLOWED_CHAT_ID && GEMINI_API_KEY && TELEGRAM_SECRET && WEBAPP_URL);
  lineas.push(`• Credenciales (Properties): ${propsOk ? '✅ Completas' : '⚠️ Falta alguna clave'}`);
  lineas.push(`• Modelo: ${MODEL} (fallback: ${FALLBACK_MODEL || 'off'})`);

  if (tasksDisponible_()) {
    try {
      const lists = listarListasTareas_();
      lineas.push(`• Google Tasks API: ✅ Activa (${lists.length} lista${lists.length === 1 ? '' : 's'})`);
    } catch (e) {
      lineas.push(`• Google Tasks API: ⚠️ Error (${e.message})`);
    }
  } else {
    lineas.push('• Google Tasks API: ❌ No activada (Servicios + → Tasks API)');
  }

  try {
    const cals = listarCalendarios_();
    lineas.push(`• Calendarios visibles: ${cals.length}`);
  } catch (e) {
    lineas.push(`• Calendarios: ⚠️ Error (${e.message})`);
  }

  try {
    const label = GmailApp.getUserLabelByName(UNI_GMAIL_LABEL);
    lineas.push(`• Etiqueta Gmail "${UNI_GMAIL_LABEL}": ${label ? '✅ Activa' : '⚠️ Pendiente de crear en Gmail'}`);
  } catch (e) {
    lineas.push(`• Gmail: ⚠️ Error (${e.message})`);
  }

  const usersCount = Object.keys(obtenerMapaRoles_()).length;
  const memsCount = obtenerMemorias_().length;
  const plazosCount = obtenerPlazosPendientes_().length;
  lineas.push(`• Usuarios extra: ${usersCount} | Memorias: ${memsCount} | Plazos activos: ${plazosCount}`);

  const logs = obtenerUltimosLogs_(5);
  if (logs.length === 0) {
    lineas.push('\n📋 Logs recientes: sin incidencias.');
  } else {
    lineas.push('\n📋 Últimos logs:');
    logs.reverse().forEach(l => {
      lineas.push(`• [${l.fecha}] ${l.nivel} (${l.origen}): ${l.mensaje}`);
    });
  }

  return lineas.join('\n');
}

// =========================================================================
// CACHÉ PARA BOTONES INTERACTIVOS (LÍMITE 64 BYTES EN TELEGRAM)
// =========================================================================

function guardarTokenCallback_(payload, ttlSec) {
  const token = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  CacheService.getScriptCache().put('cb_' + token, JSON.stringify(payload), ttlSec || 21600);
  return token;
}

function leerTokenCallback_(token) {
  const raw = CacheService.getScriptCache().get('cb_' + token);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function borrarTokenCallback_(token) {
  CacheService.getScriptCache().remove('cb_' + token);
}
