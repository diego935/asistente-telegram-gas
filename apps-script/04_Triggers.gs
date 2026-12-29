// =========================================================================
// 04_Triggers.gs — RESÚMENES, CIERRE NOCTURNO + ALARMA MACRODROID,
//                  SUSCRIPCIONES, PLAZOS, ALERTAS DE EVENTOS Y CORREOS
// =========================================================================

function construirResumenHoy_() {
  const now = new Date();
  const defId = CalendarApp.getDefaultCalendar().getId();
  const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());

  const todayEvents = [];
  cals.forEach(cal => {
    const isDef = cal.getId() === defId;
    const calTag = isDef ? '' : ` [${cal.getName()}]`;
    cal.getEventsForDay(now).forEach(ev => {
      const startMs = ev.isAllDayEvent() ? 0 : ev.getStartTime().getTime();
      const hora = ev.isAllDayEvent() ? 'Todo el día' : Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm');
      const lugar = ev.getLocation() ? ` (${ev.getLocation()})` : '';
      todayEvents.push({ startMs: startMs, line: `• ${hora} — ${ev.getTitle()}${lugar}${calTag}` });
    });
  });
  todayEvents.sort((a, b) => a.startMs - b.startMs);

  const bloques = [];
  bloques.push(todayEvents.length === 0
    ? '📅 Hoy tienes el calendario despejado.'
    : `📅 Agenda de hoy:\n${todayEvents.map(e => e.line).join('\n')}`);

  if (tasksDisponible_()) {
    const tRes = obtenerTareasGoogle_('', false);
    const tasks = tRes.tasks || [];
    if (tasks.length > 0) {
      const tLines = tasks.slice(0, 8).map(t => `• ${t.title}${t.due ? ` (${t.due})` : ''}`);
      bloques.push(`✅ Google Tasks (${tasks.length}):\n${tLines.join('\n')}`);
    }
  }

  // Plazos próximos (abren hoy/mañana o cierran en los próximos 3 días)
  const plazosUrgentes = obtenerPlazosPendientes_()
    .map(p => ({ ...p, status: formatearEstadoPlazo_(p.startDate, p.date) }))
    .filter(p => {
      const opensSoon = p.status.startDays !== null && p.status.startDays >= 0 && p.status.startDays <= 1;
      const closesSoon = p.status.endDays <= 3 && p.status.endDays >= -1;
      return opensSoon || closesSoon;
    })
    .sort((a, b) => a.status.sortDays - b.status.sortDays);
  if (plazosUrgentes.length > 0) {
    const pLines = plazosUrgentes.map(p => `• ${p.status.badge} — ${p.title} [${p.type}]`);
    bloques.push(`📌 Plazos próximos:\n${pLines.join('\n')}`);
  }

  // Universidad sin leer
  const uniUnread = obtenerCorreosRecientes_(5, true, '', true);
  if (uniUnread.length > 0) {
    bloques.push(`🎓 Universidad sin leer:\n${uniUnread.map(m => `• ${m.from}: ${m.subject}`).join('\n')}`);
  }

  // Otros correos sin leer
  const inboxUnread = obtenerCorreosRecientes_(5, true, `-label:"${UNI_GMAIL_LABEL}"`, false);
  if (inboxUnread.length > 0) {
    bloques.push(`📧 Otros correos sin leer:\n${inboxUnread.map(m => `• ${m.from}: ${m.subject}`).join('\n')}`);
  }

  return bloques.join('\n\n');
}

function enviarResumenDiario() {
  const t0 = Date.now();
  try {
    const subsAvisos = procesarSuscripcionesDelDia_();
    let texto = `Buenos días.\n\n${construirResumenHoy_()}`;
    if (subsAvisos.length > 0) {
      texto += `\n\n🔁 Suscripciones:\n${subsAvisos.map(a => `• ${a}`).join('\n')}`;
    }
    sendTelegram(texto, ALLOWED_CHAT_ID, null, true);
  } finally {
    registrarTiempoTrigger_(Date.now() - t0);
  }
}

function enviarResumenSemanal() {
  const t0 = Date.now();
  try {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
    const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
    const defId = CalendarApp.getDefaultCalendar().getId();
    const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());

    const weekEvents = [];
    cals.forEach(cal => {
      const isDef = cal.getId() === defId;
      const calTag = isDef ? '' : ` [${cal.getName()}]`;
      cal.getEvents(start, end).forEach(ev => {
        const startDate = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
        const dia = Utilities.formatDate(startDate, TIMEZONE, 'EEE dd/MM');
        const hora = ev.isAllDayEvent() ? 'Todo el día' : Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm');
        weekEvents.push({ startMs: startDate.getTime(), line: `• ${dia} (${hora}) — ${ev.getTitle()}${calTag}` });
      });
    });
    weekEvents.sort((a, b) => a.startMs - b.startMs);

    const bloques = [];
    bloques.push(weekEvents.length === 0
      ? '📅 No tienes nada apuntado para los próximos 7 días.'
      : `📅 Próximos 7 días:\n${weekEvents.map(e => e.line).join('\n')}`);

    if (tasksDisponible_()) {
      const tRes = obtenerTareasGoogle_('', false);
      const tasks = tRes.tasks || [];
      if (tasks.length > 0) {
        bloques.push(`✅ Tareas pendientes (${tasks.length}):\n${tasks.slice(0, 10).map(t => `• ${t.title}`).join('\n')}`);
      }
    }

    sendTelegram(`Resumen de la semana que viene:\n\n${bloques.join('\n\n')}`, ALLOWED_CHAT_ID, null, true);
  } finally {
    registrarTiempoTrigger_(Date.now() - t0);
  }
}

// =========================================================================
// CIERRE NOCTURNO (21:30 - 22:00) + CÁLCULO DE ALARMA PARA MACRODROID
// =========================================================================

function fechaMananaStr_() {
  return Utilities.formatDate(new Date(Date.now() + 24 * 60 * 60 * 1000), TIMEZONE, 'yyyy-MM-dd');
}

function calcularAlarmaDesdeCalendario_() {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const tomorrowStr = fechaMananaStr_();
  const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());

  let earliest = null;
  cals.forEach(cal => {
    cal.getEventsForDay(tomorrow).forEach(ev => {
      if (ev.isAllDayEvent()) return;
      if (!earliest || ev.getStartTime().getTime() < earliest.getStartTime().getTime()) {
        earliest = ev;
      }
    });
  });

  if (!earliest) {
    return { date: tomorrowStr, enabled: false, hour: 0, minute: 0, label: 'Sin eventos con hora mañana', eventTime: '' };
  }

  const eventStart = earliest.getStartTime();
  const alarmDate = new Date(eventStart.getTime() - ALARM_LEAD_MIN * 60 * 1000);
  const eventHora = Utilities.formatDate(eventStart, TIMEZONE, 'HH:mm');
  const hour = Number(Utilities.formatDate(alarmDate, TIMEZONE, 'H'));
  const minute = Number(Utilities.formatDate(alarmDate, TIMEZONE, 'm'));

  return {
    date: tomorrowStr,
    enabled: true,
    hour: hour,
    minute: minute,
    label: `${earliest.getTitle()} (${eventHora})`,
    eventTime: eventHora
  };
}

function obtenerAlarmaManana_() {
  const tomorrowStr = fechaMananaStr_();
  try {
    const saved = JSON.parse(PROPS.getProperty('NEXT_ALARM_OVERRIDE') || 'null');
    if (saved && saved.date === tomorrowStr) return saved;
  } catch (_) {}
  return calcularAlarmaDesdeCalendario_();
}

function guardarOverrideAlarma_(patch) {
  const current = obtenerAlarmaManana_();
  const updated = Object.assign({}, current, patch, { date: fechaMananaStr_() });
  PROPS.setProperty('NEXT_ALARM_OVERRIDE', JSON.stringify(updated));
  return updated;
}

function ajustarAlarmaManana_(deltaMin) {
  const current = obtenerAlarmaManana_();
  let totalMin = (current.hour * 60 + current.minute) + deltaMin;
  if (totalMin < 0) totalMin = 0;
  if (totalMin > 23 * 60 + 59) totalMin = 23 * 60 + 59;
  return guardarOverrideAlarma_({
    enabled: true,
    hour: Math.floor(totalMin / 60),
    minute: totalMin % 60
  });
}

function construirTecladoAlarma_(incluirBotonTareas) {
  const rows = [[
    { text: '⏰ -15 min', callback_data: 'alm_adj:-15' },
    { text: '⏰ +15 min', callback_data: 'alm_adj:15' },
    { text: '🚫 Sin alarma', callback_data: 'alm_off:0' }
  ]];
  if (incluirBotonTareas) {
    rows.unshift([{ text: '➡️ Pasar tareas de hoy a mañana', callback_data: 'tk_tomorrow:0' }]);
  }
  return { inline_keyboard: rows };
}

function enviarCierreNocturno() {
  const t0 = Date.now();
  try {
    const todayStr = hoyClaveFecha_();
    let pendingToday = [];

    if (tasksDisponible_()) {
      const tRes = obtenerTareasGoogle_('', false);
      pendingToday = (tRes.tasks || []).filter(t => t.due && t.due <= todayStr);
    }

    const alarm = calcularAlarmaDesdeCalendario_();
    PROPS.setProperty('NEXT_ALARM_OVERRIDE', JSON.stringify(alarm));

    const bloques = ['🌙 Cierre del día'];

    if (pendingToday.length > 0) {
      bloques.push(`⏳ Tareas de hoy sin tachar (${pendingToday.length}):\n${pendingToday.slice(0, 6).map(t => `• ${t.title}`).join('\n')}`);
    } else {
      bloques.push('✅ No te quedan tareas vencidas de hoy.');
    }

    if (alarm.enabled) {
      const hh = String(alarm.hour).padStart(2, '0');
      const mm = String(alarm.minute).padStart(2, '0');
      bloques.push(`⏰ Primer evento mañana: ${alarm.label}\nAlarma propuesta para MacroDroid: ${hh}:${mm}`);
    } else {
      bloques.push('📅 Mañana no tienes eventos con hora fija (sin alarma automática).');
    }

    const kb = alarm.enabled
      ? construirTecladoAlarma_(pendingToday.length > 0)
      : (pendingToday.length > 0 ? { inline_keyboard: [[{ text: '➡️ Pasar tareas de hoy a mañana', callback_data: 'tk_tomorrow:0' }]] } : null);

    sendTelegram(bloques.join('\n\n'), ALLOWED_CHAT_ID, kb, false);
  } finally {
    registrarTiempoTrigger_(Date.now() - t0);
  }
}

// =========================================================================
// REVISIÓN PERIÓDICA (CADA 15 MIN): SNOOZES + EVENTOS + CORREOS URGENTES
// =========================================================================

function revisarAlertasProximas() {
  const t0 = Date.now();
  try {
    revisarSnoozesPendientes_();
    revisarEventosProximos_();
    if (ALERTAR_CORREOS_URGENTES) {
      revisarCorreosUrgentes_();
    }
  } finally {
    registrarTiempoTrigger_(Date.now() - t0);
  }
}

function programarSnoozeAlerta_(info, minutes) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    let snoozes = [];
    try {
      snoozes = JSON.parse(PROPS.getProperty('SNOOZED_ALERTS') || '[]');
    } catch (_) {
      snoozes = [];
    }
    snoozes.push({
      title: info.title,
      hora: info.hora,
      location: info.location || '',
      calendarName: info.calendarName || '',
      fireAt: Date.now() + (minutes || 15) * 60 * 1000
    });
    if (snoozes.length > 20) snoozes = snoozes.slice(-20);
    PROPS.setProperty('SNOOZED_ALERTS', JSON.stringify(snoozes));
  } finally {
    lock.releaseLock();
  }
}

function revisarSnoozesPendientes_() {
  const raw = PROPS.getProperty('SNOOZED_ALERTS');
  if (!raw || raw === '[]') return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    let snoozes = [];
    try {
      snoozes = JSON.parse(PROPS.getProperty('SNOOZED_ALERTS') || '[]');
    } catch (_) {
      snoozes = [];
    }
    const nowMs = Date.now();
    const pending = [];

    snoozes.forEach(s => {
      if (s.fireAt <= nowMs + 60000) {
        const lugar = s.location ? `\nLugar: ${s.location}` : '';
        const calTag = s.calendarName ? ` [${s.calendarName}]` : '';
        sendTelegram(`⏰ Recordatorio pospuesto (a las ${s.hora}): ${s.title}${calTag}${lugar}`, ALLOWED_CHAT_ID, null, true);
      } else {
        pending.push(s);
      }
    });

    PROPS.setProperty('SNOOZED_ALERTS', JSON.stringify(pending));
  } finally {
    lock.releaseLock();
  }
}

function revisarEventosProximos_() {
  const now = new Date();
  const maxEnd = new Date(now.getTime() + MAX_LOOKAHEAD_MIN * 60 * 1000);
  const cache = CacheService.getScriptCache();
  const defId = CalendarApp.getDefaultCalendar().getId();
  const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());

  cals.forEach(cal => {
    const isDef = cal.getId() === defId;
    const calName = cal.getName();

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
      const calTag = isDef ? '' : ` [${calName}]`;

      const token = guardarTokenCallback_({
        title: ev.getTitle(),
        hora: hora,
        location: ev.getLocation() || '',
        calendarName: isDef ? '' : calName
      }, 21600);

      sendTelegram(
        `🔔 Recordatorio (en ~${restan} min, a las ${hora}): ${ev.getTitle()}${calTag}${lugar}`,
        ALLOWED_CHAT_ID,
        {
          inline_keyboard: [[
            { text: '⏰ +15 min', callback_data: `alert_snooze:${token}` },
            { text: '✅ Visto', callback_data: `alert_ok:${token}` }
          ]]
        },
        true
      );
      cache.put(key, '1', 21600);
    });
  });
}

function revisarCorreosUrgentes_() {
  try {
    const condiciones = ['is:important'];
    if (UNI_GMAIL_LABEL) condiciones.push(`label:"${UNI_GMAIL_LABEL}"`);
    VIP_EMAIL_SENDERS.forEach(s => condiciones.push(`from:${s}`));

    const query = `is:unread newer_than:2d (${condiciones.join(' OR ')}) -category:promotions -category:social`;
    const threads = GmailApp.search(query, 0, 8);
    if (!threads || threads.length === 0) return;

    let alertedIds = [];
    try {
      alertedIds = JSON.parse(PROPS.getProperty('ALERTED_MAIL_IDS') || '[]');
    } catch (_) {
      alertedIds = [];
    }

    let changed = false;
    const allMsgs = GmailApp.getMessagesForThreads(threads);

    threads.forEach((th, idx) => {
      const msgs = allMsgs[idx];
      const m = msgs[msgs.length - 1];
      const msgId = m.getId();
      if (alertedIds.indexOf(msgId) !== -1) return;

      const labels = th.getLabels().map(l => l.getName());
      const isUni = labels.some(l => l.toLowerCase() === UNI_GMAIL_LABEL.toLowerCase());
      const header = isUni ? '🎓 Nuevo correo de Universidad' : '🚨 Correo importante sin leer';
      const fromClean = String(m.getFrom()).replace(/<.*?>/g, '').replace(/"/g, '').trim();
      const subject = m.getSubject() || '(Sin asunto)';

      const row = [
        { text: '📖 Leer', callback_data: `mail_open:${th.getId()}` },
        isUni
          ? { text: '📅 Extraer fechas', callback_data: `mail_ext:${th.getId()}` }
          : { text: '📌 Seguir plazo', callback_data: `mail_plz:${th.getId()}` },
        { text: '✅ Leído', callback_data: `mail_read:${th.getId()}` }
      ];

      sendTelegram(
        `${header}\nDe: ${fromClean}\nAsunto: ${subject}`,
        ALLOWED_CHAT_ID,
        { inline_keyboard: [row] },
        true
      );

      alertedIds.push(msgId);
      changed = true;
    });

    if (changed) {
      if (alertedIds.length > 80) alertedIds = alertedIds.slice(-80);
      PROPS.setProperty('ALERTED_MAIL_IDS', JSON.stringify(alertedIds));
    }
  } catch (err) {
    registrarLog_('ERROR', 'revisarCorreosUrgentes', err.message || String(err));
  }
}
