// The answer while the Dojo boots: 503 either way (the watchdog reads it as not up yet); a browser gets a
// page that reloads itself every few seconds, every other caller the JSON error. Nothing can be asked of the
// server yet, so the page takes the theme's colors from what the browser kept.
import { THEME_PAINT_KEY } from '@dojo/shared';

const PAGE = '<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="3"><title>Dojo is starting</title>'
  + `<script>document.documentElement.style.cssText=localStorage.getItem('${THEME_PAINT_KEY}')||''</script>`
  + '<body style="font-family:system-ui;text-align:center;padding-top:20vh"><h1>Dojo is starting</h1><p>This page reloads by itself.</p>';

export function startingAnswer(request: Request): Response {
  return request.headers.get('accept')?.includes('text/html')
    ? new Response(PAGE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } })
    : new Response(JSON.stringify({ ok: false, error: 'Dojo is starting' }), { status: 503, headers: { 'content-type': 'application/json' } });
}
