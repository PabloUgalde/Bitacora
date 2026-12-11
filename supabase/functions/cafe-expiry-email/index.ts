// "Invítame un café" — correo cuando vence el pase Pro de 5 días.
//
// La llama pg_cron una vez al día (supabase/cafe-expiry-cron.sql). Recorre
// cafe_passes pendientes (notified_at null) ya vencidos y, si el usuario NO
// extendió su Pro con otra compra (otro café, mensual, anual o cargo automático),
// le manda un correo agradeciendo e invitándolo al plan anual.
//
// Protegida por secreto (Supabase secret CAFE_CRON_SECRET, mismo valor guardado
// en Vault como cafe_cron_secret). Deploy: --no-verify-jwt (el secreto la protege).
//
//   Preview en browser:  GET  .../cafe-expiry-email?preview=1&secret=$SECRET
//   Dry-run (no envía):  curl -X POST .../cafe-expiry-email -H "x-cron-secret: $SECRET" -d '{"mode":"dry-run"}'
//   Prueba (solo a ti):  curl -X POST .../cafe-expiry-email -H "x-cron-secret: $SECRET" -d '{"mode":"test","testEmail":"tu@correo.cl"}'
//   Envío real (cron):   curl -X POST .../cafe-expiry-email -H "x-cron-secret: $SECRET" -d '{"mode":"send"}'

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const SUPABASE_URL     = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SVC_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const RESEND_API_KEY   = Deno.env.get('RESEND_API_KEY')!
const CRON_SECRET      = Deno.env.get('CAFE_CRON_SECRET') || ''
const SITE_URL         = 'https://bitacoradevuelo.cl'
const FROM_EMAIL       = 'Bitácora de Vuelo <noreply@bitacoradevuelo.cl>'
const CAFE_DAYS        = 5
// Pases vencidos hace más de esto se marcan como omitidos sin mandar nada
// (evita correos tardíos si el cron estuvo caído varios días).
const MAX_LATE_DAYS    = 4

function formatDate(d: Date): string {
  return d.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', timeZone: 'America/Santiago' })
}

function emailHtml(name: string, expiredOn: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#0a0a0a;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#0a0a0a;padding:32px 16px;">
  <tr><td align="center">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">

    <tr><td style="background-color:#121212;padding:18px 28px;border-radius:12px 12px 0 0;border-bottom:1px solid #2a2a2a;">
      <table cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;padding-right:12px;">
          <img src="${SITE_URL}/icon-192.png" width="40" height="40" style="border-radius:8px;display:block;" alt="Bitácora de Vuelo">
        </td>
        <td style="vertical-align:middle;">
          <span style="display:block;color:#ffffff;font-size:15px;font-weight:500;">Bitácora de Vuelo</span>
          <span style="display:block;color:#D4AF37;font-size:10px;letter-spacing:0.1em;text-transform:uppercase;margin-top:2px;">registro oficial de horas</span>
        </td>
      </tr></table>
    </td></tr>

    <tr><td style="background-color:#17140f;padding:28px;text-align:center;border-bottom:1px solid #2a2a2a;">
      <div style="font-size:34px;margin-bottom:10px;">☕</div>
      <h1 style="margin:0 0 6px;color:#ffffff;font-size:20px;font-weight:500;">¡Gracias por el café!</h1>
      <p style="margin:0;color:#9E9E9E;font-size:13px;">Esperamos que estos ${CAFE_DAYS} días de Pro te hayan servido</p>
    </td></tr>

    <tr><td style="background-color:#1E1E1E;padding:24px 28px;">
      <p style="margin:0 0 12px;color:#E0E0E0;font-size:15px;">Hola <strong>${name}</strong>,</p>
      <p style="margin:0 0 14px;color:#9E9E9E;font-size:13px;line-height:1.7;">
        Tu pase Pro de ${CAFE_DAYS} días terminó el <strong style="color:#E0E0E0;">${expiredOn}</strong>.
        Ojalá te haya servido para lo que lo necesitabas. Tus vuelos siguen intactos y puedes seguir registrándolos gratis como siempre.
      </p>
      <p style="margin:0 0 16px;color:#9E9E9E;font-size:13px;line-height:1.7;">
        Si le sacaste provecho, la forma más conveniente de tener Pro todo el año es el <strong style="color:#E0E0E0;">plan anual</strong>:
      </p>

      <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">
        <tr><td style="background:#252525;border:1px solid #D4AF37;border-radius:8px;padding:14px;">
          <table width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;">
              <p style="margin:0 0 3px;color:#D4AF37;font-size:14px;font-weight:500;">Plan Pro Anual</p>
              <p style="margin:0;color:#9E9E9E;font-size:12px;line-height:1.6;">
                2 meses gratis · equivale a $5.000 al mes<br>
                Resúmenes por aeronave, aeródromo e IFR, exportación Excel/PDF,<br>
                filtro avanzado, Computador CX-3 y EasyPlan Meteo
              </p>
            </td>
            <td style="vertical-align:middle;text-align:right;white-space:nowrap;padding-left:10px;">
              <span style="display:block;color:#D4AF37;font-size:20px;font-weight:600;">$60.000</span>
              <span style="display:block;color:#9E9E9E;font-size:11px;">CLP / año</span>
            </td>
          </tr></table>
        </td></tr>
      </table>

      <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:4px 0 18px;">
        <a href="${SITE_URL}/?auth=1&upgrade=annual" style="display:inline-block;background:#D4AF37;color:#111111;font-size:13px;font-weight:600;padding:12px 30px;border-radius:8px;text-decoration:none;">Pasar a Pro Anual →</a>
      </td></tr></table>

      <p style="margin:0 0 4px;color:#9E9E9E;font-size:12px;line-height:1.7;text-align:center;">
        ¿Solo lo necesitas de vez en cuando? Puedes invitarnos otro café ☕ cuando quieras desde la app.
      </p>
      <hr style="border:none;border-top:1px solid #2a2a2a;margin:18px 0;">
      <p style="margin:0;color:#9E9E9E;font-size:12px;line-height:1.7;">
        ¿Tienes preguntas? <a href="mailto:info@bitacoradevuelo.cl" style="color:#D4AF37;">info@bitacoradevuelo.cl</a>
      </p>
    </td></tr>

    <tr><td style="background-color:#121212;padding:14px 28px;text-align:center;border-top:1px solid #2a2a2a;border-radius:0 0 12px 12px;">
      <p style="margin:0;color:#555555;font-size:11px;line-height:1.7;">
        © 2026 Bitácora de Vuelo · Chile<br>
        Recibes este correo porque compraste un pase Pro de ${CAFE_DAYS} días. No te volveremos a escribir por este pase.<br>
        <a href="${SITE_URL}/terminos" style="color:#777777;text-decoration:underline;">Términos</a> ·
        <a href="${SITE_URL}/privacidad" style="color:#777777;text-decoration:underline;">Privacidad</a>
      </p>
    </td></tr>

  </table>
  </td></tr>
</table>
</body>
</html>`
}

async function sendEmail(to: string, name: string, expiredOn: string): Promise<boolean> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL,
      to,
      subject: '☕ Gracias por el café — ¿te sirvió Bitácora Pro?',
      html: emailHtml(name, expiredOn),
    }),
  })
  if (!res.ok) console.error('Resend error', res.status, await res.text())
  return res.ok
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

serve(async (req) => {
  const url = new URL(req.url)

  const secret = req.headers.get('x-cron-secret') || url.searchParams.get('secret') || ''
  if (!CRON_SECRET || secret !== CRON_SECRET) return json({ error: 'No autorizado' }, 401)

  if (req.method === 'GET' && url.searchParams.get('preview')) {
    return new Response(emailHtml('Piloto', formatDate(new Date())), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  }
  if (req.method !== 'POST') return json({ error: 'POST requerido' }, 405)

  let body: { mode?: string; testEmail?: string } = {}
  try { body = await req.json() } catch { /* body vacío = dry-run */ }
  const mode = body.mode || 'dry-run'

  if (mode === 'test') {
    if (!body.testEmail) return json({ error: 'testEmail requerido' }, 400)
    const ok = await sendEmail(body.testEmail, 'Piloto', formatDate(new Date()))
    return json({ mode, sent: ok })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SVC_KEY)
  const now = new Date()

  const { data: passes, error } = await supabase
    .from('cafe_passes')
    .select('id, user_id, expires_at')
    .is('notified_at', null)
    .lte('expires_at', now.toISOString())
    .order('expires_at')
    .limit(200)
  if (error) return json({ error: error.message }, 500)

  const results: { id: number; action: string }[] = []

  for (const pass of passes || []) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name, email, plan, plan_expires_at, flow_subscription_status')
      .eq('id', pass.user_id)
      .maybeSingle()

    let skip: string | null = null
    const expiredAt = new Date(pass.expires_at)
    if (!profile) skip = 'sin_perfil'
    else if (!profile.email) skip = 'sin_email'
    else if (profile.plan === 'pro' && profile.plan_expires_at && new Date(profile.plan_expires_at) > now)
      skip = 'pro_extendido'   // compró otro café / mensual / anual: si fue otro café, su propia fila avisará al vencer
    else if (['active', 'trial'].includes(profile.flow_subscription_status || ''))
      skip = 'suscrito'
    else if (now.getTime() - expiredAt.getTime() > MAX_LATE_DAYS * 86400000)
      skip = 'demasiado_tarde'

    if (mode === 'dry-run') {
      results.push({ id: pass.id, action: skip ? `omitir:${skip}` : `enviar:${profile!.email}` })
      continue
    }

    if (!skip) {
      const ok = await sendEmail(profile!.email, profile!.full_name || 'Piloto', formatDate(expiredAt))
      if (!ok) { results.push({ id: pass.id, action: 'error_envio' }); continue }  // se reintenta mañana
    }

    await supabase.from('cafe_passes')
      .update({ notified_at: now.toISOString(), skipped_reason: skip })
      .eq('id', pass.id)
    results.push({ id: pass.id, action: skip ? `omitido:${skip}` : 'enviado' })
  }

  console.log(`cafe-expiry-email [${mode}]`, JSON.stringify(results))
  return json({ mode, processed: results.length, results })
})
