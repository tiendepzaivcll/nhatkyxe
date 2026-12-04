// Vercel Serverless Function: /api/fuel-prices
module.exports = async (req, res) => {
  try {
    const resp = await fetch('https://webgia.com/gia-xang-dau/petrolimex/', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const html = await resp.text();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate');
    res.status(200).json({ ok: resp.ok, html });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
