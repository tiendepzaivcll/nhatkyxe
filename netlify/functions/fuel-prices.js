// Netlify Function: /.netlify/functions/fuel-prices (mapped via /api/fuel-prices)
exports.handler = async function () {
  try {
    const resp = await fetch('https://webgia.com/gia-xang-dau/petrolimex/', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const html = await resp.text();
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300'
      },
      body: JSON.stringify({ ok: resp.ok, html })
    };
  } catch (e) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ ok: false, error: e.message })
    };
  }
};
