export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Endpoint protegido para MacroDroid (alarma de mañana)
    // MacroDroid llama a: GET https://tu-worker.workers.dev/alarm
    // Con cabecera: X-Alarm-Secret: <tu ALARM_SECRET o TELEGRAM_SECRET>
    if (request.method === 'GET' && url.pathname === '/alarm') {
      const expectedSecret = env.ALARM_SECRET || env.TELEGRAM_SECRET;
      if (!expectedSecret) {
        return new Response('Falta ALARM_SECRET o TELEGRAM_SECRET', { status: 500 });
      }
      const provided = request.headers.get('X-Alarm-Secret');
      if (provided !== expectedSecret) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!env.GAS_WEBAPP_URL) {
        return new Response('Falta GAS_WEBAPP_URL', { status: 500 });
      }

      const gasUrl = new URL(env.GAS_WEBAPP_URL);
      gasUrl.searchParams.set('action', 'alarm');
      gasUrl.searchParams.set('secret', env.TELEGRAM_SECRET || expectedSecret);

      try {
        const res = await fetch(gasUrl.toString(), {
          method: 'GET',
          redirect: 'follow'
        });
        const body = await res.text();
        return new Response(body, {
          status: res.ok ? 200 : 502,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      } catch (err) {
        console.error('Error consultando alarma en GAS:', err);
        return new Response(JSON.stringify({ enabled: false, error: 'GAS unreachable' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
    }

    // 2. Comprobación básica para peticiones GET normales
    if (request.method !== 'POST') {
      return new Response('OK', { status: 200 });
    }

    // 3. Webhook de Telegram (fallo cerrado si falta TELEGRAM_SECRET)
    if (!env.TELEGRAM_SECRET) {
      return new Response('Falta TELEGRAM_SECRET', { status: 500 });
    }
    const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (token !== env.TELEGRAM_SECRET) {
      return new Response('Forbidden', { status: 403 });
    }

    const target = env.GAS_WEBAPP_URL;
    if (!target) {
      return new Response('Falta GAS_WEBAPP_URL', { status: 500 });
    }

    const body = await request.text();

    ctx.waitUntil(
      fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'follow'
      })
        .then(res => {
          if (!res.ok) {
            console.error('GAS HTTP error:', res.status);
          }
        })
        .catch(err => console.error('Error reenviando a GAS:', err))
    );

    return new Response('OK', { status: 200 });
  }
};
