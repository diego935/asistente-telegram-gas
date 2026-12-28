export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST') {
      return new Response('OK', { status: 200 });
    }

    // Bloqueo de peticiones fuera del bot de Telegram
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
      }).catch(err => console.error('Error reenviando a GAS:', err))
    );

    return new Response('OK', { status: 200 });
  }
};
