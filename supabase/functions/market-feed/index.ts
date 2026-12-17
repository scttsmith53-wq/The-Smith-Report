// market-feed v27 -- LIVE data for The Smith Report.
//   car                : CAR/ShowingTime stats — statewide (car_statewide_stats) + 64 counties (car_market_stats)
//                        ?area=statewide (default) | ?area=<county> | ?county=<county>; ?property_type= ?months=
//   quotes/treasury10y : Yahoo    news/celeb : publisher RSS (w/ images)
//   videos             : YouTube channel RSS (real thumbnails)
//   mortgage30/15      : FRED Freddie   programRates : FRED Optimal Blue
//   pending sales      : FRED PENLISCOUUS month-over-month. Omitted when the month is older than 45 days.
//   nahb               : current NAHB/Wells Fargo HMI. Omitted when the release month is older than 45 days.
//   dpa                : public.chfa_rates (parsed from the CHFA rate email). Carries as_of and stale; the page hides it when stale or older than 45 days.
import "./freshness.js";
const Fresh = (globalThis as any).SmithFreshness;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const UA = 'Mozilla/5.0 (compatible; SmithMarketDesk/1.0)';
const FRED_KEY = (Deno.env.get('FRED_API_KEY') || '').trim();
const SB_URL = (Deno.env.get('SUPABASE_URL') || '').trim();
const SB_KEY = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

const SNAPSHOT_RATES = [
  { label: '30-yr fixed', value: '6.55%', note: 'Freddie Mac', dir: 'up' },
  { label: '15-yr fixed', value: '5.79%', note: 'Freddie Mac', dir: 'up' },
];
const SYMBOLS: { s: string; label: string; yld?: boolean }[] = [
  { s: '^TNX', label: '10Y Treasury', yld: true },
  { s: 'ITB', label: 'Homebuilders (ITB)' }, { s: 'XHB', label: 'Homebuild (XHB)' },
  { s: 'DHI', label: 'D.R. Horton' }, { s: 'LEN', label: 'Lennar' }, { s: 'PHM', label: 'PulteGroup' },
  { s: 'Z', label: 'Zillow' }, { s: 'RDFN', label: 'Redfin' }, { s: 'OPEN', label: 'Opendoor' },
  { s: 'RKT', label: 'Rocket Cos' }, { s: 'UWMC', label: 'UWM' }, { s: 'SPY', label: 'S&P 500' },
];
const FEEDS = [
  { url: 'https://www.cnbc.com/id/10000115/device/rss/rss.html', source: 'CNBC' },
  { url: 'https://www.housingwire.com/feed/', source: 'HousingWire' },
  { url: 'https://www.inman.com/feed/', source: 'Inman' },
  { url: 'https://www.mortgagenewsdaily.com/rss/full', source: 'Mortgage News Daily' },
];
const CELEB = [
  { url: 'https://www.realtor.com/news/celebrity-real-estate/feed/', source: 'Realtor.com' },
  { url: 'https://robbreport.com/shelter/feed/', source: 'Robb Report' },
];
const OB = [
  { id: 'OBMMIC30YF', label: 'Conforming 30yr' }, { id: 'OBMMIFHA30YF', label: 'FHA 30yr' },
  { id: 'OBMMIVA30YF', label: 'VA 30yr' }, { id: 'OBMMIUSDA30YF', label: 'USDA 30yr' },
  { id: 'OBMMIJUMBO30YF', label: 'Jumbo 30yr' },
];
const VID_CHANNELS = [
  { handle: 'TomFerry', name: 'Tom Ferry', blurb: 'Agent scripts & sales coaching' },
  { handle: 'RickyCarruth', name: 'Ricky Carruth', blurb: 'One deal a week, no cold calling' },
  { handle: 'biggerpockets', name: 'BiggerPockets', blurb: 'Housing market breakdowns' },
  { handle: 'TheRamseyShow', name: 'The Ramsey Show', blurb: 'The money side, explained simply' },
  { handle: 'CNBC', name: 'CNBC', blurb: 'Markets & real estate, daily' },
];

interface Cache { at: number; data: unknown; }
const cache: Record<string, Cache> = {};
const TTL = 15 * 60 * 1000;
const fresh = (k: string) => { const c = cache[k]; return c && Date.now() - c.at < TTL ? c.data : null; };
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

async function oneQuote(sym: { s: string; label: string; yld?: boolean }) {
  try {
    const u = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym.s) + '?interval=1d&range=1d';
    const m = (await (await fetch(u, { headers: { 'User-Agent': UA } })).json())?.chart?.result?.[0]?.meta;
    if (!m) return null;
    let price = Number(m.regularMarketPrice); let prev = Number(m.chartPreviousClose ?? m.previousClose ?? price);
    if (!isFinite(price)) return null;
    const pct = prev ? ((price - prev) / prev) * 100 : 0;
    let display: string;
    if (sym.yld) { if (price > 20) { price /= 10; prev /= 10; } display = price.toFixed(2) + '%'; } else display = price.toFixed(2);
    return { symbol: sym.s.replace('^', ''), label: sym.label, value: display, change: (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', dir: pct >= 0 ? 'up' : 'down' };
  } catch { return null; }
}
async function quotes() { const hit = fresh('quotes'); if (hit) return hit; const res = (await Promise.all(SYMBOLS.map(oneQuote))).filter(Boolean); if (res.length) cache['quotes'] = { at: Date.now(), data: res }; return res; }

async function treasury10y() {
  const hit = fresh('tnx'); if (hit) return hit;
  try {
    const res = (await (await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5ETNX?interval=1wk&range=6mo', { headers: { 'User-Agent': UA } })).json())?.chart?.result?.[0];
    const ts: number[] = res?.timestamp ?? []; const closes: (number|null)[] = res?.indicators?.quote?.[0]?.close ?? [];
    const history: { label: string; rate: number }[] = []; let lm = -1;
    for (let i = 0; i < closes.length; i++) { let c = closes[i]; if (c == null || !isFinite(c)) continue; if (c > 20) c /= 10; const mo = new Date(ts[i]*1000).getUTCMonth(); history.push({ label: mo !== lm ? MON[mo] : '', rate: Number(c.toFixed(2)) }); lm = mo; }
    if (history.length < 2) return null;
    const f = history[0].rate, l = history[history.length-1].rate;
    const data = { current: l.toFixed(2) + '%', change_pts: (l-f>=0?'+':'') + (l-f).toFixed(2), history };
    cache['tnx'] = { at: Date.now(), data }; return data;
  } catch { return null; }
}

async function fredSeries(id: string) {
  if (!FRED_KEY) return null;
  try {
    const u = 'https://api.stlouisfed.org/fred/series/observations?series_id=' + id + '&api_key=' + FRED_KEY + '&file_type=json&sort_order=desc&limit=27';
    const j: any = await (await fetch(u)).json();
    const obs = (j?.observations ?? []).filter((o: any) => o.value && o.value !== '.').reverse();
    if (obs.length < 2) return null;
    const history: { label: string; rate: number }[] = []; let lm = -1;
    for (const o of obs) { const mo = new Date(o.date + 'T00:00:00Z').getUTCMonth(); history.push({ label: mo !== lm ? MON[mo] : '', rate: Number(Number(o.value).toFixed(2)) }); lm = mo; }
    return { current: history[history.length-1].rate.toFixed(2) + '%', history };
  } catch { return null; }
}
async function mortgages() {
  const hit = fresh('mortgages'); if (hit) return hit as any;
  const [m30, m15] = await Promise.all([fredSeries('MORTGAGE30US'), fredSeries('MORTGAGE15US')]);
  const data = { m30, m15 }; if (m30 || m15) cache['mortgages'] = { at: Date.now(), data }; return data;
}

async function oneOB(o: { id: string; label: string }) {
  if (!FRED_KEY) return null;
  try {
    const u = 'https://api.stlouisfed.org/fred/series/observations?series_id=' + o.id + '&api_key=' + FRED_KEY + '&file_type=json&sort_order=desc&limit=24';
    const j: any = await (await fetch(u)).json();
    const obs = (j?.observations ?? []).filter((v: any) => v.value && v.value !== '.');
    if (obs.length < 2) return null;
    const cur = Number(obs[0].value), prev = Number(obs[1].value);
    const spark = obs.slice(0, 22).reverse().map((v: any) => Number(Number(v.value).toFixed(3)));
    return { id: o.id, label: o.label, value: cur.toFixed(2) + '%', change: (cur - prev >= 0 ? '+' : '') + (cur - prev).toFixed(2), dir: cur - prev >= 0 ? 'up' : 'down', spark };
  } catch { return null; }
}
async function programRates() {
  const hit = fresh('program'); if (hit) return hit;
  const res = (await Promise.all(OB.map(oneOB))).filter(Boolean);
  if (res.length) cache['program'] = { at: Date.now(), data: res };
  return res;
}

// DPA rate: newest row of public.chfa_rates (written daily by the CHFA email parser).
// Returns { value:'6.875%', display:'~6.875%', as_of, stale:boolean, change:'+0.375'|null, dir } — no program name on purpose.
async function dpa() {
  const hit = fresh('dpa'); if (hit) return hit;
  if (!SB_URL || !SB_KEY) return null;
  try {
    const r = await fetch(SB_URL + '/rest/v1/chfa_rates?select=as_of,dpa_rate&order=as_of.desc&limit=2', { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY } });
    const rows: { as_of: string; dpa_rate: number }[] = await r.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    const cur = Number(rows[0].dpa_rate), prev = rows[1] ? Number(rows[1].dpa_rate) : NaN;
    const ageDays = (Date.now() - new Date(rows[0].as_of + 'T00:00:00Z').getTime()) / 86400000;
    // CHFA prices in eighths, so keep the third decimal when it is not zero: 6.875% stays 6.875%, 6.500 shows as 6.50%.
    const fmt = (n: number) => { const s = n.toFixed(3); return (s.endsWith('0') ? s.slice(0, -1) : s) + '%'; };
    const data = {
      value: fmt(cur), display: '~' + fmt(cur), as_of: rows[0].as_of, stale: ageDays > 5,
      change: isFinite(prev) ? ((cur - prev >= 0 ? '+' : '') + fmt(cur - prev).replace('%', '')) : null,
      dir: isFinite(prev) ? (cur - prev >= 0 ? 'up' : 'down') : 'flat',
    };
    cache['dpa'] = { at: Date.now(), data }; return data;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// CAR statistics (public.car_market_stats, filled daily by car-stats-sync).
// RULES: medians are never averaged or combined across counties. Metro totals
// only sum additive fields (closed sales, new listings, homes for sale).
// The response carries the data period so the UI says "August 2026 CAR data".
// ---------------------------------------------------------------------------
const CAR_SOURCE = 'Colorado Association of REALTORS®';
const METRO_COUNTIES = ['Adams County', 'Arapahoe County', 'Boulder County', 'Broomfield County', 'Clear Creek County', 'Denver County', 'Douglas County', 'Elbert County', 'Gilpin County', 'Jefferson County', 'Park County']; // DMAR 11-county Denver metro
const SEG_NAME: Record<string, string> = { SF: 'single_family', TC: 'townhome_condo' };
const SEG_CODE: Record<string, string> = { single_family: 'SF', townhome_condo: 'TC', sf: 'SF', tc: 'TC', condo: 'TC' };
const lastGoodCar: Record<string, unknown> = {};   // survives cache TTL; served if the DB read fails

function normCounty(s: string) {
  const t = s.trim().replace(/\s+county$/i, '');
  return t ? t.replace(/\b\w/g, (c) => c.toUpperCase()) + ' County' : '';
}
function periodLabel(month: string) { const d = new Date(month + 'T00:00:00Z'); return d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
function carMetrics(r: any) {
  return {
    closed_sales: r.closed_sales, closed_sales_yoy_pct: r.closed_sales_yoy == null ? null : Number(r.closed_sales_yoy),
    new_listings: r.new_listings, new_listings_yoy_pct: r.new_listings_yoy == null ? null : Number(r.new_listings_yoy),
    median_sale_price: r.median_price, median_sale_price_yoy_pct: r.median_price_yoy == null ? null : Number(r.median_price_yoy),
    homes_for_sale: r.homes_for_sale, homes_for_sale_yoy_pct: r.homes_for_sale_yoy == null ? null : Number(r.homes_for_sale_yoy),
  };
}
// Statewide rows carry extra CAR metrics beyond the county set.
function swMetrics(r: any) {
  const n = (v: any) => v == null ? null : Number(v);
  return {
    ...carMetrics(r),
    pending: r.pending, pending_yoy_pct: n(r.pending_yoy),
    average_sale_price: r.avg_price, average_sale_price_yoy_pct: n(r.avg_price_yoy),
    pct_of_list_price_received: n(r.pct_list_received), pct_of_list_price_received_yoy_pct: n(r.pct_list_received_yoy),
    days_on_market: r.days_on_market, days_on_market_yoy_pct: n(r.days_on_market_yoy),
    months_supply: n(r.months_supply), months_supply_yoy_pct: n(r.months_supply_yoy),
    affordability_index: r.affordability_index, affordability_index_yoy_pct: n(r.affordability_index_yoy),
  };
}
async function carStats(opts: { county?: string; area?: string; propertyType?: string; months: number }) {
  const seg = opts.propertyType ? (SEG_CODE[opts.propertyType.toLowerCase()] || null) : null;
  // ?area=statewide (default) | ?area=<county> | ?county=<county>
  const areaRaw = (opts.area || '').trim();
  const wantsStatewide = !opts.county && (!areaRaw || /^(statewide|colorado|state|co)$/i.test(areaRaw));
  const county = wantsStatewide ? null : normCounty(opts.county || areaRaw);
  const key = `car|${county || 'statewide'}|${seg || '*'}|${opts.months}`;
  const hit = fresh(key); if (hit) return hit;
  if (!SB_URL || !SB_KEY) return null;
  try {
    const h = { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY };
    const q = async (path: string) => { const r = await fetch(SB_URL + '/rest/v1/' + path, { headers: h }); if (!r.ok) throw new Error('car ' + r.status); return await r.json(); };
    const latestRows: any[] = await q('car_market_stats?select=month,current_as_of,fetched_at&order=month.desc&limit=1');
    if (!latestRows.length) return null;
    const month: string = latestRows[0].month;
    const segs = seg ? [seg] : ['SF', 'TC'];
    const focusCounty = county || 'Denver County';   // county history shown when a county is selected; Denver otherwise

    // latest period: all counties (or the requested one), both/selected segments
    const latest: any[] = await q(`car_market_stats?select=*&month=eq.${month}&area_type=eq.county&segment=in.(${segs.join(',')})${county ? `&area=eq.${encodeURIComponent(county)}` : ''}&order=area.asc`);
    const byCounty: Record<string, any> = {};
    for (const r of latest) {
      byCounty[r.area] ??= { county: r.area.replace(/ County$/, ''), area: r.area };
      byCounty[r.area][SEG_NAME[r.segment]] = carMetrics(r);
    }
    const counties = Object.values(byCounty);

    // county history for the focus county across the requested number of months
    const hist: any[] = await q(`car_market_stats?select=*&area=eq.${encodeURIComponent(focusCounty)}&segment=in.(${segs.join(',')})&order=month.desc&limit=${opts.months * segs.length}`);
    const byMonth: Record<string, any> = {};
    for (const r of hist) {
      byMonth[r.month] ??= { period: r.month.slice(0, 7), period_label: periodLabel(r.month) };
      byMonth[r.month][SEG_NAME[r.segment]] = carMetrics(r);
    }
    const county_history = Object.values(byMonth).sort((a: any, b: any) => a.period.localeCompare(b.period));

    // STATEWIDE: CAR's own statewide figures (public.car_statewide_stats, from the Monthly Indicators
    // Statewide Report). Never derived from county rows.
    const swRows: any[] = await q(`car_statewide_stats?select=*&segment=in.(${segs.join(',')})&order=month.desc&limit=${opts.months * segs.length}`);
    const swByMonth: Record<string, any> = {};
    for (const r of swRows) {
      swByMonth[r.month] ??= { period: r.month.slice(0, 7), period_label: periodLabel(r.month) };
      swByMonth[r.month][SEG_NAME[r.segment]] = swMetrics(r);
    }
    const statewide_history = Object.values(swByMonth).sort((a: any, b: any) => a.period.localeCompare(b.period));
    const swLatestMonth = swRows.length ? swRows[0].month : null;
    const statewide: any = swLatestMonth ? { area: 'Colorado Statewide', period: swLatestMonth.slice(0, 7), period_label: periodLabel(swLatestMonth), updated_at: swRows[0].current_as_of } : null;
    if (statewide) for (const r of swRows.filter((x) => x.month === swLatestMonth)) statewide[SEG_NAME[r.segment]] = swMetrics(r);

    // metro totals: ADDITIVE fields only. No median is computed here on purpose.
    // Always the full 11-county metro, even when ?county= narrows `latest` to one county.
    const metroRows: any[] = county
      ? await q(`car_market_stats?select=*&month=eq.${month}&area_type=eq.county&segment=in.(${segs.join(',')})&area=in.(${METRO_COUNTIES.map((c) => `"${c}"`).join(',')})&order=area.asc`)
      : latest.filter((r) => METRO_COUNTIES.includes(r.area));
    const metro_totals: Record<string, any> = {};
    for (const s of segs) {
      const rows = metroRows.filter((r) => r.segment === s);
      if (!rows.length) continue;
      metro_totals[SEG_NAME[s]] = {
        counties_included: rows.map((r) => r.area.replace(/ County$/, '')),
        closed_sales: rows.reduce((a, r) => a + (r.closed_sales || 0), 0),
        new_listings: rows.reduce((a, r) => a + (r.new_listings || 0), 0),
        homes_for_sale: rows.reduce((a, r) => a + (r.homes_for_sale || 0), 0),
        median_sale_price: null,
        note: 'Sums of additive fields only. Medians are county-specific and are not combined.',
      };
    }

    // selector list: Colorado Statewide, Denver County, then the other counties A-Z
    const allAreas: any[] = county
      ? await q(`car_market_stats?select=area&month=eq.${month}&area_type=eq.county&segment=eq.SF&order=area.asc`)
      : latest.filter((r) => r.segment === segs[0]);
    const countyNames = [...new Set(allAreas.map((r) => r.area as string))].sort();
    const areas = [
      { id: 'statewide', label: 'Colorado Statewide', type: 'statewide' },
      ...(countyNames.includes('Denver County') ? [{ id: 'Denver', label: 'Denver County', type: 'county' }] : []),
      ...countyNames.filter((c) => c !== 'Denver County').map((c) => ({ id: c.replace(/ County$/, ''), label: c, type: 'county' })),
    ];

    const focus = county
      ? { type: 'county', id: county.replace(/ County$/, ''), label: county }
      : { type: 'statewide', id: 'statewide', label: 'Colorado Statewide' };

    const data = {
      source: CAR_SOURCE, attribution: `Source: ${CAR_SOURCE}. MLS data; excludes FSBO and some new construction.`,
      latest_period: month.slice(0, 7), period_label: periodLabel(month), data_period_note: `${periodLabel(month)} CAR data`,
      updated_at: latestRows[0].current_as_of, fetched_at: latestRows[0].fetched_at,
      property_type: seg ? SEG_NAME[seg] : 'both',
      focus, focus_county: focusCounty.replace(/ County$/, ''),
      statewide, statewide_history,
      denver_county: byCounty['Denver County'] ?? null,
      counties, metro_totals,
      // `history` follows the focus: statewide by default, the county when ?county=/?area=<county> is set.
      history: county ? county_history : statewide_history,
      county_history,
      areas,
    };
    cache[key] = { at: Date.now(), data }; lastGoodCar[key] = data;
    return data;
  } catch (e) {
    console.error('carStats error:', e);
    return lastGoodCar[key] ?? null;   // keep serving the last verified record
  }
}

function clean(s: string) { return s.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, '').trim(); }
function extractImage(b: string): string {
  const m = b.match(/<media:content[^>]*medium="image"[^>]*url="([^"]+)"/i)
    || b.match(/<media:content[^>]*url="([^"]+)"[^>]*medium="image"/i)
    || b.match(/<media:content[^>]*type="image[^"]*"[^>]*url="([^"]+)"/i)
    || b.match(/<media:content[^>]*url="([^"]+)"[^>]*type="image/i)
    || b.match(/<media:thumbnail[^>]*url="([^"]+)"/i)
    || b.match(/<enclosure[^>]*type="image[^"]*"[^>]*url="([^"]+)"/i)
    || b.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i)
    || b.match(/<media:content[^>]*url="([^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i)
    || b.match(/<img[^>]+src="([^"]+)"/i);
  return m ? m[1].replace(/&amp;/g, '&').trim() : '';
}
async function oneFeed(f: { url: string; source: string }, limit: number) {
  try {
    const xml = await (await fetch(f.url, { headers: { 'User-Agent': UA } })).text();
    return xml.split(/<item[ >]/).slice(1).slice(0, limit).map((b) => {
      const title = clean((b.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
      let link = (b.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || ''; if (!link) link = (b.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
      const pub = ((b.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '').trim();
      return { headline: title, source: f.source, link: link.trim(), date: pub ? new Date(pub).toISOString() : '', image: extractImage(b) };
    }).filter((x) => x.headline && x.link);
  } catch { return []; }
}
async function gather(key: string, list: { url: string; source: string }[], per: number, cap: number) {
  const hit = fresh(key); if (hit) return hit;
  const all = (await Promise.all(list.map((f) => oneFeed(f, per)))).flat();
  const seen = new Set<string>(); const out: any[] = [];
  for (const it of all) { const k = it.headline.toLowerCase().slice(0, 50); if (seen.has(k)) continue; seen.add(k); out.push(it); }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const top = out.slice(0, cap); if (top.length) cache[key] = { at: Date.now(), data: top }; return top;
}

async function resolveChannelId(handle: string): Promise<string> {
  const ck = 'cid_' + handle; const hit = fresh(ck); if (hit) return hit as string;
  try {
    const html = await (await fetch('https://www.youtube.com/@' + handle, { headers: { 'User-Agent': UA } })).text();
    const m = html.match(/"channelId":"(UC[\w-]+)"/) || html.match(/channel_id=(UC[\w-]+)/) || html.match(/\/channel\/(UC[\w-]+)/);
    const id = m ? m[1] : '';
    if (id) cache[ck] = { at: Date.now(), data: id };
    return id;
  } catch { return ''; }
}
async function oneVideo(ch: { handle: string; name: string; blurb: string }) {
  try {
    const id = await resolveChannelId(ch.handle); if (!id) return null;
    const xml = await (await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + id, { headers: { 'User-Agent': UA } })).text();
    const entry = xml.split('<entry>')[1] || ''; if (!entry) return null;
    const vid = (entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1] || '';
    const title = clean((entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    let thumb = (entry.match(/<media:thumbnail url="([^"]+)"/) || [])[1] || '';
    if (!thumb && vid) thumb = 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg';
    const link = vid ? 'https://www.youtube.com/watch?v=' + vid : 'https://www.youtube.com/@' + ch.handle;
    return { channel: ch.name, blurb: ch.blurb, title, thumbnail: thumb, link };
  } catch { return null; }
}
async function videos() {
  const hit = fresh('videos'); if (hit) return hit;
  const res = (await Promise.all(VID_CHANNELS.map(oneVideo))).filter(Boolean);
  if (res.length) cache['videos'] = { at: Date.now(), data: res };
  return res;
}


async function fredObservations(id: string) {
  const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + encodeURIComponent(id), { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('fred ' + res.status);
  return (await res.text()).trim().split(/\r?\n/).slice(1).map((line) => {
    const [date, raw] = line.split(',');
    return { date, value: Number(raw) };
  }).filter((row) => row.date && Number.isFinite(row.value));
}
// Cache misses are undefined. A null entry means the figure was checked and is unavailable or older than 45 days.
function cachedValue(key: string) {
  const hit = cache[key];
  if (!hit || Date.now() - hit.at >= TTL) return undefined;
  return hit.data;
}
async function pendingSales() {
  const hit = cachedValue('pending');
  if (hit !== undefined) return hit;
  let row = null;
  try { row = Fresh.pendingFromObservations(await fredObservations('PENLISCOUUS')); }
  catch (error) { console.error('pending sales:', error); }
  cache['pending'] = { at: Date.now(), data: row };
  return row;
}
async function nahbIndex() {
  const hit = cachedValue('nahb');
  if (hit !== undefined) return hit;
  let row = null;
  try {
    const html = await (await fetch('https://www.nahb.org/news-and-economics/housing-economics/indices/housing-market-index', { headers: { 'User-Agent': UA } })).text();
    row = Fresh.nahbFromText(html);
  } catch (error) { console.error('nahb:', error); }
  cache['nahb'] = { at: Date.now(), data: row };
  return row;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const u = new URL(req.url);
  const carOpts = { county: u.searchParams.get('county') || undefined, area: u.searchParams.get('area') || undefined, propertyType: u.searchParams.get('property_type') || undefined, months: Math.min(Math.max(Number(u.searchParams.get('months') || 14), 1), 36) };
  const [q, n, c, t, mg, pr, vids, d, car, pending, nahb] = await Promise.all([quotes(), gather('news', FEEDS, 10, 10), gather('celeb', CELEB, 8, 8), treasury10y(), mortgages(), programRates(), videos(), dpa(), carStats(carOpts), pendingSales(), nahbIndex()]);
  const rates = SNAPSHOT_RATES.map((r) => {
    if (r.label === '30-yr fixed' && mg?.m30?.current) return { ...r, value: mg.m30.current, note: 'Freddie Mac (live)' };
    if (r.label === '15-yr fixed' && mg?.m15?.current) return { ...r, value: mg.m15.current, note: 'Freddie Mac (live)' };
    return r;
  });
  if (nahb && Fresh.showStripRate(nahb)) rates.push(nahb);
  if (pending && Fresh.showStripRate(pending)) rates.push(pending);
  return new Response(JSON.stringify({ ok: true, updated: new Date().toISOString(), rates, stocks: q, news: n, celeb: c, videos: vids, treasury10y: t, mortgage30: mg?.m30 ?? null, mortgage15: mg?.m15 ?? null, programRates: pr, dpa: d, car }), { headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } });
});
