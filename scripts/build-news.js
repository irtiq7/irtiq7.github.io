// Builds the data behind ai_news.html:
//   news/latest.json          current items (summary, key terms, topics, reading time, outlet lean)
//   news/archive/YYYY-MM-DD.json   slim daily copy, used for trends (kept for 60 days)
//   news/trends.json          topic counts per published day, last 30 days
//   news/signals.json, news/forecasts.json, news/outlook.json   the Signals page (scripts/signals.js, scripts/indicators.js)
//   news/market.json          stories that could move stocks, indexes or companies (scripts/market.js)
// Source list, topic keywords, outlet lean ratings and the tracked companies and indexes live in news/sources.json.
// Source options: filter / exclude (regular expressions), limit, paywalled, articles: false (never fetch article pages),
// market: true (added for market news; left out of the idea, topic, tone and forecast signals so those keep a steady base),
// since (the day a market feed was added), outlet (sources from the same outlet count once when counting outlets).
// Run by a scheduled workflow, or locally: cd scripts && npm ci && node build-news.js
// Only a short extract is stored per article, never the full text; every item links to its source.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { XMLParser } = require("fast-xml-parser");
const { JSDOM, VirtualConsole } = require("jsdom");
const { Readability } = require("@mozilla/readability");

const ROOT = path.join(__dirname, "..");
const NEWS = process.env.NEWS_DIR || path.join(ROOT, "news");
const NOW = process.env.NEWS_NOW ? Date.parse(process.env.NEWS_NOW) : Date.now(); // overridable for tests
const signals = require("./signals");
const indicators = require("./indicators");
const market = require("./market");
const UA = "Mozilla/5.0 (compatible; irtiq7-news-builder; +https://irtiq7.github.io/ai_news.html)";
const DEFAULT_LIMIT = 20;          // items kept per source
const ARTICLE_FETCHES_PER_SOURCE = 20;
const ARCHIVE_DAYS = 60;
const TREND_DAYS = 30;
const SUMMARY_MAX = 420;

const sourcesFile = JSON.parse(fs.readFileSync(path.join(NEWS, "sources.json"), "utf8"));

// ---------- small helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 10);
const day = (d) => new Date(d).toISOString().slice(0, 10);
const STOP = new Set(("a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its just like me more most my new no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your says say said one two three year years first last may might much many get gets got make makes made use used using via per than still back even")
  .split(" "));

async function fetchText(url, ms = 15000, retried = false) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: "follow", headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/xml,application/rss+xml,text/xml;q=0.9,*/*;q=0.8" } });
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
    return await r.text();
  } catch (e) {
    if (!retried && (e.status === 429 || e.status === 503)) { clearTimeout(t); await sleep(4000); return fetchText(url, ms, true); }
    throw e;
  } finally { clearTimeout(t); }
}

// ---------- robots.txt (articles are only fetched where allowed)
const robotsCache = new Map();
async function allowedByRobots(url) {
  const u = new URL(url);
  if (!robotsCache.has(u.origin)) {
    robotsCache.set(u.origin, fetchText(u.origin + "/robots.txt", 8000).then(parseRobots).catch(() => []));
  }
  const rules = await robotsCache.get(u.origin);
  let best = { len: -1, allow: true };
  for (const r of rules) {
    if (!r.path) continue;
    const re = new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(u.pathname + u.search) && r.path.length > best.len) best = { len: r.path.length, allow: r.allow };
  }
  return best.allow;
}
function parseRobots(txt) {
  const rules = []; let agents = [], inRules = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { if (inRules) { agents = []; inRules = false; } agents.push(v.toLowerCase()); }
    else if (k === "allow" || k === "disallow") {
      inRules = true;
      if (agents.includes("*")) rules.push({ allow: k === "allow", path: v });
    }
  }
  return rules;
}

// ---------- feed parsing
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", processEntities: false, trimValues: true });
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const txt = (x) => (x == null ? "" : typeof x === "object" ? (x["#text"] ?? "") + "" : x + "");

function decodeEntities(s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", eacute: "é", egrave: "è", ecirc: "ê", aacute: "á", agrave: "à", acirc: "â", auml: "ä", ouml: "ö", uuml: "ü", oacute: "ó", iacute: "í", uacute: "ú", ntilde: "ñ", ccedil: "ç", Eacute: "É", copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", deg: "°", times: "×", middot: "·", bull: "•", laquo: "«", raquo: "»", rarr: "→", larr: "←" };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; }
    return named[e.toLowerCase()] ?? m;
  });
}
function stripHtml(html) {
  const once = (h) => String(h || "")
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|blockquote)>/gi, "\n")
    .replace(/<\/?(a|b|i|em|strong|span|small|sup|sub|code|u|mark|abbr|cite)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ");
  // Some feeds entity-escape their HTML, so decode once, strip tags, decode again.
  return decodeEntities(once(decodeEntities(String(html || ""))))
    .replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
function firstImg(html) {
  const m = /<img[^>]+src=["']([^"']+)["']/i.exec(String(html || ""));
  return m ? m[1] : "";
}
function parseFeed(xml) {
  const doc = parser.parse(xml);
  let raw = [];
  if (doc.rss) raw = arr(doc.rss.channel?.item);
  else if (doc.feed) raw = arr(doc.feed.entry);
  else if (doc["rdf:RDF"]) raw = arr(doc["rdf:RDF"].item);
  return raw.map((it) => {
    let link = "";
    if (typeof it.link === "string") link = it.link;
    else if (it.link) {
      const ls = arr(it.link);
      const alt = ls.find((l) => !l["@_rel"] || l["@_rel"] === "alternate") || ls[0];
      link = alt?.["@_href"] || txt(alt);
    }
    link = decodeEntities(link);
    const html = txt(it["content:encoded"]) || txt(it.content) || txt(it.description) || txt(it.summary) || "";
    let image = it["media:thumbnail"]?.["@_url"] || arr(it["media:content"]).map((m) => m?.["@_url"]).find(Boolean) || "";
    const enc = arr(it.enclosure).find((e) => /image/.test(e?.["@_type"] || ""));
    image = image || enc?.["@_url"] || firstImg(html);
    return {
      title: stripHtml(txt(it.title)).replace(/\s+/g, " "),
      url: link.trim(),
      date: txt(it.pubDate) || txt(it.published) || txt(it.updated) || txt(it["dc:date"]),
      html,
      image: typeof image === "string" ? image : "",
    };
  }).filter((i) => i.title && /^https?:\/\//.test(i.url));
}

// ---------- text analysis
function cleanBlurb(t) {
  return t
    .replace(/^arXiv:\S+\s+Announce Type:\s*\S+\s*/i, "").replace(/^Abstract:\s*/i, "")
    .replace(/The post .{1,200}? appeared first on .{1,80}?\.?$/i, "")
    .replace(/\s*(\[…\]|\[\.\.\.\]|…|Read more.*|Continue reading.*)$/i, "")
    .replace(/\s+/g, " ").trim();
}
const titleLike = (s) => { const w = s.split(/\s+/); return w.length > 4 && w.filter((x) => /^[A-Z0-9“"(]/.test(x)).length / w.length > 0.6; };
function sentences(t) {
  return t.replace(/\n+/g, " ").split(/(?<=[.!?])["”’)]?\s+(?=["“‘(]?[A-Z0-9])/).map((s) => s.trim()).filter((s) => s.length >= 25 && s.length <= 320 && !/^(Image|Photo|Credit|Subscribe|Sign up|Follow us|Copyright|Advertisement|Interactive Explainer)/i.test(s) && !titleLike(s));
}
const words = (t) => (t.toLowerCase().match(/[a-z][a-z0-9'-]{2,}/g) || []).filter((w) => !STOP.has(w));
function summarize(text, title) {
  const sents = sentences(text);
  if (!sents.length) return text.length > SUMMARY_MAX ? text.slice(0, SUMMARY_MAX).replace(/\s+\S*$/, "") + "…" : text;
  if (sents.length <= 3) return clip(sents.slice(0, 3).join(" "));
  const tf = new Map(); for (const w of words(text)) tf.set(w, (tf.get(w) || 0) + 1);
  const tw = new Set(words(title));
  const scored = sents.map((s, i) => {
    const ws = words(s); if (!ws.length) return { s, i, sc: 0 };
    const sc = ws.reduce((a, w) => a + (tf.get(w) || 0) + (tw.has(w) ? 3 : 0), 0) / Math.sqrt(ws.length);
    return { s, i, sc: sc * (i === 0 ? 1.5 : i < 4 ? 1.15 : 1) };
  });
  const top = scored.sort((a, b) => b.sc - a.sc).slice(0, 3).sort((a, b) => a.i - b.i).map((x) => x.s);
  return clip(top.join(" "));
}
function clip(s) {
  if (s.length <= SUMMARY_MAX) return s;
  const cut = s.slice(0, SUMMARY_MAX), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > 120 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
}
function topicsFor(category, text) {
  const t = " " + text.toLowerCase() + " ";
  const out = [];
  for (const [name, terms] of Object.entries(sourcesFile.topics[category] || {})) {
    if (terms.some((term) => new RegExp("(?<![a-z0-9])" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![a-z0-9])", "i").test(t))) out.push(name);
  }
  return out;
}

// ---------- article fetch (short extract only)
async function fetchArticle(url) {
  if (!(await allowedByRobots(url))) return null;
  const html = await fetchText(url, 15000);
  const dom = new JSDOM(html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, ""), { url, virtualConsole: new VirtualConsole() });
  const og = dom.window.document.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const art = new Readability(dom.window.document).parse();
  dom.window.close();
  return { text: art ? art.textContent.replace(/\s+/g, " ").trim() : "", image: og };
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// ---------- main
// ---------- short definitions from Wikipedia (CC BY-SA), cached in news/definitions.json
// A definition is accepted only when the page title matches the term, because redirects can land on a different idea ("world model" goes to "Mental model").
const WIKI_UA = "irtiq7-news-builder (https://irtiq7.github.io)";
const normTitle = (t) => String(t).replace(/\s*\(.*?\)\s*/g, " ").replace(/[^a-z0-9]+/gi, " ").trim().toLowerCase();
async function wikiJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": WIKI_UA, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
function twoSentences(t) {
  // split only where a sentence really ends: punctuation, whitespace, then a capital letter, digit or opening quote ("Character.ai" and "U.S." stay whole)
  const sents = String(t || "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/);
  let out = ""; for (const x of sents.slice(0, 2)) { if ((out + " " + x).trim().length > 360 && out) break; out = (out + " " + x).trim(); }
  return out.slice(0, 420);
}
async function lookupDefinition(label) {
  const want = normTitle(label);
  const fixStart = (d) => { // "Character.ai" arrives as "ai is a ...": put the lost start back, or drop the extract
    const ex = String(d.extract || "").trim(), first = ex.split(/\s+/)[0] || "";
    if (!/^[a-z]/.test(first)) return ex;
    return d.title.toLowerCase().endsWith(first.toLowerCase()) ? d.title.slice(0, d.title.length - first.length) + ex : "";
  };
  const accept = (d) => d && d.type === "standard" && normTitle(d.title) === want && fixStart(d) ? { text: twoSentences(fixStart(d)), title: d.title, url: (d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page) || "https://en.wikipedia.org/wiki/" + encodeURIComponent(d.title.replace(/ /g, "_")), source: "Wikipedia" } : null;
  try { const d = accept(await wikiJson("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(label.replace(/ /g, "_")))); if (d) return d; } catch (e) { /* try search */ }
  const hits = await wikiJson("https://en.wikipedia.org/w/api.php?action=opensearch&limit=3&format=json&search=" + encodeURIComponent(label));
  for (const title of (hits[1] || [])) {
    if (normTitle(title) !== want) continue;
    const d = accept(await wikiJson("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(title.replace(/ /g, "_")))); if (d) return d;
  }
  return null;
}
async function loadDefinitions(labels, file) {
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}, defs = new Map();
  for (const label of labels) {
    const key = label.toLowerCase(), hit = cache[key];
    if (hit && (hit.def || NOW - Date.parse(hit.checked) < 14 * 864e5)) { defs.set(key, hit.def); continue; }
    try { const def = await lookupDefinition(label); cache[key] = { checked: day(NOW), def }; defs.set(key, def); await sleep(300); }
    catch (e) { console.log(`no definition for "${label}": ${e.message}`); }
  }
  const sorted = Object.fromEntries(Object.keys(cache).sort().map((k) => [k, cache[k]]));
  fs.writeFileSync(file, JSON.stringify(sorted, null, 1) + "\n");
  return defs;
}

// Page furniture that leaks into extracts ("In Brief Posted: 9:30 AM PDT · October 18, 2026 Image Credits:...")
function tidySnippet(t) {
  return String(t || "").replace(/\b(?:In Brief\s*)?Posted:[^.]*?\b20\d\d\b\s*(?:Image Credits?:\s*\S+(?:\s+\S+)?\s*)?/gi, "").replace(/\bImage Credits?:\s*\S+(?:\s+\S+)?\s*/gi, "").replace(/\s+/g, " ").trim();
}

// ---------- economy, jobs and research indicators (public data, no keys)
const arxivUrl = (query, monday) => {
  const d = (x) => x.replace(/-/g, ""), sunday = indicators.addDays(monday, 6);
  return "https://export.arxiv.org/api/query?max_results=1&search_query=" + encodeURIComponent(`${query} AND submittedDate:[${d(monday)}0000 TO ${d(sunday)}2359]`);
};
async function loadIndicatorData(cacheFile) {
  const raw = new Map(), note = [];
  const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
  cache.arxiv = cache.arxiv || {};
  const fredCache = new Map();
  for (const spec of indicators.SPECS) {
    try {
      if (spec.source.kind === "fred") {
        if (!fredCache.has(spec.source.series)) fredCache.set(spec.source.series, indicators.parseFredCsv(await fetchText("https://fred.stlouisfed.org/graph/fredgraph.csv?id=" + spec.source.series, 30000)));
        raw.set(spec.id, fredCache.get(spec.source.series));
      } else if (spec.source.kind === "statbank") {
        const r = await fetch("https://api.statbank.dk/v1/data", { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": UA }, body: JSON.stringify({ table: spec.source.table, format: "CSV", lang: "en", variables: [{ code: "OMRÅDE", values: ["000"] }, { code: "SAESONFAK", values: ["9"] }, { code: "Tid", values: ["*"] }] }), signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        raw.set(spec.id, indicators.parseStatbank(await r.text()));
      } else if (spec.source.kind === "eurostat") {
        const j = JSON.parse(await fetchText(`https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/une_rt_m?geo=${spec.source.geo}&s_adj=SA&age=TOTAL&sex=T&unit=PC_ACT&sinceTimePeriod=1998-01&format=JSON&lang=EN`, 30000));
        raw.set(spec.id, indicators.parseEurostat(j));
      }
    } catch (e) { note.push(`${spec.id}: ${e.message}`); }
  }
  // arXiv: one count per complete week, newest first, politely spaced; cached so each run only adds what is missing
  const lastMonday = indicators.addDays(indicators.mondayOf(day(NOW)), -7), WEEKS = Number(process.env.ARXIV_WEEKS || 80), MAXREQ = Number(process.env.ARXIV_MAX || 30);
  let requests = 0, stop = false;
  for (const spec of indicators.SPECS.filter((x) => x.source.kind === "arxiv")) {
    const weeks = (cache.arxiv[spec.id] = cache.arxiv[spec.id] || {});
    for (let k = 0; k < WEEKS && !stop; k++) {
      const monday = indicators.addDays(lastMonday, -7 * k);
      if (weeks[monday] != null) continue;
      if (requests >= MAXREQ) { stop = true; break; }
      try {
        const xml = await fetchText(arxivUrl(spec.source.query, monday), 30000), m = /<opensearch:totalResults[^>]*>(\d+)</.exec(xml);
        if (!m) throw new Error("no count in reply"); weeks[monday] = Number(m[1]); requests++; await sleep(3300);
      } catch (e) { note.push(`${spec.id} ${monday}: ${e.message}`); stop = true; }
    }
    // the unbroken run of weeks ending at the newest complete week
    const series = []; for (let m = lastMonday; weeks[m] != null; m = indicators.addDays(m, -7)) series.unshift({ d: m, v: weeks[m] });
    raw.set(spec.id, series);
  }
  cache.updated = day(NOW);
  const ordered = { updated: cache.updated, arxiv: Object.fromEntries(Object.keys(cache.arxiv).sort().map((id) => [id, Object.fromEntries(Object.keys(cache.arxiv[id]).sort().map((w) => [w, cache.arxiv[id][w]]))])) };
  fs.writeFileSync(cacheFile, JSON.stringify(ordered) + "\n");
  if (note.length) console.log("indicators: " + note.slice(0, 6).join(" | "));
  return raw;
}

async function main() {
  const prevFile = path.join(NEWS, "latest.json");
  const prev = fs.existsSync(prevFile) ? JSON.parse(fs.readFileSync(prevFile, "utf8")) : null;
  const status = [];

  const perSource = await pool(sourcesFile.sources, 6, async (src) => {
    try {
      const xml = await fetchText(src.url);
      let entries = parseFeed(xml);
      if (src.filter) { const re = new RegExp(src.filter, "i"); entries = entries.filter((e) => re.test(e.title + " " + stripHtml(e.html))); }
      else if (!entries.length) throw new Error("no items");
      if (src.exclude) { const re = new RegExp(src.exclude, "i"); entries = entries.filter((e) => !re.test(e.title + " " + e.url)); }
      const now = Date.now();
      const items = entries.map((e) => ({ ...e, ts: Date.parse(e.date) })).map((e) => ({ ...e, ts: Number.isFinite(e.ts) && e.ts < now + 864e5 ? e.ts : now }))
        .sort((a, b) => b.ts - a.ts).slice(0, src.limit || DEFAULT_LIMIT);
      status.push(`ok     ${src.id} (${items.length})`);
      return { src, items };
    } catch (e) {
      status.push(`FAILED ${src.id}: ${e.message}`);
      return { src, items: null };
    }
  });

  // Build items, fetching a few article pages per source where the feed text is thin
  const built = [];
  for (const { src, items } of perSource) {
    if (!items) {
      // keep what we had for up to 7 days, so one bad run does not empty a source
      const keep = (prev?.items || []).filter((i) => i.sourceId === src.id && Date.now() - Date.parse(i.published) < 7 * 864e5);
      built.push(...keep);
      continue;
    }
    let fetched = 0;
    const prevById = new Map((prev?.items || []).map((i) => [i.id, i]));
    for (const e of items) {
      const id = sha(e.url);
      const old = prevById.get(id);
      if (old && old.sourceId === src.id) { built.push(old); continue; }       // already summarised
      let body = cleanBlurb(stripHtml(e.html)), image = e.image, fullText = body.split(/\s+/).length >= 250;
      if (!src.paywalled && src.articles !== false && body.length < 600 && fetched < ARTICLE_FETCHES_PER_SOURCE && !src.id.startsWith("arxiv")) {
        fetched++;
        try {
          const a = await fetchArticle(e.url);
          if (a && a.text.length > body.length) { body = cleanBlurb(a.text); fullText = true; }
          if (a && !image) image = a.image;
          await sleep(400);
        } catch { /* keep the feed text */ }
      }
      const wc = body.split(/\s+/).filter(Boolean).length;
      built.push({
        id, category: src.category, sourceId: src.id, title: e.title, url: e.url,
        published: new Date(e.ts).toISOString(),
        summary: (() => { const x = summarize(body, e.title); return x.length >= 40 ? x : ""; })(),
        readingMin: fullText ? Math.max(1, Math.round(wc / 220)) : null,
        image: /^https?:\/\//.test(image || "") ? image : "",
        _body: body,
      });
    }
  }

  // Key terms (tf-idf over this run) and topics
  const df = new Map(); const docs = built.map((i) => i._body ? new Set(words(i._body)) : new Set());
  docs.forEach((s) => s.forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  built.forEach((it, idx) => {
    if (it._body) {
      const tf = new Map(); for (const w of words(it._body + " " + it.title)) tf.set(w, (tf.get(w) || 0) + 1);
      it.keywords = [...tf.entries()].map(([w, c]) => [w, c * Math.log((built.length + 1) / ((df.get(w) || 0) + 1))]).filter(([w]) => w.length > 3)
        .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w);
      it.topics = topicsFor(it.category, it.title + " " + it.summary + " " + it._body.slice(0, 1500));
    }
    delete it._body;
    it.keywords = it.keywords || []; it.topics = it.topics || [];
  });

  const seen = new Set();
  const itemsOut = built.filter((i) => !seen.has(i.id) && seen.add(i.id)).sort((a, b) => (a.published < b.published ? 1 : -1));
  const failedAll = status.every((s) => s.startsWith("FAILED"));
  console.log(status.sort().join("\n"));
  if (failedAll) throw new Error("Every source failed; leaving existing files untouched.");

  const sources = Object.fromEntries(sourcesFile.sources.map((s) => [s.id, { name: s.name, category: s.category, paywalled: !!s.paywalled, lean: s.lean }]));
  const sameItems = prev && JSON.stringify(prev.items) === JSON.stringify(itemsOut) && JSON.stringify(prev.sources) === JSON.stringify(sources);
  const topicLists = Object.fromEntries(Object.entries(sourcesFile.topics).map(([c, t]) => [c, Object.keys(t)]));
  if (sameItems) console.log("unchanged news/latest.json");
  else {
    fs.writeFileSync(prevFile, JSON.stringify({ generated_at: new Date().toISOString(), scale: sourcesFile.scale, lean_note: sourcesFile.note, topics: topicLists, sources, items: itemsOut }) + "\n");
    console.log(`updated news/latest.json (${itemsOut.length} items)`);
  }

  // ---- Archive: only items not seen on an earlier day, with the terms used for the signals
  const archDir = path.join(NEWS, "archive");
  fs.mkdirSync(archDir, { recursive: true });
  const today = day(NOW);
  const written = (file, text, label) => {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) { fs.writeFileSync(file, text); console.log("updated " + label); }
  };
  const termLists = signals.pickTerms(itemsOut);
  itemsOut.forEach((i, k) => { i._w = termLists[k]; });
  const archFiles = fs.readdirSync(archDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f));
  const earlier = new Set();
  for (const f of archFiles) if (f !== today + ".json") for (const i of JSON.parse(fs.readFileSync(path.join(archDir, f), "utf8"))) earlier.add(i.id);
  const slim = itemsOut.filter((i) => !earlier.has(i.id)).map((i) => {
    const e = { id: i.id, c: i.category, s: i.sourceId, p: i.published, t: i.topics, w: i._w, n: i.title, u: i.url };
    if (i.category === "business") { const m = signals.moodScore(i.title + " " + i.summary); if (m != null) e.m = m; }
    return e;
  });
  written(path.join(archDir, today + ".json"), JSON.stringify(slim) + "\n", `news/archive/${today}.json`);
  for (const f of fs.readdirSync(archDir)) {
    const d = f.replace(".json", ""); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && NOW - Date.parse(d) > ARCHIVE_DAYS * 864e5) fs.unlinkSync(path.join(archDir, f));
  }
  const all = new Map();
  for (const f of fs.readdirSync(archDir).sort()) for (const i of JSON.parse(fs.readFileSync(path.join(archDir, f), "utf8"))) all.set(i.id, i);
  const arch = [...all.values()];
  arch.forEach((i) => { i.tw = signals.titleTerms(i.n || ""); }); // terms from headlines only, so steady words look steady
  // Feeds added for market news are left out of trends, ideas, topics, tone and forecasts, so adding them does not look like a surge
  // and the forecast record keeps the base its questions were written on. They are used by news/market.json.
  const marketOnly = new Set(sourcesFile.sources.filter((s) => s.market).map((s) => s.id));
  const core = arch.filter((i) => !marketOnly.has(i.s)), coreItems = itemsOut.filter((i) => !marketOnly.has(i.sourceId));
  const coreSourceCount = sourcesFile.sources.length - marketOnly.size;

  // ---- Topic trends (last 30 days, by published day)
  const days = Array.from({ length: TREND_DAYS }, (_, k) => day(NOW - (TREND_DAYS - 1 - k) * 864e5));
  const trends = { days, categories: {} };
  for (const cat of Object.keys(sourcesFile.topics)) {
    const counts = {};
    for (const i of core) {
      if (i.c !== cat) continue;
      const di = days.indexOf(day(i.p)); if (di < 0) continue;
      for (const t of i.t || []) (counts[t] = counts[t] || new Array(TREND_DAYS).fill(0))[di]++;
    }
    trends.categories[cat] = Object.fromEntries(Object.entries(counts).sort((a, b) => b[1].reduce((x, y) => x + y, 0) - a[1].reduce((x, y) => x + y, 0)).slice(0, 10));
  }
  written(path.join(NEWS, "trends.json"), JSON.stringify(trends) + "\n", "news/trends.json");

  // ---- Signals: emerging ideas, topic momentum, market mood, cross-outlet stories
  const baseline = signals.baselineStats(core, NOW);
  const emerging = baseline.ready ? signals.computeEmerging(core, NOW, { field: "tw", minRecent: 5, minRatio: 2.2, specific: true }) : [];
  const discussed = baseline.ready ? [] : signals.mostDiscussed(core, NOW, { field: "tw" });
  const mood = signals.computeMood(core, NOW);
  const scored = coreItems.filter((i) => i.category === "business" && NOW - Date.parse(i.published) < 7 * 864e5)
    .map((i) => ({ id: i.id, m: signals.moodScore(i.title + " " + i.summary) })).filter((x) => x.m != null);
  mood.up = scored.filter((x) => x.m > 0).sort((a, b) => b.m - a.m).slice(0, 3).map((x) => x.id);
  mood.down = scored.filter((x) => x.m < 0).sort((a, b) => a.m - b.m).slice(0, 3).map((x) => x.id);
  const agreement = signals.clusterStories(coreItems).map((g) => ({
    title: g[0].title, outlets: new Set(g.map((x) => x.sourceId)).size, items: g.map((x) => ({ id: x.id, source: x.sourceId, lean: (sourcesFile.sources.find((s) => s.id === x.sourceId) || { lean: { label: "Not rated" } }).lean.label })),
  }));
  // every story id the page may need to show, with its title, link, outlet and date
  const byId = new Map([...arch.map((i) => [i.id, { title: i.n, url: i.u, source: i.s, category: i.c, published: i.p }]), ...itemsOut.map((i) => [i.id, { summary: tidySnippet(i.summary).slice(0, 240), title: i.title, url: i.url, source: i.sourceId, category: i.category, published: i.published }])]);
  const wanted = new Set([...emerging.concat(discussed).flatMap((e) => e.examples), ...mood.up, ...mood.down, ...agreement.flatMap((a) => a.items.map((x) => x.id))]);
  const refs = Object.fromEntries([...wanted].filter((id) => byId.has(id)).map((id) => [id, byId.get(id)]));
  const signalsOut = {
    as_of: today, baseline, provisional: !baseline.ready,
    method: {
      emerging: "Needs about three weeks of history. A term is flagged when it appears in at least 5 stories from at least 3 outlets in the last 7 days and at least 1.8 times as often as in the 3 weeks before. Until then the page lists the most discussed two-word phrases instead. Stage: early = only research sources, spreading = research plus tech or business, mainstream = no research mentions.",
      momentum: "Stories per topic in the last 7 days compared with the average week in the 3 weeks before.",
      mood: "Share of upbeat vs worried words in business headlines (word lists are published). A reading of the words, not of the market.",
      agreement: "Headlines from different outlets that share most of their key words.",
    },
    sources: Object.fromEntries(sourcesFile.sources.map((x) => [x.id, { name: x.name, lean: x.lean.label }])), emerging, most_discussed: discussed, momentum: signals.computeMomentum(core, NOW), mood, agreement, refs,
  };
  written(path.join(NEWS, "signals.json"), JSON.stringify(signalsOut) + "\n", "news/signals.json");

  // ---- Market news: stories that could move stocks, indexes or companies, and why (all feeds, research excluded)
  const snippets = new Map(itemsOut.map((i) => [i.id, tidySnippet(i.summary).slice(0, 200)]).filter(([, s]) => s));
  const marketOut = market.buildMarket({ items: arch, snippets, sources: sourcesFile.sources, cfg: sourcesFile.market || {}, now: NOW });
  written(path.join(NEWS, "market.json"), JSON.stringify(marketOut) + "\n", "news/market.json");

  // ---- Forecast ledger: questions are written once and never edited; only outcomes are filled in later
  const fFile = path.join(NEWS, "forecasts.json");
  const ledger = fs.existsSync(fFile) ? JSON.parse(fs.readFileSync(fFile, "utf8")) : { model: signals.MODEL, forecasts: [] };
  signals.resolveForecasts(ledger.forecasts, core, NOW);
  // Research-only phrases are a small pool, so they qualify at 4 stories instead of 6
  const earlyPool = baseline.ready ? signals.computeEmerging(core, NOW, { field: "tw", minRecent: 4, minRatio: 2.2, specific: true }).filter((e) => e.stage === "early") : [];
  const candidates = baseline.ready ? emerging.concat(earlyPool.filter((e) => !emerging.some((x) => x.term === e.term))) : discussed;
  const wantQuestions = !ledger.forecasts.some((f) => f.model === signals.MODEL2 && NOW - Date.parse(f.made) < 7 * 864e5);
  let defs = new Map();
  if (wantQuestions) {
    // look up names only for the few candidates that can become questions
    const titlesOf = (term) => core.filter((i) => (i.tw || []).includes(term)).map((i) => i.n);
    const labels = candidates.slice(0, 14).map((e) => signals.labelFor(e.term, titlesOf(e.term)));
    defs = await loadDefinitions(labels, path.join(NEWS, "definitions.json"));
  }
  const ctx = { items: core, sourceCount: coreSourceCount, story: (id) => { const r = refs[id] || byId.get(id); return r ? { title: r.title, url: r.url, source: r.source, category: r.category, published: r.published, summary: r.summary || "" } : null; }, define: (label) => defs.get(label.toLowerCase()) || null };
  // story() needs every story that may be quoted, not only those already in refs
  ledger.forecasts.push(...signals.makeForecastsV2(candidates, ledger.forecasts, NOW, ctx, baseline.ready ? "emerging" : "most-discussed"));
  const indRaw = await loadIndicatorData(path.join(NEWS, "indicators.json")), getRaw = (spec) => indRaw.get(spec.id) || null;
  indicators.resolveIndicators(ledger.forecasts, getRaw, NOW);
  ledger.forecasts.push(...indicators.makeIndicatorForecasts(ledger.forecasts, getRaw, NOW));
  ledger.summary = signals.scoreboard(ledger.forecasts);
  ledger.note = "Questions are written once, with their evidence; only the result is added after the window closes. If a question is found to be worded misleadingly, only the wording is corrected, with the old text and the reason in a \"correction\" field; the probability and threshold are never changed. Scored with the Brier score against a 50% benchmark (0.25). The git history of this file is the audit trail.";
  ledger.methods = {
    "poisson-persistence-v1": "Used until 19 October 2026. Counted any word in the headline or summary and assumed this week's rate would fade slightly. It picked up ordinary words such as 'firm' and 'service', which are steady every week. Its questions are kept and scored.",
    "indicator-v1": "From 20 October 2026. Questions about real outcomes in the economy, jobs and research, settled from public data (FRED, Eurostat, arXiv). Each is first tested on the full history of its series. Where the method shows no skill over the long-run rate of the event, the probability is pulled back to that rate.",
    "burst-persistence-v2": "From 19 October 2026. Terms come from headlines only. A phrase counts as emerging only when it is used at least 2.2 times as often as in the previous three weeks, in at least 5 stories from at least 3 outlets (4 for research-only phrases). Probabilities are corrected using how often comparable phrases held their level in the weeks already collected. Phrases still confined to research sources get a different question: will they reach tech or business coverage?",
  };
  written(fFile, JSON.stringify(ledger, null, 1) + "\n", "news/forecasts.json");
  const outlook = indicators.buildOutlook(getRaw, ledger.forecasts);
  written(path.join(NEWS, "outlook.json"), JSON.stringify({ updated: day(NOW), items: outlook }) + "\n", "news/outlook.json");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
