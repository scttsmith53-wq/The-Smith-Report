/* Freshness rules for The Smith Report market strip.
   A figure older than 45 days is omitted. Monthly prints use the last day of
   their reference month. The same helpers run in the browser and in market-feed. */
(function (root) {
  'use strict';

  var STALE_AFTER_DAYS = 45;
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var NAHB_RE = /builder confidence in the market for newly built single-family homes\s+(rose|fell|dropped|declined|increased|gained|slipped|climbed|dipped|edged up|edged down|held steady|held|was unchanged|remained unchanged|unchanged)\s+(?:((?:one|two|three|four|five|six|seven|eight|nine|ten|\d+(?:\.\d+)?))\s+points?\s+)?(?:to|at)\s+(\d{1,3})\s+in\s+(January|February|March|April|May|June|July|August|September|October|November|December)/i;

  function atUtc(now) {
    var date = now instanceof Date ? now : new Date(now || Date.now());
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }

  function monthEnd(year, monthIndex) {
    return new Date(Date.UTC(year, monthIndex + 1, 0));
  }

  function parseCalendarDate(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    if (!match) return null;
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    var date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date;
  }

  function ageDays(date, now) {
    return (atUtc(now).getTime() - atUtc(date).getTime()) / 86400000;
  }

  function isOlderThan(date, now) {
    return ageDays(date, now) > STALE_AFTER_DAYS;
  }

  function namedMonthDate(note, now) {
    var match = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i.exec(String(note || ''));
    if (!match) return null;
    var index = MONTHS.findIndex(function (name) { return name.toLowerCase() === match[1].toLowerCase(); });
    if (index < 0) return null;
    var today = atUtc(now);
    var year = today.getUTCFullYear();
    if (index > today.getUTCMonth()) year -= 1;
    return monthEnd(year, index);
  }

  function isHousingStripMetric(rate) {
    return /pending sales|nahb|builder index/i.test(String(rate && rate.label || ''));
  }

  function referenceDate(rate, now) {
    return parseCalendarDate(rate && (rate.as_of || rate.asOf)) || (isHousingStripMetric(rate) ? namedMonthDate(rate && rate.note, now) : null);
  }

  function showStripRate(rate, now) {
    now = now || new Date();
    if (!rate || rate.value == null || rate.value === '') return false;
    if (rate.stale === true) return false;
    if (rate.as_of || rate.asOf || isHousingStripMetric(rate)) {
      var date = referenceDate(rate, now);
      if (!date || isOlderThan(date, now)) return false;
    }
    return true;
  }

  function formatLongMonth(date) {
    return date.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  }

  function formatAsOf(date) {
    return 'as of ' + date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }

  function periodLabel(rate, now) {
    var date = referenceDate(rate, now || new Date());
    return date ? formatLongMonth(date) : '';
  }

  function showDpa(dpa, now) {
    now = now || new Date();
    if (!dpa) return null;
    var value = dpa.display || dpa.value;
    if (!value) return null;
    if (dpa.stale === true) return null;
    var date = parseCalendarDate(dpa.as_of || dpa.asOf);
    if (!date || isOlderThan(date, now)) return null;
    return {
      value: value,
      change: dpa.change || '',
      asOfLabel: formatAsOf(date)
    };
  }

  function verbDir(verb) {
    var name = String(verb || '').toLowerCase();
    if (/^(fell|dropped|declined|slipped|dipped|edged down)$/.test(name)) return 'down';
    if (/^(rose|increased|gained|climbed|edged up)$/.test(name)) return 'up';
    return 'flat';
  }

  function visibleText(html) {
    return String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function pendingFromObservations(observations, now) {
    now = now || new Date();
    var rows = (observations || []).filter(function (row) {
      return row && parseCalendarDate(row.date) && Number.isFinite(Number(row.value));
    });
    if (rows.length < 2) return null;
    var latest = rows[rows.length - 1];
    var previous = rows[rows.length - 2];
    var period = parseCalendarDate(latest.date);
    var asOf = monthEnd(period.getUTCFullYear(), period.getUTCMonth());
    if (isOlderThan(asOf, now) || !Number(previous.value)) return null;
    var pct = (Number(latest.value) - Number(previous.value)) / Number(previous.value) * 100;
    var rounded = Math.round(pct * 10) / 10;
    if (Object.is(rounded, -0)) rounded = 0;
    return {
      label: 'Pending sales',
      value: (rounded > 0 ? '+' : '') + rounded.toFixed(1) + '%',
      note: formatLongMonth(asOf) + ', month over month',
      dir: rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat',
      as_of: asOf.toISOString().slice(0, 10),
      stale: false,
      source: 'Realtor.com pending listings via FRED'
    };
  }

  function nahbFromText(html, now) {
    now = now || new Date();
    var match = NAHB_RE.exec(visibleText(html));
    if (!match) return null;
    var value = Number(match[3]);
    if (!Number.isFinite(value) || value < 0 || value > 100) return null;
    var asOf = namedMonthDate(match[4], now);
    if (!asOf || isOlderThan(asOf, now)) return null;
    return {
      label: 'NAHB builder index',
      value: String(value),
      note: formatLongMonth(asOf) + ' reading',
      dir: verbDir(match[1]),
      as_of: asOf.toISOString().slice(0, 10),
      stale: false,
      source: 'NAHB/Wells Fargo Housing Market Index'
    };
  }

  var api = {
    STALE_AFTER_DAYS: STALE_AFTER_DAYS,
    isHousingStripMetric: isHousingStripMetric,
    showStripRate: showStripRate,
    showDpa: showDpa,
    periodLabel: periodLabel,
    pendingFromObservations: pendingFromObservations,
    nahbFromText: nahbFromText
  };
  root.SmithFreshness = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
