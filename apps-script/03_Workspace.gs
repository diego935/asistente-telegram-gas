// =========================================================================
// 03_Workspace.gs — MULTI-CALENDAR, DISPONIBILIDAD CIEGA, GOOGLE TASKS,
//                   GMAIL (UNI + BORRADORES), PLAZOS/ENTREGAS, GASTOS
//                   PERSONALES/COMPARTIDOS, TICKETS, SUSCRIPCIONES Y MEMORIA
// =========================================================================

// -------------------------------------------------------------------------
// 1. GOOGLE CALENDAR (MULTI-CALENDARIO + HUECOS CIEGOS + APROBACIÓN)
// -------------------------------------------------------------------------

function listarCalendarios_() {
  const defId = CalendarApp.getDefaultCalendar().getId();
  return CalendarApp.getAllCalendars()
    .filter(c => !c.isHidden())
    .map(c => ({
      id: c.getId(),
      name: c.getName(),
      isDefault: c.getId() === defId,
      isOwned: c.isOwnedByMe()
    }));
}

function buscarCalendario_(nameOrId) {
  const query = String(nameOrId || '').trim();
  if (!query) return CalendarApp.getDefaultCalendar();

  const byId = CalendarApp.getCalendarById(query);
  if (byId) return byId;

  const qLower = query.toLowerCase();
  const all = CalendarApp.getAllCalendars();
  const exact = all.find(c => c.getName().toLowerCase() === qLower);
  if (exact) return exact;

  const partial = all.find(c => c.getName().toLowerCase().includes(qLower));
  return partial || CalendarApp.getDefaultCalendar();
}

function obtenerEventosCalendario_(daysAhead, calendarName) {
  const now = new Date();
  const futureLimit = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const cals = calendarName
    ? [buscarCalendario_(calendarName)]
    : CalendarApp.getAllCalendars().filter(c => !c.isHidden());

  const allEvents = [];
  cals.forEach(cal => {
    const calName = cal.getName();
    const calId = cal.getId();
    cal.getEvents(now, futureLimit).forEach(ev => {
      const allDay = ev.isAllDayEvent();
      const startMs = allDay ? ev.getAllDayStartDate().getTime() : ev.getStartTime().getTime();
      allEvents.push({
        id: ev.getId(),
        calendarId: calId,
        calendarName: calName,
        title: ev.getTitle(),
        allDay: allDay,
        location: ev.getLocation() || '',
        startMs: startMs,
        start: allDay
          ? Utilities.formatDate(ev.getAllDayStartDate(), TIMEZONE, 'yyyy-MM-dd')
          : Utilities.formatDate(ev.getStartTime(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"),
        end: allDay
          ? Utilities.formatDate(ev.getAllDayEndDate(), TIMEZONE, 'yyyy-MM-dd')
          : Utilities.formatDate(ev.getEndTime(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX")
      });
    });
  });

  allEvents.sort((a, b) => a.startMs - b.startMs);
  return allEvents.map(({ startMs, ...rest }) => rest);
}

// Solo franjas horarias ocupadas, SIN títulos ni lugares (para invitados)
function obtenerHuecosOcupados_(daysAhead) {
  const now = new Date();
  const futureLimit = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());
  const slots = [];

  cals.forEach(cal => {
    cal.getEvents(now, futureLimit).forEach(ev => {
      if (ev.isAllDayEvent()) {
        slots.push({
          date: Utilities.formatDate(ev.getAllDayStartDate(), TIMEZONE, 'yyyy-MM-dd'),
          allDay: true,
          status: 'Ocupado'
        });
      } else {
        slots.push({
          startMs: ev.getStartTime().getTime(),
          date: Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'yyyy-MM-dd'),
          from: Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'HH:mm'),
          to: Utilities.formatDate(ev.getEndTime(), TIMEZONE, 'HH:mm'),
          status: 'Ocupado'
        });
      }
    });
  });

  slots.sort((a, b) => (a.startMs || 0) - (b.startMs || 0));
  return slots.map(({ startMs, ...rest }) => rest);
}

function hayConflictoEnCalendarios_(startDate, endDate) {
  const cals = CalendarApp.getAllCalendars().filter(c => !c.isHidden());
  for (let i = 0; i < cals.length; i++) {
    const evs = cals[i].getEvents(startDate, endDate).filter(ev => !ev.isAllDayEvent());
    if (evs.length > 0) return true;
  }
  return false;
}

function crearEventoDesdeInvitado_(a, user, requireApprovalAlways) {
  const eventArgs = {
    title: String(a.title || 'Evento'),
    start: String(a.start || ''),
    end: a.end ? String(a.end) : '',
    allDay: Boolean(a.allDay),
    location: a.location ? String(a.location) : '',
    calendarName: requireApprovalAlways ? '' : SHARED_CALENDAR_NAME
  };

  let hasConflict = false;
  if (!eventArgs.allDay) {
    const s = new Date(eventArgs.start);
    const e = eventArgs.end ? new Date(eventArgs.end) : new Date(s.getTime() + 60 * 60 * 1000);
    if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
      hasConflict = hayConflictoEnCalendarios_(s, e);
    }
  }

  // Si es personal o choca con un hueco ocupado, pide aprobación al owner
  if (requireApprovalAlways || hasConflict) {
    const token = guardarTokenCallback_({
      requesterChatId: user.chatId,
      requesterName: user.name,
      title: eventArgs.title,
      eventArgs: eventArgs
    }, 21600);

    const motivo = hasConflict ? '⚠️ Choca con un hueco ocupado en tu agenda' : '📌 Propuesta para tu calendario';
    sendTelegram(
      `${motivo}\n\n` +
      `• Solicitado por: ${user.name}\n` +
      `• Evento: ${eventArgs.title}\n` +
      `• Cuándo: ${eventArgs.start}${eventArgs.location ? '\n• Lugar: ' + eventArgs.location : ''}`,
      ALLOWED_CHAT_ID,
      {
        inline_keyboard: [[
          { text: '✅ Aceptar', callback_data: `cal_app_ok:${token}` },
          { text: '❌ Rechazar', callback_data: `cal_app_no:${token}` }
        ]]
      }
    );

    return {
      ok: true,
      pendingApproval: true,
      reason: hasConflict ? 'Coincide con un hueco ocupado; se ha enviado solicitud de confirmación.' : 'Enviada propuesta de confirmación.'
    };
  }

  const created = crearEventoCalendario_(eventArgs);
  if (created.ok) {
    sendTelegram(`📅 ${user.name} añadió a [${created.calendarName}]: ${eventArgs.title} (${eventArgs.start})`, ALLOWED_CHAT_ID);
  }
  return created;
}

function crearEventoCalendario_(a) {
  const cal = buscarCalendario_(a.calendarName);
  const opts = a.location ? { location: String(a.location) } : {};

  if (a.allDay) {
    const dateStr = String(a.start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'Fecha inválida.' };
    const dayDate = Utilities.parseDate(dateStr + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
    const ev = cal.createAllDayEvent(String(a.title || 'Evento'), dayDate, opts);
    return { ok: true, id: ev.getId(), calendarName: cal.getName() };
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
  return { ok: true, id: ev.getId(), calendarName: cal.getName(), remindBeforeMin: safeMins };
}

function buscarEventoEnCalendarios_(eventId, calendarId) {
  if (calendarId) {
    const cal = CalendarApp.getCalendarById(String(calendarId));
    if (cal) {
      const ev = cal.getEventById(String(eventId));
      if (ev) return { cal: cal, ev: ev };
    }
  }
  const cals = CalendarApp.getAllCalendars();
  for (let i = 0; i < cals.length; i++) {
    const ev = cals[i].getEventById(String(eventId));
    if (ev) return { cal: cals[i], ev: ev };
  }
  return null;
}

function moverEventoCalendario_(a) {
  const found = buscarEventoEnCalendarios_(a.id, a.calendarId);
  if (!found) return { ok: false, error: 'Evento no encontrado.' };
  const ev = found.ev;

  if (a.allDay) {
    const dateStr = String(a.start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { ok: false, error: 'Fecha inválida.' };
    const dayDate = Utilities.parseDate(dateStr + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
    ev.setAllDayDate(dayDate);
    if (a.location) ev.setLocation(String(a.location));
    return { ok: true, calendarName: found.cal.getName() };
  }

  const start = new Date(a.start);
  if (isNaN(start.getTime())) return { ok: false, error: 'Fecha inválida.' };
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
  return { ok: true, calendarName: found.cal.getName() };
}

function solicitarBorradoEvento_(a, replyChatId) {
  const found = buscarEventoEnCalendarios_(a.id, a.calendarId);
  if (!found) return { ok: false, error: 'Evento no encontrado.' };

  const ev = found.ev;
  const when = ev.isAllDayEvent()
    ? Utilities.formatDate(ev.getAllDayStartDate(), TIMEZONE, 'dd/MM/yyyy') + ' (Todo el día)'
    : Utilities.formatDate(ev.getStartTime(), TIMEZONE, 'dd/MM/yyyy HH:mm');

  const token = guardarTokenCallback_({
    calendarId: found.cal.getId(),
    calendarName: found.cal.getName(),
    eventId: ev.getId(),
    title: ev.getTitle(),
    when: when
  }, 1800);

  sendTelegram(
    `⚠️ ¿Confirmas que quieres borrar este evento?\n\n• Evento: ${ev.getTitle()}\n• Fecha: ${when}\n• Calendario: ${found.cal.getName()}`,
    replyChatId,
    {
      inline_keyboard: [[
        { text: '✅ Sí, borrar', callback_data: `cal_del_ok:${token}` },
        { text: '❌ Cancelar', callback_data: `cal_del_no:${token}` }
      ]]
    }
  );
  return { pendingConfirmation: true, title: ev.getTitle(), when: when };
}

function ejecutarBorradoEventoConfirmado_(info) {
  const found = buscarEventoEnCalendarios_(info.eventId, info.calendarId);
  if (!found) return { ok: false, error: 'El evento ya no existe.' };
  found.ev.deleteEvent();
  return { ok: true };
}

// -------------------------------------------------------------------------
// 2. GOOGLE TASKS (CONECTIVIDAD TOTAL)
// -------------------------------------------------------------------------

function tasksDisponible_() {
  return typeof Tasks !== 'undefined' && Boolean(Tasks && Tasks.Tasklists && Tasks.Tasks);
}

function listarListasTareas_() {
  const res = Tasks.Tasklists.list({ maxResults: 50 });
  return (res.items || []).map(l => ({ id: l.id, title: l.title }));
}

function resolverListaTareas_(listName) {
  const lists = listarListasTareas_();
  if (lists.length === 0) return { id: '@default', title: 'Mis tareas' };
  const q = String(listName || '').toLowerCase().trim();
  if (!q) return lists[0];

  const exact = lists.find(l => l.title.toLowerCase() === q);
  if (exact) return exact;
  const partial = lists.find(l => l.title.toLowerCase().includes(q));
  if (partial) return partial;

  // Si piden una lista compartida y aún no existe, crearla automáticamente
  if (q === SHARED_TASKS_LIST_NAME.toLowerCase()) {
    const created = Tasks.Tasklists.insert({ title: SHARED_TASKS_LIST_NAME });
    return { id: created.id, title: created.title };
  }
  return lists[0];
}

function obtenerTareasGoogle_(listName, includeCompleted) {
  if (!tasksDisponible_()) {
    return { error: 'Google Tasks API no está activada (Servicios + → Tasks API).' };
  }
  const list = resolverListaTareas_(listName);
  const res = Tasks.Tasks.list(list.id, {
    showCompleted: Boolean(includeCompleted),
    showHidden: Boolean(includeCompleted),
    maxResults: 50
  });

  const tasks = (res.items || [])
    .filter(t => t.title && (includeCompleted || t.status !== 'completed'))
    .map(t => ({
      id: t.id,
      title: t.title,
      notes: t.notes || '',
      due: t.due ? String(t.due).slice(0, 10) : '',
      status: t.status || 'needsAction'
    }));

  return { listId: list.id, listName: list.title, tasks: tasks };
}

function crearTareaGoogle_(title, notes, dueDate, listName) {
  if (!tasksDisponible_()) return { error: 'Google Tasks API no activada.' };
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return { ok: false, error: 'Falta el título de la tarea.' };

  const list = resolverListaTareas_(listName);
  const resource = { title: cleanTitle };
  if (notes) resource.notes = String(notes);
  if (dueDate && /^\d{4}-\d{2}-\d{2}/.test(String(dueDate))) {
    resource.due = String(dueDate).slice(0, 10) + 'T00:00:00.000Z';
  }

  const created = Tasks.Tasks.insert(resource, list.id);
  return { ok: true, id: created.id, title: created.title, listName: list.title };
}

function buscarTareaGoogle_(listId, taskId, title) {
  const res = Tasks.Tasks.list(listId, { showCompleted: false, maxResults: 100 });
  const items = res.items || [];
  if (taskId) {
    const byId = items.find(t => t.id === taskId);
    if (byId) return byId;
  }
  const q = String(title || '').toLowerCase().trim();
  if (!q) return null;
  return items.find(t => {
    const tLower = String(t.title || '').toLowerCase();
    return tLower.includes(q) || q.includes(tLower);
  }) || null;
}

function actualizarTareaGoogle_(a) {
  if (!tasksDisponible_()) return { error: 'Google Tasks API no activada.' };
  const list = resolverListaTareas_(a.listName);
  const task = buscarTareaGoogle_(list.id, a.taskId, a.title);
  if (!task) return { ok: false, error: 'Tarea no encontrada.' };

  const patch = {};
  if (a.newTitle) patch.title = String(a.newTitle);
  if (a.notes !== undefined) patch.notes = String(a.notes);
  if (a.dueDate && /^\d{4}-\d{2}-\d{2}/.test(String(a.dueDate))) {
    patch.due = String(a.dueDate).slice(0, 10) + 'T00:00:00.000Z';
  }

  Tasks.Tasks.patch(patch, list.id, task.id);
  return { ok: true, id: task.id, title: patch.title || task.title, listName: list.title };
}

function completarTareaGoogle_(taskId, title, listName) {
  if (!tasksDisponible_()) return { error: 'Google Tasks API no activada.' };
  const list = resolverListaTareas_(listName);
  const task = buscarTareaGoogle_(list.id, taskId, title);
  if (!task) return { ok: false, error: 'Tarea no encontrada.' };

  Tasks.Tasks.patch({ status: 'completed' }, list.id, task.id);
  return { ok: true, title: task.title, listName: list.title };
}

function completarTareaGooglePorId_(listId, taskId) {
  if (!tasksDisponible_()) return { ok: false, error: 'Tasks API no activada.' };
  Tasks.Tasks.patch({ status: 'completed' }, listId, taskId);
  return { ok: true };
}

function borrarTareaGoogle_(taskId, title, listName) {
  if (!tasksDisponible_()) return { error: 'Google Tasks API no activada.' };
  const list = resolverListaTareas_(listName);
  const task = buscarTareaGoogle_(list.id, taskId, title);
  if (!task) return { ok: false, error: 'Tarea no encontrada.' };

  Tasks.Tasks.remove(list.id, task.id);
  return { ok: true, title: task.title, listName: list.title };
}

function pasarTareasHoyAManana_() {
  if (!tasksDisponible_()) return 0;
  const list = resolverListaTareas_('');
  const res = Tasks.Tasks.list(list.id, { showCompleted: false, maxResults: 50 });
  const todayStr = hoyClaveFecha_();
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const tomorrowDue = Utilities.formatDate(tomorrow, TIMEZONE, 'yyyy-MM-dd') + 'T00:00:00.000Z';
  let moved = 0;

  (res.items || []).forEach(t => {
    if (t.due && String(t.due).slice(0, 10) <= todayStr) {
      Tasks.Tasks.patch({ due: tomorrowDue }, list.id, t.id);
      moved++;
    }
  });
  return moved;
}

// -------------------------------------------------------------------------
// 3. ENTREGAS, EXÁMENES Y PLAZOS (/entregas, /examenes y seguimiento)
// -------------------------------------------------------------------------

function formatearFechaCorta_(yyyyMmDd) {
  const d = String(yyyyMmDd || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

function formatearRangoPlazo_(startDate, dueDate) {
  const s = String(startDate || '').slice(0, 10);
  const d = String(dueDate || '').slice(0, 10);
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && s !== d) {
    return `del ${formatearFechaCorta_(s)} al ${formatearFechaCorta_(d)}`;
  }
  return formatearFechaCorta_(d);
}

function obtenerPlazosPendientes_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Plazos');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const colsToRead = Math.min(6, sheet.getMaxColumns());
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, colsToRead).getValues();
  return rows
    .filter(r => r[0] && r[1] && String(r[4] || '').toLowerCase() !== 'resuelto')
    .map(r => {
      const dueDate = r[1] instanceof Date
        ? Utilities.formatDate(r[1], TIMEZONE, 'yyyy-MM-dd')
        : String(r[1]).trim().slice(0, 10);
      const rawStart = colsToRead >= 6 ? r[5] : '';
      const startStr = rawStart instanceof Date
        ? Utilities.formatDate(rawStart, TIMEZONE, 'yyyy-MM-dd')
        : String(rawStart || '').trim().slice(0, 10);
      const validStart = (/^\d{4}-\d{2}-\d{2}$/.test(startStr) && startStr !== dueDate) ? startStr : '';
      return {
        title: String(r[0]),
        startDate: validStart,
        date: dueDate,
        type: String(r[2] || 'Plazo'),
        source: String(r[3] || '')
      };
    });
}

function agregarPlazo_(title, dueDate, type, source, startDate) {
  const t = String(title || '').trim();
  let d = String(dueDate || '').trim().slice(0, 10);
  let s = String(startDate || '').trim().slice(0, 10);
  if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return { ok: false, error: 'Se necesita título y fecha límite en formato YYYY-MM-DD.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    s = '';
  } else if (s === d) {
    s = '';
  } else if (s > d) {
    const tmp = s;
    s = d;
    d = tmp;
  }
  const ss = obtenerOCrearHoja_();
  const sheet = asegurarHoja_(ss, 'Plazos', ['Titulo', 'FechaLimite', 'Tipo', 'Origen', 'Estado', 'FechaInicio']);
  sheet.appendRow([t, d, String(type || 'Plazo'), String(source || 'Manual'), 'Pendiente', s]);
  return { ok: true, title: t, startDate: s, dueDate: d };
}

function completarPlazo_(titleQuery) {
  const q = String(titleQuery || '').toLowerCase().trim();
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Plazos');
  if (!sheet || sheet.getLastRow() < 2) return { ok: false, error: 'No hay plazos activos.' };

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.min(5, sheet.getMaxColumns())).getValues();
  for (let i = 0; i < rows.length; i++) {
    const title = String(rows[i][0] || '').toLowerCase();
    const status = String(rows[i][4] || '').toLowerCase();
    if (status !== 'resuelto' && (title.includes(q) || q.includes(title))) {
      sheet.getRange(i + 2, 5).setValue('Resuelto');
      return { ok: true, title: String(rows[i][0]) };
    }
  }
  return { ok: false, error: 'No encontré ese plazo activo.' };
}

function diasHastaFecha_(yyyyMmDd) {
  const today = Utilities.parseDate(hoyClaveFecha_() + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
  const target = Utilities.parseDate(String(yyyyMmDd).slice(0, 10) + 'T12:00:00', TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss");
  return Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
}

function formatearEstadoPlazo_(startDate, dueDate) {
  const endDays = diasHastaFecha_(dueDate);
  const hasRange = Boolean(startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate !== dueDate);

  if (hasRange) {
    const startDays = diasHastaFecha_(startDate);
    const rango = formatearRangoPlazo_(startDate, dueDate);

    // 1. Aún no abierto
    if (startDays > 0) {
      const txtAbre = startDays === 1 ? 'Abre mañana' : `Abre en ${startDays} días`;
      return { badge: `🗓️ ${txtAbre} (${rango})`, sortDays: startDays, startDays: startDays, endDays: endDays, state: 'upcoming' };
    }
    // 2. Abierto (o recién cerrado)
    if (endDays < 0) return { badge: `🚨 Cerrado hace ${Math.abs(endDays)}d (${rango})`, sortDays: endDays, startDays: startDays, endDays: endDays, state: 'closed' };
    if (endDays === 0) return { badge: `🔥 ${startDays === 0 ? 'Abre y cierra HOY' : 'Cierra HOY'} (${rango})`, sortDays: 0, startDays: startDays, endDays: endDays, state: 'open' };
    if (startDays === 0) return { badge: `🟢 Abre HOY · cierra en ${endDays}d (${rango})`, sortDays: 0, startDays: 0, endDays: endDays, state: 'open' };
    if (endDays === 1) return { badge: `⚠️ Cierra mañana (${rango})`, sortDays: 1, startDays: startDays, endDays: endDays, state: 'open' };
    if (endDays <= 3) return { badge: `🟠 Abierto · cierra en ${endDays} días (${rango})`, sortDays: endDays, startDays: startDays, endDays: endDays, state: 'open' };
    return { badge: `🟢 Abierto · cierra en ${endDays} días (${rango})`, sortDays: endDays, startDays: startDays, endDays: endDays, state: 'open' };
  }

  // 3. Fecha única (sin fecha de inicio)
  const corta = formatearFechaCorta_(dueDate);
  if (endDays < 0) return { badge: `🚨 Vencido (${Math.abs(endDays)}d) (${corta})`, sortDays: endDays, startDays: null, endDays: endDays, state: 'closed' };
  if (endDays === 0) return { badge: `🔥 HOY (${corta})`, sortDays: 0, startDays: null, endDays: 0, state: 'single' };
  if (endDays === 1) return { badge: `⚠️ Mañana (${corta})`, sortDays: 1, startDays: null, endDays: 1, state: 'single' };
  if (endDays <= 3) return { badge: `🟠 En ${endDays} días (${corta})`, sortDays: endDays, startDays: null, endDays: endDays, state: 'single' };
  return { badge: `⏳ En ${endDays} días (${corta})`, sortDays: endDays, startDays: null, endDays: endDays, state: 'single' };
}

function construirVistaEntregas_(soloExamenes) {
  const items = [];
  const examRegex = /ex[aá]men|parcial|final|test|control|defensa/i;
  const entregaRegex = /entrega|pr[aá]ctica|trabajo|proyecto|memoria|pec|plazo|beca|matr[ií]cula|devoluci[oó]n/i;

  // 1. Plazos guardados en Sheets (incluye rangos con startDate)
  obtenerPlazosPendientes_().forEach(p => {
    const isExam = /ex[aá]men/i.test(p.type) || examRegex.test(p.title);
    if (soloExamenes && !isExam) return;
    items.push({ title: p.title, startDate: p.startDate || '', date: p.date, tag: p.type });
  });

  // 2. Google Tasks con fecha límite
  if (tasksDisponible_()) {
    const tRes = obtenerTareasGoogle_('', false);
    (tRes.tasks || []).forEach(t => {
      if (!t.due) return;
      const isExam = examRegex.test(t.title);
      if (soloExamenes && !isExam) return;
      items.push({ title: t.title, startDate: '', date: t.due, tag: isExam ? 'Examen' : 'Task' });
    });
  }

  // 3. Eventos de Calendar en próximos 60 días (calendario Uni o palabras clave)
  obtenerEventosCalendario_(60, '').forEach(ev => {
    const inUniCal = UNI_CALENDAR_NAME && ev.calendarName.toLowerCase().includes(UNI_CALENDAR_NAME.toLowerCase());
    const isExam = examRegex.test(ev.title);
    const isEntrega = entregaRegex.test(ev.title);

    if (soloExamenes) {
      if (!isExam) return;
    } else if (!inUniCal && !isExam && !isEntrega) {
      return;
    }

    const d = String(ev.start).slice(0, 10);
    items.push({ title: ev.title, startDate: '', date: d, tag: isExam ? 'Examen' : ev.calendarName });
  });

  // Deduplicar por título+fecha límite y ordenar por próximo hito (apertura si aún no abre, cierre si ya está abierto)
  const seen = {};
  const unique = items.filter(it => {
    const k = it.title.toLowerCase() + '|' + it.date;
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  }).map(it => {
    const status = formatearEstadoPlazo_(it.startDate, it.date);
    return { ...it, status: status };
  }).filter(it => it.status.endDays >= -2)
    .sort((a, b) => a.status.sortDays - b.status.sortDays);

  const header = soloExamenes ? '📝 Cuenta atrás de exámenes' : '🎓 Entregas, exámenes y plazos';
  if (unique.length === 0) {
    return `${header}:\nNo hay ninguno próximo apuntado.`;
  }

  const lines = unique.slice(0, 15).map(it => `• ${it.status.badge} — ${it.title} [${it.tag}]`);
  return `${header}:\n\n${lines.join('\n')}`;
}

// -------------------------------------------------------------------------
// 4. GMAIL (GENERAL + UNIVERSIDAD + BORRADORES)
// -------------------------------------------------------------------------

function construirQueryUni_() {
  const parts = [];
  if (UNI_GMAIL_LABEL) parts.push(`label:"${UNI_GMAIL_LABEL}"`);
  if (Array.isArray(UNI_EMAIL_DOMAINS) && UNI_EMAIL_DOMAINS.length > 0) {
    UNI_EMAIL_DOMAINS.forEach(d => parts.push(`from:${d}`));
  }
  return parts.length > 1 ? `(${parts.join(' OR ')})` : (parts[0] || 'label:Universidad');
}

function obtenerCorreosRecientes_(maxCount, soloNoLeidos, searchQuery, soloUniversidad) {
  let baseQuery = '';
  if (soloUniversidad) {
    baseQuery = construirQueryUni_() + (soloNoLeidos ? ' is:unread' : '');
  } else {
    baseQuery = soloNoLeidos
      ? 'is:unread -category:promotions -category:social'
      : 'in:inbox -category:promotions -category:social';
  }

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
      messageId: m.getId(),
      from: fromClean || m.getFrom(),
      subject: m.getSubject() || '(Sin asunto)',
      date: Utilities.formatDate(m.getDate(), TIMEZONE, 'dd/MM HH:mm'),
      unread: th.isUnread(),
      important: th.isImportant(),
      labels: th.getLabels().map(l => l.getName())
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
    subject: m.getSubject() || '(Sin asunto)',
    date: Utilities.formatDate(m.getDate(), TIMEZONE, 'dd/MM/yyyy HH:mm'),
    body: String(m.getPlainBody() || '').replace(/\s+/g, ' ').trim().slice(0, 3500)
  };
}

function crearBorradorCorreo_(a) {
  const body = String(a.body || '').trim();
  if (!body) return { ok: false, error: 'El borrador necesita cuerpo de texto.' };

  if (a.replyToThreadId) {
    const th = GmailApp.getThreadById(String(a.replyToThreadId));
    if (!th) return { ok: false, error: 'Hilo no encontrado.' };
    const draft = th.createDraftReply(body);
    return { ok: true, mode: 'reply', draftId: draft.getId(), subject: th.getFirstMessageSubject() };
  }

  const to = String(a.to || '').trim();
  const subject = String(a.subject || '').trim();
  if (!to || !subject) return { ok: false, error: 'Falta destinatario (to) o asunto (subject).' };

  const draft = GmailApp.createDraft(to, subject, body);
  return { ok: true, mode: 'new', draftId: draft.getId(), to: to, subject: subject };
}

function marcarCorreoLeido_(threadId) {
  const th = GmailApp.getThreadById(String(threadId || ''));
  if (!th) return { ok: false, error: 'Correo no encontrado.' };
  th.markRead();
  return { ok: true };
}

// -------------------------------------------------------------------------
// 5. GASTOS PERSONALES, COMPARTIDOS, TICKETS Y SUSCRIPCIONES
// -------------------------------------------------------------------------

function obtenerResumenGastos_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Gastos');
  if (!sheet || sheet.getLastRow() < 2) return { totalMesActual: 0, porCategoria: {}, ultimos: [] };

  const mesActual = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
  let totalMes = 0;
  const porCategoria = {};

  rows.forEach(r => {
    const fechaStr = r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'yyyy-MM') : String(r[0] || '').slice(0, 7);
    if (fechaStr === mesActual) {
      const imp = Number(r[2]) || 0;
      const cat = String(r[3] || 'Otros');
      totalMes += imp;
      porCategoria[cat] = Number(((porCategoria[cat] || 0) + imp).toFixed(2));
    }
  });

  const ultimos = rows.slice(-6).map(r => ({
    fecha: r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'dd/MM') : String(r[0]).slice(0, 10),
    concepto: String(r[1]),
    importe: Number(r[2]) || 0,
    categoria: String(r[3] || 'Otros')
  }));

  return { totalMesActual: Number(totalMes.toFixed(2)), porCategoria: porCategoria, ultimos: ultimos };
}

function agregarGasto_(concepto, importe, categoria) {
  const ss = obtenerOCrearHoja_();
  const sheet = asegurarHoja_(ss, 'Gastos', ['Fecha', 'Concepto', 'Importe (€)', 'Categoría']);
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');
  sheet.appendRow([fecha, concepto, Number(importe) || 0, categoria || 'Otros']);
}

function agregarGastoCompartido_(concepto, importe, categoria, pagadoPor) {
  const ss = obtenerOCrearHoja_();
  const sheet = asegurarHoja_(ss, 'GastosCompartidos', ['Fecha', 'Concepto', 'Importe (€)', 'Categoría', 'PagadoPor']);
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');
  sheet.appendRow([fecha, concepto, Number(importe) || 0, categoria || 'Otros', pagadoPor || 'Tú']);
}

function obtenerResumenGastosCompartidos_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('GastosCompartidos');
  if (!sheet || sheet.getLastRow() < 2) return { totalMes: 0, porPersona: {}, balanceTexto: 'Sin gastos compartidos este mes.', ultimos: [] };

  const mesActual = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues();
  let totalMes = 0;
  const porPersona = {};

  rows.forEach(r => {
    const fechaStr = r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'yyyy-MM') : String(r[0] || '').slice(0, 7);
    if (fechaStr === mesActual) {
      const imp = Number(r[2]) || 0;
      const persona = String(r[4] || 'Tú');
      totalMes += imp;
      porPersona[persona] = Number(((porPersona[persona] || 0) + imp).toFixed(2));
    }
  });

  const personas = Object.keys(porPersona);
  let balanceTexto = 'Al día.';
  if (personas.length === 2) {
    const diff = (porPersona[personas[0]] - porPersona[personas[1]]) / 2;
    if (Math.abs(diff) >= 0.01) {
      balanceTexto = diff > 0
        ? `${personas[1]} debe ${diff.toFixed(2)} € a ${personas[0]}`
        : `${personas[0]} debe ${Math.abs(diff).toFixed(2)} € a ${personas[1]}`;
    }
  } else if (personas.length === 1 && totalMes > 0) {
    balanceTexto = `Todo pagado por ${personas[0]} (mitad: ${(totalMes / 2).toFixed(2)} €).`;
  }

  const ultimos = rows.slice(-6).map(r => ({
    fecha: r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'dd/MM') : String(r[0]).slice(0, 10),
    concepto: String(r[1]),
    importe: Number(r[2]) || 0,
    pagadoPor: String(r[4] || 'Tú')
  }));

  return { totalMes: Number(totalMes.toFixed(2)), porPersona: porPersona, balanceTexto: balanceTexto, ultimos: ultimos };
}

function enviarPropuestaTicket_(a, user, replyChatId) {
  const concept = String(a.concept || 'Ticket').trim();
  const amount = Number(a.amount) || 0;
  const category = String(a.category || 'Otros').trim();

  const token = guardarTokenCallback_({ concept: concept, amount: amount, category: category }, 3600);
  const row = [];
  if (user.role === 'owner') {
    row.push({ text: '✅ Personal', callback_data: `tkt_per:${token}` });
  }
  row.push({ text: '💑 Compartido', callback_data: `tkt_shr:${token}` });
  row.push({ text: '❌ Descartar', callback_data: `tkt_no:${token}` });

  sendTelegram(
    `🧾 Ticket detectado:\n• Comercio/Concepto: ${concept}\n• Total: ${amount.toFixed(2)} €\n• Categoría: ${category}\n\n¿Dónde lo guardo?`,
    replyChatId,
    { inline_keyboard: [row] }
  );

  return { pendingConfirmation: true, concept: concept, amount: amount };
}

function listarSuscripciones_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Suscripciones');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  return rows
    .filter(r => r[0] && String(r[5] || 'si').toLowerCase() !== 'no')
    .map(r => ({
      name: String(r[0]),
      amount: Number(r[1]) || 0,
      category: String(r[2] || 'Otros'),
      cycle: String(r[3] || 'mensual').toLowerCase(),
      nextDate: r[4] instanceof Date ? Utilities.formatDate(r[4], TIMEZONE, 'yyyy-MM-dd') : String(r[4] || '').slice(0, 10)
    }));
}

function gestionarSuscripcion_(a) {
  const action = String(a.action || 'list').toLowerCase();
  if (action === 'list') return { subscriptions: listarSuscripciones_() };

  const ss = obtenerOCrearHoja_();
  const sheet = asegurarHoja_(ss, 'Suscripciones', ['Nombre', 'Importe (€)', 'Categoría', 'Ciclo', 'ProximoCobro', 'Activa']);

  if (action === 'add') {
    const name = String(a.name || '').trim();
    const nextDate = String(a.nextDate || hoyClaveFecha_()).slice(0, 10);
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      return { ok: false, error: 'Indica nombre y fecha de próximo cobro (YYYY-MM-DD).' };
    }
    sheet.appendRow([name, Number(a.amount) || 0, String(a.category || 'Otros'), String(a.cycle || 'mensual').toLowerCase(), nextDate, 'Sí']);
    return { ok: true, name: name, nextDate: nextDate };
  }

  if (action === 'cancel') {
    const q = String(a.name || '').toLowerCase().trim();
    if (!q || sheet.getLastRow() < 2) return { ok: false, error: 'Suscripción no encontrada.' };
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').toLowerCase().includes(q)) {
        sheet.getRange(i + 2, 6).setValue('No');
        return { ok: true, cancelled: String(rows[i][0]) };
      }
    }
    return { ok: false, error: 'Suscripción no encontrada.' };
  }
  return { ok: false, error: 'Acción inválida.' };
}

function avanzarFechaCiclo_(yyyyMmDd, cycle) {
  const parts = String(yyyyMmDd).slice(0, 10).split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  if (cycle === 'anual') d.setFullYear(d.getFullYear() + 1);
  else if (cycle === 'semestral') d.setMonth(d.getMonth() + 6);
  else d.setMonth(d.getMonth() + 1);
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function procesarSuscripcionesDelDia_() {
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Suscripciones');
  if (!sheet || sheet.getLastRow() < 2) return [];

  const today = hoyClaveFecha_();
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  const avisos = [];

  rows.forEach((r, idx) => {
    if (!r[0] || String(r[5] || 'si').toLowerCase() === 'no') return;
    const name = String(r[0]);
    const amount = Number(r[1]) || 0;
    const category = String(r[2] || 'Otros');
    const cycle = String(r[3] || 'mensual').toLowerCase();
    const nextDate = r[4] instanceof Date ? Utilities.formatDate(r[4], TIMEZONE, 'yyyy-MM-dd') : String(r[4] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;

    const diff = diasHastaFecha_(nextDate);
    if (diff <= 0) {
      agregarGasto_(`Suscripción: ${name}`, amount, category);
      const nuevaFecha = avanzarFechaCiclo_(nextDate, cycle);
      sheet.getRange(idx + 2, 5).setValue(nuevaFecha);
      avisos.push(`💳 Cobro apuntado hoy: ${name} (${amount.toFixed(2)} €)`);
    } else if (diff === 3 && (cycle === 'anual' || cycle === 'semestral')) {
      avisos.push(`⚠️ Renovación ${cycle} en 3 días (${nextDate}): ${name} (${amount.toFixed(2)} €)`);
    }
  });

  return avisos;
}

function formatearResumenCompartidos_() {
  const shr = obtenerResumenGastosCompartidos_();
  const lines = [`💑 Gastos compartidos este mes: ${shr.totalMes.toFixed(2)} €`, `• Balance: ${shr.balanceTexto}`];
  if (shr.ultimos.length > 0) {
    lines.push('\nÚltimos compartidos:');
    shr.ultimos.forEach(u => lines.push(`• ${u.fecha} — ${u.concepto}: ${u.importe.toFixed(2)} € (${u.pagadoPor})`));
  }
  return lines.join('\n');
}

function formatearResumenGastosCompleto_() {
  const per = obtenerResumenGastos_();
  const shr = obtenerResumenGastosCompartidos_();
  const subs = listarSuscripciones_();

  const lines = [`💸 Gastos personales este mes: ${per.totalMesActual.toFixed(2)} €`];
  const cats = Object.keys(per.porCategoria || {}).sort((a, b) => per.porCategoria[b] - per.porCategoria[a]);
  if (cats.length > 0) {
    lines.push(cats.map(c => `• ${c}: ${per.porCategoria[c].toFixed(2)} €`).join('\n'));
  }

  lines.push(`\n💑 Compartidos este mes: ${shr.totalMes.toFixed(2)} €\n• Balance: ${shr.balanceTexto}`);

  if (subs.length > 0) {
    const sLines = subs.slice(0, 6).map(s => `• ${s.name}: ${s.amount.toFixed(2)} € (${s.cycle}, próx. ${s.nextDate})`);
    lines.push(`\n🔁 Suscripciones activas (${subs.length}):\n${sLines.join('\n')}`);
  }
  return lines.join('\n');
}

// -------------------------------------------------------------------------
// 6. MEMORIA PERSISTENTE Y DRIVE
// -------------------------------------------------------------------------

function obtenerMemorias_() {
  try {
    const ss = obtenerOCrearHoja_();
    const sheet = ss.getSheetByName('Memoria');
    if (!sheet || sheet.getLastRow() < 2) return [];
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
    return rows.filter(r => r[0] && r[1]).map(r => ({
      key: String(r[0]).trim(),
      value: String(r[1]).trim(),
      updated: String(r[2] || '')
    }));
  } catch (_) {
    return [];
  }
}

function guardarMemoria_(key, value) {
  const k = String(key || '').trim();
  const v = String(value || '').trim();
  if (!k || !v) return { ok: false, error: 'Se necesita clave y valor.' };

  const ss = obtenerOCrearHoja_();
  const sheet = asegurarHoja_(ss, 'Memoria', ['Clave', 'Valor', 'Actualizado']);
  const fecha = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');

  if (sheet.getLastRow() >= 2) {
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim().toLowerCase() === k.toLowerCase()) {
        sheet.getRange(i + 2, 1, 1, 3).setValues([[k, v, fecha]]);
        return { ok: true, action: 'updated', key: k };
      }
    }
  }
  sheet.appendRow([k, v, fecha]);
  return { ok: true, action: 'created', key: k };
}

function borrarMemoria_(key) {
  const target = String(key || '').toLowerCase().trim();
  const ss = obtenerOCrearHoja_();
  const sheet = ss.getSheetByName('Memoria');
  if (!sheet || sheet.getLastRow() < 2) return { ok: false, error: 'Memoria vacía.' };

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const k = String(rows[i][0] || '').toLowerCase();
    if (k === target || k.includes(target)) {
      sheet.deleteRow(i + 2);
      return { ok: true, deletedKey: String(rows[i][0]) };
    }
  }
  return { ok: false, error: `No encontré recuerdo para "${key}".` };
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
