// =========================================================================
// 02_Gemini.gs — HERRAMIENTAS FILTRADAS POR ROL (RBAC), FALLBACK/REINTENTOS,
//                EXTRACCIÓN DE FECHAS DE CORREOS, BÚSQUEDA WEB Y CEREBRO IA
// =========================================================================

function obtenerCatalogoHerramientas_() {
  return [
    // --- CALENDARIO OWNER ---
    {
      perm: 'admin',
      decl: {
        name: 'listar_calendarios',
        description: 'Lista todos los calendarios visibles de Google Calendar.'
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'ver_calendario',
        description: 'Consulta los eventos próximos de todos los calendarios visibles (o de uno concreto).',
        parameters: {
          type: 'OBJECT',
          properties: {
            daysAhead: { type: 'INTEGER', description: `Días hacia delante a consultar (por defecto ${CALENDAR_LOOKAHEAD_DAYS}).` },
            calendarName: { type: 'STRING', description: 'Nombre opcional de un calendario específico.' }
          }
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'crear_evento',
        description: 'Crea un nuevo evento en Google Calendar (principal o específico).',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Título del evento.' },
            start: { type: 'STRING', description: 'Inicio ISO8601 con zona horaria o YYYY-MM-DD si es todo el día.' },
            end: { type: 'STRING', description: 'Fin ISO8601 (opcional; por defecto +1h).' },
            allDay: { type: 'BOOLEAN', description: 'true si es todo el día.' },
            location: { type: 'STRING', description: 'Ubicación opcional.' },
            calendarName: { type: 'STRING', description: 'Nombre del calendario destino (ej. Universidad, Pareja).' },
            remindBeforeMin: { type: 'INTEGER', description: `Minutos de antelación (${DEFAULT_ALERT_MIN} por defecto).` }
          },
          required: ['title', 'start']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'mover_evento',
        description: 'Modifica un evento existente (usa ver_calendario primero para obtener id y calendarId).',
        parameters: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING', description: 'ID exacto del evento.' },
            calendarId: { type: 'STRING', description: 'ID del calendario (opcional).' },
            start: { type: 'STRING', description: 'Nueva fecha/hora inicio ISO8601 o YYYY-MM-DD.' },
            end: { type: 'STRING', description: 'Nueva fecha/hora fin ISO8601.' },
            allDay: { type: 'BOOLEAN', description: 'true si pasa a día completo.' },
            location: { type: 'STRING', description: 'Nueva ubicación opcional.' },
            remindBeforeMin: { type: 'INTEGER', description: 'Nuevo aviso en minutos.' }
          },
          required: ['id', 'start']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'borrar_evento',
        description: 'Solicita confirmación con botones para eliminar un evento de Google Calendar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING', description: 'ID exacto del evento.' },
            calendarId: { type: 'STRING', description: 'ID del calendario (opcional).' }
          },
          required: ['id']
        }
      }
    },

    // --- CALENDARIO PARA OTROS ROLES (PRIVACIDAD GARANTIZADA) ---
    {
      perm: 'cal:ver_huecos',
      onlyNonAdmin: true,
      decl: {
        name: 'ver_disponibilidad',
        description: 'Consulta únicamente los bloques horarios ocupados/libres del propietario SIN títulos, lugares ni detalles privados.',
        parameters: {
          type: 'OBJECT',
          properties: {
            daysAhead: { type: 'INTEGER', description: 'Número de días hacia delante (por defecto 7, máximo 21).' }
          }
        }
      }
    },
    {
      perm: 'cal:crear_compartido',
      onlyNonAdmin: true,
      decl: {
        name: 'crear_evento_compartido',
        description: `Añade un evento en el calendario compartido "${SHARED_CALENDAR_NAME}" (si cae en un hueco ocupado del propietario, pide su aprobación con botones).`,
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Título del plan o evento.' },
            start: { type: 'STRING', description: 'Inicio ISO8601 con zona horaria o YYYY-MM-DD.' },
            end: { type: 'STRING', description: 'Fin ISO8601 (opcional; por defecto +1h).' },
            allDay: { type: 'BOOLEAN', description: 'true si es todo el día.' },
            location: { type: 'STRING', description: 'Ubicación opcional.' }
          },
          required: ['title', 'start']
        }
      }
    },
    {
      perm: 'cal:crear_aprobacion',
      onlyNonAdmin: true,
      decl: {
        name: 'proponer_evento_personal',
        description: 'Propone un evento para el calendario personal del propietario; le llega una tarjeta con botones para aceptar o rechazar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Título del evento.' },
            start: { type: 'STRING', description: 'Inicio ISO8601 o YYYY-MM-DD.' },
            end: { type: 'STRING', description: 'Fin ISO8601 (opcional).' },
            allDay: { type: 'BOOLEAN', description: 'true si es todo el día.' },
            location: { type: 'STRING', description: 'Ubicación opcional.' }
          },
          required: ['title', 'start']
        }
      }
    },

    // --- GOOGLE TASKS (OWNER + LISTA COMPARTIDA) ---
    {
      perm: 'admin',
      decl: {
        name: 'listar_listas_tareas',
        description: 'Lista todas las listas de tareas de Google Tasks.'
      }
    },
    {
      perm: 'tasks:compartido',
      decl: {
        name: 'ver_tareas',
        description: 'Consulta las tareas pendientes de Google Tasks.',
        parameters: {
          type: 'OBJECT',
          properties: {
            listName: { type: 'STRING', description: 'Nombre de la lista (los invitados solo acceden a la lista compartida).' },
            includeCompleted: { type: 'BOOLEAN', description: 'true para incluir completadas.' }
          }
        }
      }
    },
    {
      perm: 'tasks:compartido',
      decl: {
        name: 'crear_tarea',
        description: 'Crea una nueva tarea en Google Tasks.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Título de la tarea.' },
            notes: { type: 'STRING', description: 'Detalles opcionales.' },
            dueDate: { type: 'STRING', description: 'Fecha límite opcional en YYYY-MM-DD.' },
            listName: { type: 'STRING', description: 'Lista destino (opcional).' }
          },
          required: ['title']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'actualizar_tarea',
        description: 'Edita título, notas o fecha límite de una tarea existente en Google Tasks.',
        parameters: {
          type: 'OBJECT',
          properties: {
            taskId: { type: 'STRING', description: 'ID de la tarea (opcional).' },
            title: { type: 'STRING', description: 'Título actual para localizarla.' },
            newTitle: { type: 'STRING', description: 'Nuevo título.' },
            notes: { type: 'STRING', description: 'Nuevas notas.' },
            dueDate: { type: 'STRING', description: 'Nueva fecha límite YYYY-MM-DD.' },
            listName: { type: 'STRING', description: 'Lista opcional.' }
          }
        }
      }
    },
    {
      perm: 'tasks:compartido',
      decl: {
        name: 'completar_tarea',
        description: 'Marca una tarea de Google Tasks como completada.',
        parameters: {
          type: 'OBJECT',
          properties: {
            taskId: { type: 'STRING', description: 'ID exacto (opcional).' },
            title: { type: 'STRING', description: 'Texto parcial o exacto de la tarea.' },
            listName: { type: 'STRING', description: 'Lista opcional.' }
          }
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'borrar_tarea',
        description: 'Elimina permanentemente una tarea de Google Tasks.',
        parameters: {
          type: 'OBJECT',
          properties: {
            taskId: { type: 'STRING', description: 'ID exacto (opcional).' },
            title: { type: 'STRING', description: 'Título de la tarea.' },
            listName: { type: 'STRING', description: 'Lista opcional.' }
          }
        }
      }
    },

    // --- RECADOS DIRECTOS ---
    {
      perm: 'recados:enviar',
      onlyNonAdmin: true,
      decl: {
        name: 'enviar_recado',
        description: 'Envía un aviso o recado directo al Telegram del propietario.',
        parameters: {
          type: 'OBJECT',
          properties: {
            message: { type: 'STRING', description: 'Texto del recado.' }
          },
          required: ['message']
        }
      }
    },

    // --- GASTOS, TICKETS Y SUSCRIPCIONES ---
    {
      perm: 'admin',
      decl: {
        name: 'ver_gastos',
        description: 'Consulta gastos personales del mes, balance compartido y suscripciones activas.'
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'registrar_gasto',
        description: 'Registra un gasto personal en Google Sheets.',
        parameters: {
          type: 'OBJECT',
          properties: {
            concept: { type: 'STRING', description: 'En qué se gastó.' },
            amount: { type: 'NUMBER', description: 'Importe en euros.' },
            category: { type: 'STRING', description: 'Comida, Transporte, Ocio, Casa, Estudios u Otros.' }
          },
          required: ['concept', 'amount']
        }
      }
    },
    {
      perm: 'gastos:compartido',
      decl: {
        name: 'ver_gastos_compartidos',
        description: 'Consulta los últimos gastos compartidos y el balance de quién ha pagado más.'
      }
    },
    {
      perm: 'gastos:compartido',
      decl: {
        name: 'registrar_gasto_compartido',
        description: 'Registra un gasto compartido indicando el concepto, importe y categoría.',
        parameters: {
          type: 'OBJECT',
          properties: {
            concept: { type: 'STRING', description: 'Concepto del gasto compartido.' },
            amount: { type: 'NUMBER', description: 'Importe en euros.' },
            category: { type: 'STRING', description: 'Comida, Casa, Ocio, Viaje u Otros.' }
          },
          required: ['concept', 'amount']
        }
      }
    },
    {
      perm: 'gastos:compartido',
      decl: {
        name: 'proponer_ticket',
        description: 'Cuando el usuario envía una foto de un ticket o factura, muestra botones para confirmar si guardarlo como personal, compartido o descartarlo.',
        parameters: {
          type: 'OBJECT',
          properties: {
            concept: { type: 'STRING', description: 'Comercio o concepto extraído del ticket.' },
            amount: { type: 'NUMBER', description: 'Importe total en euros.' },
            category: { type: 'STRING', description: 'Comida, Transporte, Ocio, Casa, Estudios u Otros.' }
          },
          required: ['concept', 'amount']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'gestionar_suscripcion',
        description: 'Añade, lista o cancela suscripciones/gastos fijos recurrentes en la pestaña Suscripciones.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', description: '"list", "add" o "cancel".' },
            name: { type: 'STRING', description: 'Nombre de la suscripción (ej. Gimnasio, Spotify).' },
            amount: { type: 'NUMBER', description: 'Importe por ciclo en euros.' },
            category: { type: 'STRING', description: 'Categoría del gasto.' },
            cycle: { type: 'STRING', description: '"mensual", "semestral" o "anual".' },
            nextDate: { type: 'STRING', description: 'Fecha del próximo cobro en YYYY-MM-DD.' }
          },
          required: ['action']
        }
      }
    },

    // --- ENTREGAS, EXÁMENES Y PLAZOS ---
    {
      perm: 'uni:ver',
      decl: {
        name: 'ver_entregas_examenes',
        description: 'Muestra la cuenta atrás de próximas entregas, exámenes y plazos activos.',
        parameters: {
          type: 'OBJECT',
          properties: {
            soloExamenes: { type: 'BOOLEAN', description: 'true para ver solo exámenes.' }
          }
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'gestionar_plazo',
        description: 'Añade o marca como resuelto un plazo con fecha límite o rango de fechas (becas, devoluciones, matrículas, entregas).',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', description: '"add" o "complete".' },
            title: { type: 'STRING', description: 'Descripción del plazo.' },
            startDate: { type: 'STRING', description: 'Fecha de apertura/inicio opcional en YYYY-MM-DD si es un rango (ej. "del 10 al 24 de enero").' },
            dueDate: { type: 'STRING', description: 'Fecha límite o de cierre en YYYY-MM-DD (obligatoria al añadir).' },
            type: { type: 'STRING', description: 'Entrega, Examen, Beca, Devolución, Cita o Plazo.' }
          },
          required: ['action', 'title']
        }
      }
    },

    // --- DRIVE (NOTAS — SOLO OWNER) ---
    {
      perm: 'admin',
      decl: {
        name: 'listar_archivos_drive',
        description: 'Lista los documentos en la carpeta del asistente en Drive.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Filtro opcional por nombre.' }
          }
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'leer_nota_drive',
        description: 'Lee el contenido de texto de un Google Doc guardado en Drive.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Nombre exacto o parcial del documento.' }
          },
          required: ['title']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'guardar_nota_drive',
        description: 'Crea o añade una entrada con fecha en un Google Doc dentro de "Asistente Personal".',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Nombre del documento (ej. Notas rápidas, Álgebra, Ideas).' },
            content: { type: 'STRING', description: 'Texto a guardar.' }
          },
          required: ['title', 'content']
        }
      }
    },

    // --- GMAIL (SOLO OWNER) ---
    {
      perm: 'admin',
      decl: {
        name: 'leer_correos',
        description: `Consulta correos recientes de Gmail (hasta ${MAX_EMAILS_AI}). Puede filtrar la sección Universidad ("${UNI_GMAIL_LABEL}").`,
        parameters: {
          type: 'OBJECT',
          properties: {
            maxCount: { type: 'INTEGER', description: `Cantidad (por defecto ${MAX_EMAILS_AI}, máximo ${MAX_EMAILS_AI}).` },
            soloNoLeidos: { type: 'BOOLEAN', description: 'true para ver solo sin leer.' },
            soloUniversidad: { type: 'BOOLEAN', description: `true para ver solo la sección Universidad ("${UNI_GMAIL_LABEL}").` },
            searchQuery: { type: 'STRING', description: 'Filtro opcional de Gmail.' }
          }
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'leer_correo_completo',
        description: 'Lee el contenido completo de un correo específico usando su threadId.',
        parameters: {
          type: 'OBJECT',
          properties: {
            threadId: { type: 'STRING', description: 'ID del hilo de correo.' }
          },
          required: ['threadId']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'crear_borrador_correo',
        description: 'Crea un borrador en Gmail (nuevo o respuesta) SIN enviarlo.',
        parameters: {
          type: 'OBJECT',
          properties: {
            to: { type: 'STRING', description: 'Destinatario (si es nuevo).' },
            subject: { type: 'STRING', description: 'Asunto (si es nuevo).' },
            body: { type: 'STRING', description: 'Texto del borrador.' },
            replyToThreadId: { type: 'STRING', description: 'ID del hilo si es respuesta.' }
          },
          required: ['body']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'marcar_correo_leido',
        description: 'Marca un hilo de correo como leído usando su threadId.',
        parameters: {
          type: 'OBJECT',
          properties: {
            threadId: { type: 'STRING', description: 'ID del hilo de correo.' }
          },
          required: ['threadId']
        }
      }
    },

    // --- MEMORIA PERSISTENTE (SOLO OWNER) ---
    {
      perm: 'admin',
      decl: {
        name: 'guardar_memoria',
        description: 'Guarda un dato personal, preferencia o horario de forma permanente en Memoria.',
        parameters: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING', description: 'Nombre corto del dato.' },
            value: { type: 'STRING', description: 'Contenido a recordar.' }
          },
          required: ['key', 'value']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'borrar_memoria',
        description: 'Elimina un dato de la memoria persistente.',
        parameters: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING', description: 'Clave del recuerdo a borrar.' }
          },
          required: ['key']
        }
      }
    },

    // --- BÚSQUEDA WEB Y URLs (SOLO OWNER) ---
    {
      perm: 'admin',
      decl: {
        name: 'buscar_web',
        description: 'Busca información actualizada en Internet mediante Google Search.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Consulta de búsqueda.' }
          },
          required: ['query']
        }
      }
    },
    {
      perm: 'admin',
      decl: {
        name: 'leer_url',
        description: 'Descarga y extrae el texto principal de una URL pública para resumirla.',
        parameters: {
          type: 'OBJECT',
          properties: {
            url: { type: 'STRING', description: 'URL que empieza por http:// o https://.' }
          },
          required: ['url']
        }
      }
    }
  ];
}

function obtenerHerramientasParaRol_(roleName) {
  const isAdmin = tienePermiso_(roleName, 'admin');
  const decls = obtenerCatalogoHerramientas_()
    .filter(item => {
      if (isAdmin) return !item.onlyNonAdmin;
      return tienePermiso_(roleName, item.perm);
    })
    .map(item => item.decl);

  return decls.length > 0 ? [{ function_declarations: decls }] : [];
}

function herramientaPermitidaParaRol_(toolName, roleName) {
  const isAdmin = tienePermiso_(roleName, 'admin');
  const item = obtenerCatalogoHerramientas_().find(it => it.decl.name === toolName);
  if (!item) return false;
  if (isAdmin) return !item.onlyNonAdmin;
  return tienePermiso_(roleName, item.perm);
}

function ejecutarHerramienta_(name, args, user, replyChatId) {
  const a = args || {};
  const isOwner = (user.role === 'owner');

  // Bloqueo estricto en código (nunca confiar solo en el prompt)
  if (!herramientaPermitidaParaRol_(name, user.role)) {
    registrarLog_('WARN', 'RBAC', `Rol "${user.role}" intentó ejecutar herramienta no permitida: ${name}`);
    return { error: 'No tienes permiso para usar esta función.' };
  }

  try {
    // Calendario Owner
    if (name === 'listar_calendarios') return { calendars: listarCalendarios_() };
    if (name === 'ver_calendario') {
      const days = Math.max(1, Math.min(90, Number(a.daysAhead) || CALENDAR_LOOKAHEAD_DAYS));
      return { events: obtenerEventosCalendario_(days, a.calendarName ? String(a.calendarName) : '') };
    }
    if (name === 'crear_evento') return crearEventoCalendario_(a);
    if (name === 'mover_evento') return moverEventoCalendario_(a);
    if (name === 'borrar_evento') return solicitarBorradoEvento_(a, replyChatId);

    // Calendario Invitados
    if (name === 'ver_disponibilidad') {
      const days = Math.max(1, Math.min(21, Number(a.daysAhead) || 7));
      return { busySlots: obtenerHuecosOcupados_(days) };
    }
    if (name === 'crear_evento_compartido') return crearEventoDesdeInvitado_(a, user, false);
    if (name === 'proponer_evento_personal') return crearEventoDesdeInvitado_(a, user, true);

    // Google Tasks (si no es owner, forzar siempre SHARED_TASKS_LIST_NAME)
    const forcedTaskList = isOwner ? (a.listName ? String(a.listName) : '') : SHARED_TASKS_LIST_NAME;
    if (name === 'listar_listas_tareas') {
      if (!tasksDisponible_()) return { error: 'Google Tasks API no activada en Servicios (+).' };
      return { lists: listarListasTareas_() };
    }
    if (name === 'ver_tareas') return obtenerTareasGoogle_(forcedTaskList, Boolean(a.includeCompleted));
    if (name === 'crear_tarea') {
      const res = crearTareaGoogle_(String(a.title || ''), a.notes ? String(a.notes) : '', a.dueDate ? String(a.dueDate) : '', forcedTaskList);
      if (res.ok && !isOwner) {
        sendTelegram(`✅ ${user.name} añadió a [${res.listName}]: ${res.title}`, ALLOWED_CHAT_ID);
      }
      return res;
    }
    if (name === 'actualizar_tarea') return actualizarTareaGoogle_(a);
    if (name === 'completar_tarea') {
      const res = completarTareaGoogle_(a.taskId ? String(a.taskId) : '', a.title ? String(a.title) : '', forcedTaskList);
      if (res.ok && !isOwner) {
        sendTelegram(`☑️ ${user.name} completó en [${res.listName}]: ${res.title}`, ALLOWED_CHAT_ID);
      }
      return res;
    }
    if (name === 'borrar_tarea') {
      return borrarTareaGoogle_(a.taskId ? String(a.taskId) : '', a.title ? String(a.title) : '', forcedTaskList);
    }

    // Recados
    if (name === 'enviar_recado') {
      const txt = String(a.message || '').trim();
      if (!txt) return { ok: false, error: 'Recado vacío.' };
      sendTelegram(`💌 Recado de ${user.name}:\n${txt}`, ALLOWED_CHAT_ID);
      return { ok: true };
    }

    // Gastos, Tickets y Suscripciones
    if (name === 'ver_gastos') {
      return {
        personales: obtenerResumenGastos_(),
        compartidos: obtenerResumenGastosCompartidos_(),
        suscripciones: listarSuscripciones_()
      };
    }
    if (name === 'registrar_gasto') {
      agregarGasto_(String(a.concept || 'Gasto'), Number(a.amount) || 0, String(a.category || 'Otros'));
      return { ok: true };
    }
    if (name === 'ver_gastos_compartidos') return obtenerResumenGastosCompartidos_();
    if (name === 'registrar_gasto_compartido') {
      const payer = isOwner ? 'Tú' : user.name;
      agregarGastoCompartido_(String(a.concept || 'Gasto'), Number(a.amount) || 0, String(a.category || 'Otros'), payer);
      if (!isOwner) {
        sendTelegram(`💑 ${user.name} apuntó gasto compartido: ${a.concept} (${Number(a.amount).toFixed(2)} €)`, ALLOWED_CHAT_ID);
      }
      return { ok: true, payer: payer };
    }
    if (name === 'proponer_ticket') {
      return enviarPropuestaTicket_(a, user, replyChatId);
    }
    if (name === 'gestionar_suscripcion') return gestionarSuscripcion_(a);

    // Entregas, Exámenes y Plazos
    if (name === 'ver_entregas_examenes') {
      return { summary: construirVistaEntregas_(Boolean(a.soloExamenes)) };
    }
    if (name === 'gestionar_plazo') {
      if (a.action === 'complete') return completarPlazo_(String(a.title || ''));
      return agregarPlazo_(
        String(a.title || ''),
        String(a.dueDate || ''),
        String(a.type || 'Plazo'),
        'Manual',
        a.startDate ? String(a.startDate) : ''
      );
    }

    // Drive
    if (name === 'listar_archivos_drive') return { files: listarArchivosDrive_(a.query ? String(a.query) : '') };
    if (name === 'leer_nota_drive') return leerNotaDeDrive_(String(a.title || ''));
    if (name === 'guardar_nota_drive') {
      guardarNotaEnDrive_(String(a.title || 'Notas rápidas'), String(a.content || ''));
      return { ok: true };
    }

    // Gmail
    if (name === 'leer_correos') {
      const count = Math.max(1, Math.min(MAX_EMAILS_AI, Number(a.maxCount) || MAX_EMAILS_AI));
      return {
        emails: obtenerCorreosRecientes_(count, Boolean(a.soloNoLeidos), a.searchQuery ? String(a.searchQuery) : '', Boolean(a.soloUniversidad))
      };
    }
    if (name === 'leer_correo_completo') return leerCorreoCompleto_(String(a.threadId || ''));
    if (name === 'crear_borrador_correo') return crearBorradorCorreo_(a);
    if (name === 'marcar_correo_leido') return marcarCorreoLeido_(String(a.threadId || ''));

    // Memoria persistente
    if (name === 'guardar_memoria') return guardarMemoria_(String(a.key || ''), String(a.value || ''));
    if (name === 'borrar_memoria') return borrarMemoria_(String(a.key || ''));

    // Web y URLs
    if (name === 'buscar_web') return buscarEnWeb_(String(a.query || ''), user.chatId);
    if (name === 'leer_url') return leerContenidoUrl_(String(a.url || ''));

    return { error: 'Herramienta desconocida: ' + name };
  } catch (err) {
    registrarLog_('ERROR', 'tool:' + name, err.message || String(err));
    return { error: String(err.message || err) };
  }
}

// =========================================================================
// CLIENTE GEMINI CON REINTENTOS + FALLBACK + TELEMETRÍA DE CUOTA
// =========================================================================

function llamarGeminiConFallback_(payload, userKey) {
  const modelos = [MODEL];
  if (FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) modelos.push(FALLBACK_MODEL);

  let lastError = 'Error desconocido';

  for (let mIdx = 0; mIdx < modelos.length; mIdx++) {
    const modelName = modelos[mIdx];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`;

    for (let attempt = 1; attempt <= GEMINI_MAX_RETRIES + 1; attempt++) {
      try {
        registrarUsoUrlFetch_(1);
        const res = UrlFetchApp.fetch(url, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify(payload),
          muteHttpExceptions: true
        });

        const code = res.getResponseCode();
        if (code === 200) {
          const parsed = JSON.parse(res.getContentText());
          registrarUsoGemini_(modelName, parsed.usageMetadata, userKey);
          if (mIdx > 0) {
            registrarLog_('WARN', 'GeminiFallback', `Recuperado con fallback: ${modelName}`);
          }
          return { ok: true, data: parsed, modelUsed: modelName };
        }

        lastError = `HTTP ${code} (${modelName}): ${res.getContentText().slice(0, 250)}`;
        const isTransient = (code === 429 || code === 500 || code === 502 || code === 503 || code === 504);
        if (isTransient && attempt <= GEMINI_MAX_RETRIES) {
          Utilities.sleep(GEMINI_RETRY_DELAY_MS * attempt);
          continue;
        }
        break;
      } catch (err) {
        lastError = `Excepción (${modelName}): ${err.message || err}`;
        if (attempt <= GEMINI_MAX_RETRIES) {
          Utilities.sleep(GEMINI_RETRY_DELAY_MS * attempt);
          continue;
        }
        break;
      }
    }
  }

  registrarLog_('ERROR', 'GeminiAPI', lastError);
  return { ok: false, error: lastError };
}

// =========================================================================
// EXTRACCIÓN DE FECHAS/PLAZOS DE UN CORREO BAJO DEMANDA (BOTÓN)
// =========================================================================

function extraerFechasDeCorreoConIA_(threadId, replyChatId, esPlazoGeneral) {
  const mail = leerCorreoCompleto_(threadId);
  if (mail.error) {
    sendTelegram('⚠️ ' + mail.error, replyChatId);
    return;
  }

  const now = new Date();
  const todayStr = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
  const tzOffset = Utilities.formatDate(now, TIMEZONE, 'XXX');
  const prompt =
    `Hoy es ${todayStr} (${TIMEZONE}). Analiza este correo y extrae fechas concretas o rangos de fechas de entrega, examen, cita, beca, devolución, matrícula o plazo.\n` +
    `Si un plazo tiene fecha de inicio y cierre (ej. "del 10 al 24 de enero"), agrúpalo en UN SOLO elemento usando "startDate" para la apertura y "date" para el cierre.\n` +
    `Si solo tiene una fecha concreta, deja "startDate" vacío ("").\n` +
    `Devuelve SOLO un JSON válido sin texto adicional con este formato:\n` +
    `{"items":[{"title":"...","startDate":"YYYY-MM-DD o vacío","date":"YYYY-MM-DD o YYYY-MM-DDTHH:mm:00${tzOffset}","hasTime":false,"category":"Entrega|Examen|Plazo|Beca|Cita"}]}\n` +
    `Si no hay ninguna fecha clara, devuelve {"items":[]}.\n\n` +
    `Asunto: ${mail.subject}\nDe: ${mail.from}\nFecha correo: ${mail.date}\nCuerpo:\n${mail.body.slice(0, 3000)}`;

  const payload = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
  };

  const res = llamarGeminiConFallback_(payload, replyChatId);
  if (!res.ok) {
    sendTelegram('⚠️ No he podido analizar las fechas de ese correo ahora mismo.', replyChatId);
    return;
  }

  const rawText = (((res.data.candidates || [])[0] || {}).content || { parts: [] }).parts
    .map(p => p.text || '').join('').trim();

  let parsed = { items: [] };
  try {
    const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    parsed = JSON.parse(cleanJson);
  } catch (_) {
    parsed = { items: [] };
  }

  const items = Array.isArray(parsed.items) ? parsed.items.slice(0, 4) : [];
  if (items.length === 0) {
    sendTelegram(`No encontré fechas concretas en "${mail.subject}".`, replyChatId);
    return;
  }

  items.forEach(item => {
    const endDateStr = String(item.date || '').trim();
    const endDay = endDateStr.slice(0, 10);
    const rawStart = String(item.startDate || '').trim().slice(0, 10);
    const startDate = (/^\d{4}-\d{2}-\d{2}$/.test(rawStart) && /^\d{4}-\d{2}-\d{2}$/.test(endDay) && rawStart !== endDay)
      ? (rawStart <= endDay ? rawStart : endDay)
      : '';
    const finalEndDay = (/^\d{4}-\d{2}-\d{2}$/.test(rawStart) && /^\d{4}-\d{2}-\d{2}$/.test(endDay) && rawStart > endDay)
      ? rawStart
      : endDay;
    const finalDateVal = (startDate && rawStart > endDay) ? finalEndDay : endDateStr;

    const token = guardarTokenCallback_({
      title: String(item.title || mail.subject).slice(0, 120),
      startDate: startDate,
      date: finalDateVal,
      hasTime: Boolean(item.hasTime && !(startDate && rawStart > endDay)),
      category: String(item.category || (esPlazoGeneral ? 'Plazo' : 'Entrega')),
      saveType: esPlazoGeneral ? 'plazo' : 'event',
      alsoPlazo: !esPlazoGeneral,
      calendarName: UNI_CALENDAR_NAME
    }, 21600);

    const fechaTexto = startDate
      ? `${formatearRangoPlazo_(startDate, finalEndDay)} (${startDate} → ${finalEndDay})`
      : finalDateVal;
    const btnLabel = esPlazoGeneral ? '📌 Guardar plazo' : '📅 Apuntar en Calendar + Entregas';
    sendTelegram(
      `🔎 Detectado en "${mail.subject}":\n• ${item.title}\n• Fecha: ${fechaTexto}\n• Tipo: ${item.category || 'Plazo'}`,
      replyChatId,
      {
        inline_keyboard: [[
          { text: btnLabel, callback_data: `ext_save:${token}` },
          { text: '❌ Descartar', callback_data: `ext_skip:${token}` }
        ]]
      }
    );
  });
}

// =========================================================================
// BÚSQUEDA WEB Y LECTURA DE URLs
// =========================================================================

function buscarEnWeb_(query, userKey) {
  const q = String(query || '').trim();
  if (!q) return { error: 'Falta la consulta de búsqueda.' };

  const payload = {
    contents: [{ role: 'user', parts: [{ text: `Responde de forma concisa y precisa en español a: ${q}` }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.2 }
  };

  const result = llamarGeminiConFallback_(payload, userKey);
  if (!result.ok) return { error: 'No se pudo realizar la búsqueda web ahora mismo.' };

  const cand = result.data.candidates && result.data.candidates[0];
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const answer = parts.filter(p => typeof p.text === 'string').map(p => p.text).join('\n').trim();
  const chunks = (cand && cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
  const sources = chunks.filter(c => c.web && c.web.uri).slice(0, 4).map(c => ({ title: c.web.title || c.web.uri, url: c.web.uri }));

  return { answer: answer || 'Sin resultados claros.', sources: sources };
}

function leerContenidoUrl_(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return { error: 'La URL debe empezar por http:// o https://' };

  try {
    registrarUsoUrlFetch_(1);
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PersonalAssistantBot/3.0)' }
    });
    const code = res.getResponseCode();
    if (code < 200 || code >= 300) return { error: `No se pudo abrir la página (HTTP ${code}).` };

    const html = res.getContentText();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : url;

    const cleanText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000);

    return { url: url, title: title, content: cleanText };
  } catch (err) {
    registrarLog_('ERROR', 'leer_url', `${url} -> ${err.message || err}`);
    return { error: 'No se pudo descargar el contenido de esa URL.' };
  }
}

// =========================================================================
// CEREBRO IA (AISLAMIENTO POR CHAT_ID Y ROL)
// =========================================================================

function procesarConIA(userText, user, replyChatId, mediaData, mediaLabel) {
  const now = new Date();
  const nowStr = Utilities.formatDate(now, TIMEZONE, "EEEE yyyy-MM-dd'T'HH:mm:ssXXX");
  const isOwner = (user.role === 'owner');

  const cache = CacheService.getScriptCache();
  const historyKey = 'chat_history_' + replyChatId;
  let history = [];
  try {
    history = JSON.parse(cache.get(historyKey) || '[]');
  } catch (_) {
    history = [];
  }

  let systemPrompt = '';
  if (isOwner) {
    const memorias = obtenerMemorias_();
    const bloqueMemoria = memorias.length > 0
      ? `\nMemoria persistente del usuario:\n` + memorias.map(m => `- ${m.key}: ${m.value}`).join('\n')
      : '';

    systemPrompt =
      `Eres un asistente personal cercano, directo y natural en español. Hoy es ${nowStr} (${TIMEZONE}). ` +
      `Dispones de herramientas para Google Calendar (multi-calendario), Google Tasks, Gastos personales y compartidos, Suscripciones, Plazos/Entregas, Notas en Drive, Gmail (borradores y sección Universidad "${UNI_GMAIL_LABEL}"), Memoria persistente, Búsqueda web y Lectura de URLs. ` +
      `Usa herramientas SOLO cuando haga falta. ` +
      `Si el usuario envía una foto de un ticket o factura, extrae comercio, total y categoría y llama SIEMPRE a proponer_ticket para que confirme con botones. ` +
      `Si pide redactar o responder un correo, usa SIEMPRE crear_borrador_correo (nunca envíes directamente). ` +
      `Si pregunta por correos de la universidad, usa leer_correos con soloUniversidad=true. ` +
      `Si da preferencias estables o datos personales ("recuerda que..."), guárdalos con guardar_memoria. ` +
      `Cuando pida borrar un evento, llama a borrar_evento y dile que confirme en los botones. ` +
      `Responde breve y claro sin Markdown complejo que se vea mal en Telegram.` +
      bloqueMemoria;
  } else {
    const def = ROLE_DEFINITIONS[user.role] || { label: user.role };
    systemPrompt =
      `Eres un asistente en español atendiendo a ${user.name} (rol: ${def.label}). Hoy es ${nowStr} (${TIMEZONE}). ` +
      `Usa únicamente las herramientas disponibles para este rol. Nunca inventes información privada del propietario. ` +
      `Si te envían un ticket de compra y tienes permiso de gastos compartidos, usa proponer_ticket. ` +
      `Sé breve, amable y natural sin Markdown complejo.`;
  }

  const userParts = [];
  if (mediaData) {
    userParts.push({ inline_data: { mime_type: mediaData.mimeType, data: mediaData.base64 } });
  }
  userParts.push({ text: userText });

  const contents = [...history, { role: 'user', parts: userParts }];
  const tools = obtenerHerramientasParaRol_(user.role);
  let finalReply = '';

  for (let step = 0; step < 5; step++) {
    const payload = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: contents,
      generationConfig: { temperature: 0.3 }
    };
    if (tools.length > 0) payload.tools = tools;

    const geminiRes = llamarGeminiConFallback_(payload, user.chatId);
    if (!geminiRes.ok) {
      sendTelegram('Ahora mismo no he podido procesar el mensaje (error de conexión con la IA).', replyChatId);
      return;
    }

    const data = geminiRes.data;
    const candidateContent = data.candidates && data.candidates[0] && data.candidates[0].content
      ? data.candidates[0].content
      : null;

    if (!candidateContent || !Array.isArray(candidateContent.parts)) {
      registrarLog_('WARN', 'procesarConIA', 'Respuesta vacía de Gemini');
      sendTelegram('No te he entendido bien, ¿me lo repites?', replyChatId);
      return;
    }

    contents.push(candidateContent);

    const functionCalls = candidateContent.parts.filter(p => p.functionCall);
    if (functionCalls.length > 0) {
      sendTyping_(replyChatId);
      const responseParts = functionCalls.map(part => {
        const fc = part.functionCall;
        const toolResult = ejecutarHerramienta_(fc.name, fc.args, user, replyChatId);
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

  if (!finalReply) finalReply = 'He hecho los cambios solicitados.';

  const historyUserText = mediaData ? `${mediaLabel} ${userText}` : userText;
  const newHistory = [
    ...history.slice(-4),
    { role: 'user', parts: [{ text: historyUserText }] },
    { role: 'model', parts: [{ text: finalReply }] }
  ];
  cache.put(historyKey, JSON.stringify(newHistory), 1800);

  sendTelegram(finalReply, replyChatId);
}
