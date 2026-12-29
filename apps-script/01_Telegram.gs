// =========================================================================
// 01_Telegram.gs — doGet (ALARMA MACRODROID), doPost (RBAC + COMANDOS),
//                  CALLBACKS INTERACTIVOS Y ENVÍO RESILIENTE
// =========================================================================

// Endpoint GET llamado por el Cloudflare Worker (/alarm) para MacroDroid
function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (!TELEGRAM_SECRET || params.secret !== TELEGRAM_SECRET) {
      return ContentService.createTextOutput(JSON.stringify({ enabled: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (params.action === 'alarm') {
      const alarmData = obtenerAlarmaManana_();
      return ContentService.createTextOutput(JSON.stringify(alarmData))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    registrarLog_('ERROR', 'doGet', err.message || String(err));
    return ContentService.createTextOutput(JSON.stringify({ enabled: false, error: 'Internal error' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return HtmlService.createHtmlOutput('OK');
    }

    const update = JSON.parse(e.postData.contents);

    // 1. Pulsaciones de botones inline (callback_query)
    if (update.callback_query) {
      if (!registrarUpdateSiNuevo_(update.update_id)) {
        return HtmlService.createHtmlOutput('OK');
      }
      manejarCallbackQuery_(update.callback_query);
      return HtmlService.createHtmlOutput('OK');
    }

    // 2. Mensajes normales y multimedia (solo chats privados)
    const msg = update.message;
    if (!msg) return HtmlService.createHtmlOutput('OK');
    if (msg.chat && msg.chat.type && msg.chat.type !== 'private') {
      return HtmlService.createHtmlOutput('OK');
    }
    if (msg.from && msg.from.is_bot) return HtmlService.createHtmlOutput('OK');

    const nowSec = Math.floor(Date.now() / 1000);
    if (msg.date && (nowSec - msg.date) > 120) return HtmlService.createHtmlOutput('OK');

    // Freno antibucle
    if (!registrarUpdateSiNuevo_(update.update_id)) {
      return HtmlService.createHtmlOutput('OK');
    }

    const userId = String(msg.from ? msg.from.id : '');
    const replyChatId = String(msg.chat ? msg.chat.id : userId);
    const displayName = [msg.from && msg.from.first_name, msg.from && msg.from.last_name]
      .filter(Boolean).join(' ') || (msg.from && msg.from.username) || 'Usuario';

    // Control de acceso RBAC
    const user = obtenerUsuario_(userId);
    if (!user) {
      notificarSolicitudAcceso_(userId, displayName, msg.text || '[Multimedia]');
      sendTelegram('👋 Hola. Tu acceso está pendiente de aprobación por el propietario del bot.', replyChatId);
      return HtmlService.createHtmlOutput('OK');
    }
    if (user.blocked || !user.role) {
      return HtmlService.createHtmlOutput('OK');
    }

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

    let mediaData = null;
    let defaultPrompt = '';
    let mediaLabel = '';

    if (hasPhoto) {
      const bestPhoto = msg.photo[msg.photo.length - 1];
      mediaData = descargarArchivoTelegram_(bestPhoto.file_id, 'image/jpeg');
      defaultPrompt = 'Analiza esta imagen: si es un ticket o factura usa proponer_ticket; si tiene fechas o entregas dime qué apuntar.';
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
        ? 'Lee este PDF y extrae las fechas, entregas, exámenes o tareas relevantes.'
        : 'Analiza este archivo y dime qué debo apuntar.';
      mediaLabel = docMime === 'application/pdf' ? '[PDF]' : '[Archivo]';
    }

    if ((hasPhoto || hasVoice || hasAudio || hasSupportedDoc) && !mediaData) {
      sendTelegram('No he podido descargar el archivo de Telegram (supera 10 MB o falló la conexión).', replyChatId);
      return HtmlService.createHtmlOutput('OK');
    }

    const userText = ((hasText ? msg.text : msg.caption) || defaultPrompt).trim();

    // 3. Comandos directos a 0 tokens
    if (!mediaData && userText.startsWith('/')) {
      const handled = manejarComandoDirecto_(userText, user, replyChatId);
      if (handled) return HtmlService.createHtmlOutput('OK');
    }

    // 4. Tope diario por rol (para invitados)
    const quotaCheck = comprobarLimiteUsuario_(user);
    if (!quotaCheck.allowed) {
      sendTelegram(`Has alcanzado tu límite diario de consultas (${quotaCheck.limit}/día). Mañana se reinicia.`, replyChatId);
      return HtmlService.createHtmlOutput('OK');
    }

    sendTyping_(replyChatId);
    procesarConIA(userText, user, replyChatId, mediaData, mediaLabel);

  } catch (err) {
    registrarLog_('ERROR', 'doPost', err.message || String(err));
  }
  return HtmlService.createHtmlOutput('OK');
}

// =========================================================================
// SOLICITUD DE ACCESO Y GESTIÓN DE ROLES DESDE TELEGRAM
// =========================================================================

function notificarSolicitudAcceso_(newUserId, displayName, sampleText) {
  // Evitar spam si la misma persona escribe 5 veces seguidas
  const cache = CacheService.getScriptCache();
  const dedupKey = 'access_req_' + newUserId;
  if (cache.get(dedupKey)) return;
  cache.put(dedupKey, '1', 600);

  const token = guardarTokenCallback_({ chatId: newUserId, name: displayName }, 21600);
  const roleKeys = Object.keys(ROLE_DEFINITIONS).filter(r => r !== 'owner');
  const rows = [];
  roleKeys.forEach(rk => {
    rows.push([{ text: `✅ Dar rol: ${ROLE_DEFINITIONS[rk].label}`, callback_data: `role_set:${rk}:${token}` }]);
  });
  rows.push([{ text: '🚫 Bloquear', callback_data: `role_set:blocked:${token}` }]);

  sendTelegram(
    `🔐 Nueva persona intentando usar el bot:\n` +
    `• Nombre: ${displayName}\n` +
    `• ID: ${newUserId}\n` +
    `• Mensaje: "${String(sampleText).slice(0, 120)}"\n\n` +
    `¿Qué rol le asignas?`,
    ALLOWED_CHAT_ID,
    { inline_keyboard: rows }
  );
}

function enviarGestionRoles_(replyChatId) {
  const map = obtenerMapaRoles_();
  const ids = Object.keys(map);
  const roleDesc = Object.keys(ROLE_DEFINITIONS)
    .filter(r => r !== 'owner')
    .map(r => `• ${r} (${ROLE_DEFINITIONS[r].dailyLimit}/día): ${ROLE_DEFINITIONS[r].permissions.join(', ')}`);

  if (ids.length === 0) {
    sendTelegram(
      `🔐 Gestión de roles\n\nAún no hay otros usuarios registrados.\nCuando alguien escriba al bot, te llegará un mensaje con botones para asignarle rol.\n\nRoles definidos:\n${roleDesc.join('\n')}`,
      replyChatId
    );
    return;
  }

  const lines = ['🔐 Usuarios con acceso / bloqueados:\n'];
  const kb = [];

  ids.forEach((uid, idx) => {
    const info = map[uid];
    const estado = info.blocked ? '🚫 Bloqueado' : `✅ ${info.role}`;
    lines.push(`${idx + 1}. ${info.name} (${uid}) — ${estado}`);
    const token = guardarTokenCallback_({ chatId: uid, name: info.name }, 21600);

    const row = [];
    Object.keys(ROLE_DEFINITIONS).filter(r => r !== 'owner').slice(0, 2).forEach(rk => {
      row.push({ text: `${idx + 1}→${rk}`, callback_data: `role_set:${rk}:${token}` });
    });
    row.push({ text: `🗑️ Quitar #${idx + 1}`, callback_data: `role_set:remove:${token}` });
    kb.push(row);
  });

  lines.push(`\nRoles disponibles:\n${roleDesc.join('\n')}`);
  sendTelegram(lines.join('\n'), replyChatId, { inline_keyboard: kb });
}

// =========================================================================
// COMANDOS DIRECTOS (0 TOKENS — CON FILTRADO POR PERMISOS)
// =========================================================================

function manejarComandoDirecto_(text, user, replyChatId) {
  const cmd = text.split(/\s+/)[0].toLowerCase().split('@')[0];
  const isOwner = user.role === 'owner';

  if (cmd === '/start' || cmd === '/ayuda' || cmd === '/help') {
    if (isOwner) {
      sendTelegram(
        '🤖 Asistente Personal v3 listo.\n\n' +
        'Comandos rápidos (0 tokens):\n' +
        '• /hoy — Agenda multi-calendario, Tasks, plazos y uni\n' +
        '• /tareas — Google Tasks con botones para completar\n' +
        '• /uni — Correos de Universidad (leer, marcar leído y extraer fechas)\n' +
        '• /entregas — Cuenta atrás de entregas y plazos activos\n' +
        '• /examenes — Próximos exámenes con cuenta atrás\n' +
        '• /gastos — Gastos personales, compartidos y suscripciones\n' +
        '• /memoria — Ver memoria persistente\n' +
        '• /cuota — Consumo diario de Gemini, triggers y HTTP\n' +
        '• /roles — Gestionar permisos de otros usuarios\n' +
        '• /estado — Diagnóstico y últimos logs\n' +
        '• /reset — Reiniciar conversación temporal',
        replyChatId
      );
    } else {
      const def = ROLE_DEFINITIONS[user.role];
      const perms = (def && def.permissions) || [];
      const caps = [];
      if (perms.indexOf('cal:ver_huecos') !== -1) caps.push('• Consultar huecos libres/ocupados');
      if (perms.indexOf('cal:crear_compartido') !== -1) caps.push(`• Añadir eventos en "${SHARED_CALENDAR_NAME}"`);
      if (perms.indexOf('cal:crear_aprobacion') !== -1) caps.push('• Proponer eventos (con confirmación)');
      if (perms.indexOf('tasks:compartido') !== -1) caps.push(`• Gestionar lista compartida "${SHARED_TASKS_LIST_NAME}" (/tareas)`);
      if (perms.indexOf('gastos:compartido') !== -1) caps.push('• Apuntar gastos compartidos y tickets (/gastos)');
      if (perms.indexOf('uni:ver') !== -1) caps.push('• Ver entregas y exámenes (/entregas, /examenes)');
      if (perms.indexOf('recados:enviar') !== -1) caps.push('• Dejar recados directos');

      sendTelegram(
        `👋 Hola ${user.name}. Tu rol actual es: ${def ? def.label : user.role}.\n\n` +
        `Puedes:\n${caps.join('\n')}\n\nEscríbeme con normalidad o usa /reset para empezar conversación nueva.`,
        replyChatId
      );
    }
    return true;
  }

  if (cmd === '/reset') {
    CacheService.getScriptCache().remove('chat_history_' + replyChatId);
    sendTelegram('Memoria temporal borrada. Empezamos conversación de cero.', replyChatId);
    return true;
  }

  // Comandos que pueden usar invitados según permisos
  if (cmd === '/tareas' && (isOwner || tienePermiso_(user.role, 'tasks:compartido'))) {
    enviarListaTareasInteractiva_(replyChatId, isOwner ? '' : SHARED_TASKS_LIST_NAME);
    return true;
  }

  if (cmd === '/entregas' && (isOwner || tienePermiso_(user.role, 'uni:ver'))) {
    sendTelegram(construirVistaEntregas_(false), replyChatId);
    return true;
  }

  if (cmd === '/examenes' && (isOwner || tienePermiso_(user.role, 'uni:ver'))) {
    sendTelegram(construirVistaEntregas_(true), replyChatId);
    return true;
  }

  if (cmd === '/gastos' && (isOwner || tienePermiso_(user.role, 'gastos:compartido'))) {
    if (isOwner) {
      sendTelegram(formatearResumenGastosCompleto_(), replyChatId);
    } else {
      sendTelegram(formatearResumenCompartidos_(), replyChatId);
    }
    return true;
  }

  // Comandos exclusivos del owner
  if (!isOwner) {
    sendTelegram('No tienes permiso para ejecutar ese comando.', replyChatId);
    return true;
  }

  if (cmd === '/hoy') {
    sendTelegram(construirResumenHoy_(), replyChatId);
    return true;
  }

  if (cmd === '/uni') {
    enviarCorreosUniInteractivos_(replyChatId);
    return true;
  }

  if (cmd === '/memoria') {
    const mems = obtenerMemorias_();
    if (mems.length === 0) {
      sendTelegram('🧠 Memoria persistente vacía.', replyChatId);
      return true;
    }
    sendTelegram(`🧠 Memoria persistente (${mems.length}):\n\n${mems.map(m => `• ${m.key}: ${m.value}`).join('\n')}`, replyChatId);
    return true;
  }

  if (cmd === '/cuota') {
    sendTelegram(formatearCuotaHoy_(), replyChatId);
    return true;
  }

  if (cmd === '/roles') {
    enviarGestionRoles_(replyChatId);
    return true;
  }

  if (cmd === '/estado') {
    sendTelegram(obtenerEstadoSistema_(), replyChatId);
    return true;
  }

  return false;
}

function enviarListaTareasInteractiva_(replyChatId, forcedListName) {
  if (!tasksDisponible_()) {
    sendTelegram('⚠️ Google Tasks API no está activada todavía (Servicios + → Tasks API).', replyChatId);
    return;
  }

  const res = obtenerTareasGoogle_(forcedListName || '', false);
  if (res.error) {
    sendTelegram('⚠️ ' + res.error, replyChatId);
    return;
  }

  const tasks = res.tasks || [];
  if (tasks.length === 0) {
    sendTelegram(`✅ No hay tareas pendientes en "${res.listName}".`, replyChatId);
    return;
  }

  const lines = [];
  const keyboard = [];

  tasks.slice(0, 10).forEach((t, idx) => {
    const dueStr = t.due ? ` (vence ${t.due.slice(0, 10)})` : '';
    lines.push(`${idx + 1}. ${t.title}${dueStr}`);

    const token = guardarTokenCallback_({
      listId: res.listId,
      taskId: t.id,
      title: t.title
    }, 21600);

    const shortTitle = t.title.length > 28 ? t.title.slice(0, 27) + '…' : t.title;
    keyboard.push([{ text: `✅ ${idx + 1}. ${shortTitle}`, callback_data: `tk_done:${token}` }]);
  });

  const extra = tasks.length > 10 ? `\n\n(+${tasks.length - 10} tareas más)` : '';
  sendTelegram(
    `✅ Tareas pendientes (${res.listName}):\n\n${lines.join('\n')}${extra}\n\nPulsa para completar:`,
    replyChatId,
    { inline_keyboard: keyboard }
  );
}

function enviarCorreosUniInteractivos_(replyChatId) {
  const mails = obtenerCorreosRecientes_(8, false, '', true);
  if (mails.length === 0) {
    sendTelegram(
      `🎓 No hay correos en la sección "${UNI_GMAIL_LABEL}".\nCuando configures el filtro en Gmail con la etiqueta "${UNI_GMAIL_LABEL}", aparecerán aquí.`,
      replyChatId
    );
    return;
  }

  const lines = [];
  const keyboard = [];

  mails.forEach((m, idx) => {
    const icon = m.unread ? '🔴' : '⚪';
    lines.push(`${idx + 1}. ${icon} [${m.date}] ${m.from}: ${m.subject}`);

    const row = [
      { text: `📖 #${idx + 1}`, callback_data: `mail_open:${m.threadId}` },
      { text: `📅 Fechas #${idx + 1}`, callback_data: `mail_ext:${m.threadId}` }
    ];
    if (m.unread) {
      row.push({ text: `✅ Leído`, callback_data: `mail_read:${m.threadId}` });
    }
    keyboard.push(row);
  });

  sendTelegram(
    `🎓 Correos de Universidad (${UNI_GMAIL_LABEL}):\n🔴 sin leer | ⚪ leído\n\n${lines.join('\n')}`,
    replyChatId,
    { inline_keyboard: keyboard }
  );
}

// =========================================================================
// MANEJADOR DE BOTONES INTERACTIVOS (CALLBACK_QUERY)
// =========================================================================

function manejarCallbackQuery_(cb) {
  const fromId = String(cb.from ? cb.from.id : '');
  const user = obtenerUsuario_(fromId);
  if (!user || user.blocked || !user.role) {
    answerCallbackQuery_(cb.id, 'No autorizado.');
    return;
  }

  const data = String(cb.data || '');
  const chatId = String(cb.message && cb.message.chat ? cb.message.chat.id : fromId);
  const messageId = cb.message ? cb.message.message_id : null;
  const parts = data.split(':');
  const action = parts[0];
  const arg1 = parts[1] || '';
  const arg2 = parts[2] || '';

  try {
    // --- 1. Completar tarea de Google Tasks ---
    if (action === 'tk_done') {
      const info = leerTokenCallback_(arg1);
      if (!info) return answerCallbackQuery_(cb.id, 'Botón caducado. Usa /tareas.');
      const res = completarTareaGooglePorId_(info.listId, info.taskId);
      if (!res.ok) return answerCallbackQuery_(cb.id, 'No se pudo completar.');
      borrarTokenCallback_(arg1);
      answerCallbackQuery_(cb.id, `✅ Hecha: ${info.title}`);
      quitarBotonPorCallback_(chatId, messageId, cb.message, data);
      sendTelegram(`✅ Tarea completada: ${info.title}`, chatId);
      return;
    }

    // --- 2. Pasar tareas pendientes de hoy a mañana (Cierre nocturno) ---
    if (action === 'tk_tomorrow') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const moved = pasarTareasHoyAManana_();
      answerCallbackQuery_(cb.id, moved > 0 ? `${moved} tarea(s) movidas a mañana.` : 'No había tareas vencidas.');
      quitarBotonPorCallback_(chatId, messageId, cb.message, data);
      return;
    }

    // --- 3. Gestión de roles (solo owner) ---
    if (action === 'role_set') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const roleName = arg1;
      const info = leerTokenCallback_(arg2);
      if (!info) return answerCallbackQuery_(cb.id, 'Botón caducado. Usa /roles.');

      const res = asignarRolUsuario_(info.chatId, roleName, info.name);
      borrarTokenCallback_(arg2);
      if (!res.ok) return answerCallbackQuery_(cb.id, res.error || 'Error.');

      let textoEstado = '';
      if (roleName === 'blocked') {
        textoEstado = `🚫 ${info.name} ha sido bloqueado.`;
      } else if (roleName === 'remove') {
        textoEstado = `🗑️ Acceso revocado para ${info.name}.`;
      } else {
        const label = ROLE_DEFINITIONS[roleName] ? ROLE_DEFINITIONS[roleName].label : roleName;
        textoEstado = `✅ ${info.name} ahora tiene el rol "${label}".`;
        sendTelegram(`✅ Acceso aprobado con el rol "${label}". Escribe /start para ver qué puedes hacer.`, info.chatId);
      }
      answerCallbackQuery_(cb.id, 'Actualizado.');
      if (messageId) editMessageText_(chatId, messageId, textoEstado);
      return;
    }

    // --- 4. Confirmar / cancelar borrado de evento ---
    if (action === 'cal_del_ok' || action === 'cal_del_no') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const info = leerTokenCallback_(arg1);
      borrarTokenCallback_(arg1);
      if (!info) {
        answerCallbackQuery_(cb.id, 'Confirmación caducada.');
        if (messageId) editMessageReplyMarkup_(chatId, messageId, { inline_keyboard: [] });
        return;
      }
      if (action === 'cal_del_no') {
        answerCallbackQuery_(cb.id, 'Cancelado.');
        if (messageId) editMessageText_(chatId, messageId, `❌ Borrado cancelado. "${info.title}" sigue en tu calendario.`);
        return;
      }
      const delRes = ejecutarBorradoEventoConfirmado_(info);
      answerCallbackQuery_(cb.id, delRes.ok ? 'Eliminado.' : 'Error al eliminar.');
      if (messageId) {
        editMessageText_(chatId, messageId, delRes.ok
          ? `🗑️ Evento eliminado: ${info.title} (${info.when}) [${info.calendarName}]`
          : `⚠️ Error eliminando "${info.title}": ${delRes.error}`);
      }
      return;
    }

    // --- 5. Aprobar / rechazar evento propuesto por invitado ---
    if (action === 'cal_app_ok' || action === 'cal_app_no') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const info = leerTokenCallback_(arg1);
      borrarTokenCallback_(arg1);
      if (!info) return answerCallbackQuery_(cb.id, 'Propuesta caducada.');

      if (action === 'cal_app_no') {
        answerCallbackQuery_(cb.id, 'Propuesta rechazada.');
        if (messageId) editMessageText_(chatId, messageId, `❌ Rechazaste el evento de ${info.requesterName}: ${info.title}`);
        sendTelegram(`❌ Tu propuesta de evento "${info.title}" no fue aceptada.`, info.requesterChatId);
        return;
      }

      const created = crearEventoCalendario_(info.eventArgs);
      if (created.ok) {
        answerCallbackQuery_(cb.id, 'Evento añadido.');
        if (messageId) editMessageText_(chatId, messageId, `✅ Aceptado y añadido a [${created.calendarName}]: ${info.title}`);
        sendTelegram(`✅ Evento confirmado y añadido al calendario: ${info.title}`, info.requesterChatId);
      } else {
        answerCallbackQuery_(cb.id, 'Error creando evento.');
        if (messageId) editMessageText_(chatId, messageId, `⚠️ No se pudo crear "${info.title}": ${created.error}`);
      }
      return;
    }

    // --- 6. Posponer o marcar como visto recordatorio de calendario ---
    if (action === 'alert_snooze') {
      const info = leerTokenCallback_(arg1);
      if (!info) return answerCallbackQuery_(cb.id, 'Recordatorio caducado.');
      programarSnoozeAlerta_(info, 15);
      borrarTokenCallback_(arg1);
      answerCallbackQuery_(cb.id, '⏰ Pospuesto ~15 min.');
      if (messageId) editMessageReplyMarkup_(chatId, messageId, { inline_keyboard: [] });
      sendTelegram(`⏰ Te volveré a avisar en ~15 min: ${info.title}`, chatId);
      return;
    }
    if (action === 'alert_ok') {
      borrarTokenCallback_(arg1);
      answerCallbackQuery_(cb.id, '✅ Visto.');
      if (messageId) editMessageReplyMarkup_(chatId, messageId, { inline_keyboard: [] });
      return;
    }

    // --- 7. Correos: leer, marcar leído, extraer fechas (IA bajo demanda) y seguir plazo ---
    if (action === 'mail_open') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      answerCallbackQuery_(cb.id, 'Abriendo correo...');
      const mail = leerCorreoCompleto_(arg1);
      if (mail.error) return sendTelegram('⚠️ ' + mail.error, chatId);

      const txt = `📧 ${mail.subject}\nDe: ${mail.from}\nFecha: ${mail.date}\n\n${mail.body.slice(0, 3200)}`;
      sendTelegram(txt, chatId, {
        inline_keyboard: [[
          { text: '📅 Extraer fechas', callback_data: `mail_ext:${arg1}` },
          { text: '📌 Seguir plazo', callback_data: `mail_plz:${arg1}` },
          { text: '✅ Leído', callback_data: `mail_read:${arg1}` }
        ]]
      });
      return;
    }

    if (action === 'mail_read') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const res = marcarCorreoLeido_(arg1);
      answerCallbackQuery_(cb.id, res.ok ? '✅ Marcado como leído.' : 'No encontrado.');
      if (res.ok) quitarBotonPorCallback_(chatId, messageId, cb.message, data);
      return;
    }

    if (action === 'mail_ext' || action === 'mail_plz') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      answerCallbackQuery_(cb.id, 'Analizando correo con IA...');
      sendTyping_(chatId);
      const isPlazo = (action === 'mail_plz');
      extraerFechasDeCorreoConIA_(arg1, chatId, isPlazo);
      return;
    }

    // --- 8. Guardar propuesta extraída de correo (evento / entrega / plazo) ---
    if (action === 'ext_save') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      const info = leerTokenCallback_(arg1);
      borrarTokenCallback_(arg1);
      if (!info) return answerCallbackQuery_(cb.id, 'Propuesta caducada.');

      if (info.saveType === 'plazo') {
        const saved = agregarPlazo_(info.title, info.date, info.category || 'Plazo', 'Correo', info.startDate || '');
        if (!saved.ok) {
          answerCallbackQuery_(cb.id, 'Error guardando plazo.');
          if (messageId) editMessageText_(chatId, messageId, `⚠️ No se pudo guardar "${info.title}": ${saved.error}`);
          return;
        }
        const rangoTxt = saved.startDate
          ? formatearRangoPlazo_(saved.startDate, saved.dueDate)
          : formatearFechaCorta_(saved.dueDate);
        answerCallbackQuery_(cb.id, '📌 Plazo guardado.');
        if (messageId) editMessageText_(chatId, messageId, `📌 Plazo guardado en seguimiento: ${saved.title} (${rangoTxt})`);
      } else {
        const res = crearEventoCalendario_({
          title: info.title,
          start: info.date,
          allDay: !info.hasTime,
          calendarName: info.calendarName || UNI_CALENDAR_NAME
        });
        if (info.alsoPlazo) {
          agregarPlazo_(info.title, String(info.date).slice(0, 10), info.category || 'Entrega', 'Universidad', info.startDate || '');
        }
        const rangoExtra = info.startDate
          ? ` · plazo ${formatearRangoPlazo_(info.startDate, String(info.date).slice(0, 10))}`
          : '';
        answerCallbackQuery_(cb.id, res.ok ? '📅 Guardado.' : 'Error.');
        if (messageId) {
          editMessageText_(chatId, messageId, res.ok
            ? `✅ Apuntado en [${res.calendarName}]: ${info.title} (${info.date})${rangoExtra}`
            : `⚠️ Error guardando: ${res.error}`);
        }
      }
      return;
    }

    if (action === 'ext_skip') {
      borrarTokenCallback_(arg1);
      answerCallbackQuery_(cb.id, 'Descartado.');
      if (messageId) editMessageText_(chatId, messageId, '❌ Descartado.');
      return;
    }

    // --- 9. Confirmación de tickets (Personal / Compartido / Descartar) ---
    if (action === 'tkt_per' || action === 'tkt_shr' || action === 'tkt_no') {
      const info = leerTokenCallback_(arg1);
      borrarTokenCallback_(arg1);
      if (!info) return answerCallbackQuery_(cb.id, 'Ticket caducado.');

      if (action === 'tkt_no') {
        answerCallbackQuery_(cb.id, 'Ticket descartado.');
        if (messageId) editMessageText_(chatId, messageId, `❌ Ticket descartado (${info.concept} - ${info.amount} €).`);
        return;
      }

      if (action === 'tkt_per') {
        if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario para gastos personales.');
        agregarGasto_(info.concept, info.amount, info.category);
        answerCallbackQuery_(cb.id, '✅ Guardado en gastos personales.');
        if (messageId) editMessageText_(chatId, messageId, `✅ Gasto personal guardado: ${info.concept} — ${Number(info.amount).toFixed(2)} € (${info.category})`);
        return;
      }

      if (action === 'tkt_shr') {
        const payer = esOwner_(fromId) ? 'Tú' : user.name;
        agregarGastoCompartido_(info.concept, info.amount, info.category, payer);
        answerCallbackQuery_(cb.id, '💑 Guardado en compartidos.');
        if (messageId) editMessageText_(chatId, messageId, `💑 Gasto compartido guardado: ${info.concept} — ${Number(info.amount).toFixed(2)} € (${info.category}, pagado por ${payer})`);
        if (!esOwner_(fromId)) {
          sendTelegram(`💑 ${user.name} ha registrado un gasto compartido: ${info.concept} — ${Number(info.amount).toFixed(2)} €`, ALLOWED_CHAT_ID);
        }
        return;
      }
    }

    // --- 10. Ajuste de alarma de mañana (MacroDroid) ---
    if (action === 'alm_adj' || action === 'alm_off') {
      if (!esOwner_(fromId)) return answerCallbackQuery_(cb.id, 'Solo propietario.');
      if (action === 'alm_off') {
        guardarOverrideAlarma_({ enabled: false });
        answerCallbackQuery_(cb.id, '🚫 Sin alarma mañana.');
        if (messageId) editMessageText_(chatId, messageId, '🚫 Alarma de mañana desactivada (MacroDroid no creará alarma).');
        return;
      }
      const deltaMin = Number(arg1) || 0;
      const updated = ajustarAlarmaManana_(deltaMin);
      const hh = String(updated.hour).padStart(2, '0');
      const mm = String(updated.minute).padStart(2, '0');
      answerCallbackQuery_(cb.id, `⏰ Alarma ajustada a ${hh}:${mm}`);
      if (messageId) {
        editMessageText_(
          chatId,
          messageId,
          `⏰ Alarma de mañana actualizada a las ${hh}:${mm} (${updated.label}).`,
          construirTecladoAlarma_()
        );
      }
      return;
    }

    answerCallbackQuery_(cb.id, 'Acción no reconocida.');
  } catch (err) {
    registrarLog_('ERROR', 'callback_query', `${action}: ${err.message || err}`);
    answerCallbackQuery_(cb.id, 'Hubo un error ejecutando la acción.');
  }
}

function quitarBotonPorCallback_(chatId, messageId, originalMsg, targetCallbackData) {
  if (!messageId || !originalMsg || !originalMsg.reply_markup || !Array.isArray(originalMsg.reply_markup.inline_keyboard)) {
    return;
  }
  const updatedKb = originalMsg.reply_markup.inline_keyboard
    .map(row => row.filter(btn => btn.callback_data !== targetCallbackData))
    .filter(row => row.length > 0);
  editMessageReplyMarkup_(chatId, messageId, { inline_keyboard: updatedKb });
}

// =========================================================================
// ANTIBUCLE, DESCARGA MULTIMEDIA Y ENVÍO RESILIENTE A TELEGRAM
// =========================================================================

function registrarUpdateSiNuevo_(updateId) {
  if (updateId === undefined || updateId === null) return true;
  const idStr = String(updateId);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;

  try {
    let list = [];
    try {
      list = JSON.parse(PROPS.getProperty('PROCESSED_UPDATES') || '[]');
    } catch (_) {
      list = [];
    }
    if (list.indexOf(idStr) !== -1) return false;
    list.push(idStr);
    if (list.length > 50) list = list.slice(-50);
    PROPS.setProperty('PROCESSED_UPDATES', JSON.stringify(list));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function descargarArchivoTelegram_(fileId, fallbackMime) {
  registrarUsoUrlFetch_(1);
  const infoRes = UrlFetchApp.fetch(
    `https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { muteHttpExceptions: true }
  );
  if (infoRes.getResponseCode() !== 200) return null;

  const info = JSON.parse(infoRes.getContentText());
  if (!info.ok || !info.result || !info.result.file_path) return null;
  if (info.result.file_size && info.result.file_size > MAX_FILE_BYTES) return null;

  const filePath = info.result.file_path;
  registrarUsoUrlFetch_(1);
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

  return { mimeType: mimeType, base64: Utilities.base64Encode(bytes) };
}

function trocearTextoTelegram_(text, maxLen) {
  const str = String(text || '');
  const limit = maxLen || 3950;
  if (str.length <= limit) return [str];

  const chunks = [];
  let rest = str;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit * 0.5)) cut = rest.lastIndexOf(' ', limit);
    if (cut <= 0) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function sendTelegram(text, targetChatId, replyMarkup, isCriticalAlert) {
  const chatId = String(targetChatId || ALLOWED_CHAT_ID);
  const chunks = trocearTextoTelegram_(text, 3950);
  let allOk = true;

  for (let c = 0; c < chunks.length; c++) {
    const isLast = (c === chunks.length - 1);
    const payload = { chat_id: chatId, text: chunks[c] };
    if (isLast && replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    let sent = false;
    let lastErr = '';

    for (let attempt = 1; attempt <= TELEGRAM_MAX_RETRIES + 1; attempt++) {
      try {
        registrarUsoUrlFetch_(1);
        const res = UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify(payload),
          muteHttpExceptions: true
        });
        const code = res.getResponseCode();
        if (code === 200) {
          sent = true;
          break;
        }
        lastErr = `HTTP ${code}: ${res.getContentText().slice(0, 200)}`;
        if ((code === 429 || code >= 500) && attempt <= TELEGRAM_MAX_RETRIES) {
          Utilities.sleep(1500 * attempt);
          continue;
        }
        break;
      } catch (err) {
        lastErr = String(err.message || err);
        if (attempt <= TELEGRAM_MAX_RETRIES) {
          Utilities.sleep(1500 * attempt);
          continue;
        }
        break;
      }
    }

    if (!sent) {
      allOk = false;
      registrarLog_('ERROR', 'sendTelegram', lastErr);
    }
  }

  // Respaldo opcional por correo si falla una alerta crítica para el owner
  if (!allOk && isCriticalAlert && FALLBACK_EMAIL_ON_TG_FAIL && chatId === String(ALLOWED_CHAT_ID)) {
    try {
      const myEmail = Session.getActiveUser().getEmail();
      if (myEmail) {
        MailApp.sendEmail(myEmail, '[Asistente] Aviso no entregado en Telegram', String(text));
      }
    } catch (e) {
      registrarLog_('ERROR', 'MailFallback', e.message || String(e));
    }
  }

  return allOk;
}

function answerCallbackQuery_(callbackQueryId, text) {
  try {
    registrarUsoUrlFetch_(1);
    UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/answerCallbackQuery`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        callback_query_id: String(callbackQueryId),
        text: String(text || '').slice(0, 180)
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('Error answerCallbackQuery:', err);
  }
}

function editMessageText_(chatId, messageId, text, replyMarkup) {
  try {
    const payload = {
      chat_id: String(chatId),
      message_id: Number(messageId),
      text: String(text).slice(0, 4000)
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    registrarUsoUrlFetch_(1);
    UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/editMessageText`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('Error editMessageText:', err);
  }
}

function editMessageReplyMarkup_(chatId, messageId, replyMarkup) {
  try {
    registrarUsoUrlFetch_(1);
    UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/editMessageReplyMarkup`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        chat_id: String(chatId),
        message_id: Number(messageId),
        reply_markup: replyMarkup || { inline_keyboard: [] }
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('Error editMessageReplyMarkup:', err);
  }
}

function sendTyping_(targetChatId) {
  try {
    registrarUsoUrlFetch_(1);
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
    console.error('Error sendTyping:', err);
  }
}

// =========================================================================
// INICIALIZACIÓN, WEBHOOK Y MENÚ DE COMANDOS
// =========================================================================

function inicializarTodo() {
  CalendarApp.getAllCalendars();
  GmailApp.search('in:inbox', 0, 1);
  const folder = obtenerOCrearCarpeta_();
  const ss = obtenerOCrearHoja_();

  if (!folder.getFilesByName('Notas rápidas').hasNext()) {
    guardarNotaEnDrive_('Notas rápidas', 'Carpeta del asistente inicializada.');
  }

  if (tasksDisponible_()) {
    Tasks.Tasklists.list();
  } else {
    Logger.log('AVISO: Activa Servicios (+) → Tasks API en el editor de Apps Script.');
  }

  conectarWebhook();
  configurarMenuComandosTelegram_();
  Logger.log('Carpeta en Drive: ' + folder.getUrl());
  Logger.log('Hoja de datos: ' + ss.getUrl());
}

function conectarWebhook() {
  let url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook` +
    `?url=${encodeURIComponent(WEBAPP_URL)}` +
    `&drop_pending_updates=true` +
    `&allowed_updates=${encodeURIComponent(JSON.stringify(['message', 'callback_query']))}`;

  if (TELEGRAM_SECRET) {
    url += `&secret_token=${encodeURIComponent(TELEGRAM_SECRET)}`;
  }

  const res = UrlFetchApp.fetch(url);
  Logger.log(res.getContentText());
}

function configurarMenuComandosTelegram_() {
  const commands = [
    { command: 'hoy', description: 'Agenda de hoy, Tasks, plazos y uni' },
    { command: 'tareas', description: 'Google Tasks con botones para completar' },
    { command: 'uni', description: 'Correos de la Universidad' },
    { command: 'entregas', description: 'Cuenta atrás de entregas y plazos' },
    { command: 'examenes', description: 'Cuenta atrás de exámenes' },
    { command: 'gastos', description: 'Gastos personales, compartidos y suscripciones' },
    { command: 'memoria', description: 'Ver memoria persistente' },
    { command: 'cuota', description: 'Consumo diario de Gemini y Apps Script' },
    { command: 'roles', description: 'Gestionar usuarios y permisos' },
    { command: 'estado', description: 'Diagnóstico del bot y logs' },
    { command: 'reset', description: 'Reiniciar conversación temporal' }
  ];

  const res = UrlFetchApp.fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/setMyCommands`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ commands: commands }),
    muteHttpExceptions: true
  });
  Logger.log('setMyCommands: ' + res.getContentText());
}

function detenerBot() {
  const res = UrlFetchApp.fetch(
    `https://api.telegram.org/bot${TELEGRAM_TOKEN}/deleteWebhook?drop_pending_updates=true`
  );
  Logger.log(res.getContentText());
}
