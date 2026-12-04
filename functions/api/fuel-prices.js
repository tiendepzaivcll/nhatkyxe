// Cloudflare Pages Function: /api/fuel-prices
export async function onRequestGet() {
  try {
    const resp = await fetch('https://webgia.com/gia-xang-dau/petrolimex/', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const html = await resp.text();
    return new Response(JSON.stringify({ ok: resp.ok, html }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300'
      }
    });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}
