// Pure functions behind news/market.json (used by build-news.js, testable alone).
// Picks the stories that could matter for stock prices, index levels or individual companies, and records why each was picked.
// Every rule is a plain word list, published in market.json and on the page. Only headlines are read, so a story is
// classified the same way on every day it is kept. It describes coverage; it is not advice.
"use strict";
const { tokens, STOP, GENERIC, baselineStats } = require("./signals");

const DAY = 864e5;
const dayStr = (t) => new Date(t).toISOString().slice(0, 10);

// ---------- rules
// Why a story might matter to prices. Each reason has up to four word lists:
//   terms  count by themselves ("earnings", "tariffs")
//   caps   the same, but only written in capitals ("IPO", "SEC", "Fed"), so "Defense Sec." or "fed up" do not count
//   cue    count when the headline names a company or index, or has a sign of company news ("shares", "bank", "$2 billion");
//          they are also common outside business ("sues", "steps down", "for sale")
//   weak   only add a label to a headline that is already kept: by a named company or index, or (for market-wide reasons) by another reason
// scope "market": can move whole indexes. scope "company": about one firm.
const CATALYSTS = [
  { id: "earnings", label: "Earnings & outlook", scope: "company",
    terms: ["earnings", "earnings report", "quarterly results", "quarterly", "q1", "q2", "q3", "q4", "1q", "2q", "3q", "4q", "9m", "half-year", "first-half", "full-year", "annual results", "revenue", "revenues", "profit", "profits", "net income", "guidance", "beats estimates", "beat estimates", "misses estimates", "missed estimates", "tops estimates", "topped estimates", "same-store sales", "profit warning", "earnings beat", "earnings miss", "raises forecast", "raises its forecast", "lifts forecast", "cuts forecast", "cuts its forecast", "lowers forecast", "forecast cut", "raises outlook", "lifts outlook", "cuts outlook", "lowers outlook", "outlook cut", "raises guidance", "cuts guidance"],
    caps: ["EPS"],
    cue: ["results"],
    weak: ["sales", "margin", "margins", "backlog", "bookings", "loss", "losses", "record quarter"] },
  { id: "rates", label: "Interest rates & central banks", scope: "market",
    terms: ["federal reserve", "central bank", "central banks", "monetary policy", "interest rate", "interest rates", "rate cut", "rate cuts", "rate-cut", "rate hike", "rate hikes", "rate-hike", "rate rise", "rate-rise", "rate decision", "rate bets", "rate expectations", "hawkish", "dovish", "powell", "lagarde", "bank of england", "bank of japan", "nationalbank", "treasuries", "treasurys", "treasury yields", "treasury futures", "bond yields", "yields", "10-year yield", "bond market", "bond markets", "bond rout", "gilt", "gilts", "bunds", "government bond", "government bonds", "us debt", "u.s. debt", "government debt", "long-dated", "haven demand", "quantitative tightening", "quantitative easing", "mortgage rate", "mortgage rates", "borrowing costs", "cheap money"],
    caps: ["Fed", "FOMC", "ECB", "BOE", "BOJ", "BoE", "BoJ", "PBOC", "PBoC", "SNB", "RBA", "RBI"] },
  { id: "economy", label: "Economic data", scope: "market",
    terms: ["inflation", "consumer prices", "producer prices", "jobs report", "jobs data", "payrolls", "nonfarm", "jobless claims", "unemployment", "labor market", "labour market", "economic growth", "recession", "retail sales", "consumer spending", "consumer confidence", "consumer sentiment", "industrial production", "factory orders", "housing starts", "home sales", "home prices", "housing market", "trade surplus", "trade deficit", "goods surplus", "economy", "economies", "economic", "economic data", "wages", "beige book", "stagflation", "productivity"],
    caps: ["CPI", "PPI", "PCE", "GDP", "PMI"] },
  { id: "policy", label: "Policy, politics & trade", scope: "market",
    terms: ["tariff", "tariffs", "trade deal", "trade war", "trade talks", "trade tensions", "trade truce", "sanctions", "export controls", "export curbs", "export ban", "chip curbs", "curbs", "embargo", "government shutdown", "budget", "fiscal", "stimulus", "tax cut", "tax cuts", "tax bill", "windfall tax", "windfall taxes", "debt ceiling", "subsidies", "executive order", "congress", "senate", "white house", "capitol hill", "lawmakers", "legislation", "election", "elections", "election results", "midterm", "midterms", "treasury secretary", "commerce department", "new borrowing"],
    weak: ["tax", "taxes", "restrictions", "policy", "borrow", "borrowing", "regulation"] },
  { id: "geopolitics", label: "Geopolitics & conflict", scope: "market",
    terms: ["war", "wars", "invasion", "missile", "missiles", "airstrike", "airstrikes", "air strike", "air strikes", "drone strike", "drone strikes", "ceasefire", "truce", "peace talks", "peace deal", "strait of hormuz", "hormuz", "red sea", "geopolitical", "coup"],
    weak: ["iran", "iranian", "russia", "russian", "ukraine", "ukrainian", "israel", "israeli", "gaza", "hamas", "hezbollah", "houthi", "houthis", "taiwan", "north korea", "middle east", "mideast", "military", "conflict", "strait", "tensions", "de-escalation", "spy", "espionage", "attack", "attacks", "strikes", "national security", "nato", "venezuela"] },
  { id: "commodities", label: "Oil, energy & commodities", scope: "market",
    terms: ["oil", "crude", "brent", "natural gas", "gas", "gas prices", "gas storage", "gasoline", "diesel", "petrol", "refinery", "refineries", "barrel", "barrels", "gold", "silver", "copper", "iron ore", "lithium", "nickel", "aluminum", "aluminium", "uranium", "wheat", "corn", "soybeans", "cocoa", "coffee prices", "commodities", "commodity", "metals", "energy prices", "power prices", "electricity prices"],
    caps: ["WTI", "OPEC", "OPEC+", "LNG", "TTF"],
    weak: ["pipeline", "energy", "steel", "mining", "miner", "miners"] },
  { id: "currencies", label: "Currencies & crypto", scope: "market",
    terms: ["dollar", "euro", "yen", "yuan", "renminbi", "sterling", "swiss franc", "krone", "kroner", "rupee", "currency", "currencies", "forex", "exchange rate", "exchange rates", "bitcoin", "ether", "ethereum", "crypto", "cryptocurrency", "cryptocurrencies", "stablecoin", "stablecoins", "tether", "tokenisation", "tokenization", "tokenized", "tokenised", "blockchain"],
    caps: ["FX"],
    weak: ["pound", "intervention", "peso", "lira"] },
  { id: "deals", label: "Deals, IPOs & listings", scope: "company",
    terms: ["merger", "mergers", "merges", "acquisition", "acquisitions", "takeover", "takeovers", "takeover bid", "buyout", "buyouts", "agrees to buy", "deal to buy", "go public", "goes public", "going public", "spin-off", "spinoff", "spins off", "divest", "divests", "divestiture", "delisting", "delisted", "delist", "minimum bid price", "index inclusion", "tender offer", "activist investor", "market debut", "trading debut", "stock market debut", "listings drought"],
    caps: ["IPO", "IPOs", "M&A"],
    cue: ["acquire", "acquires", "acquired", "acquiring", "listing", "listings", "for sale", "joint venture", "breakup", "break up", "spin off", "dropped from", "stake", "stakes", "bid for", "bids for", "bidding war", "deal spree", "stock offer", "cash offer", "all-stock", "take control"],
    weak: ["bid", "bids", "deal", "deals", "partnership", "partners with", "activist"] },
  { id: "legal", label: "Legal & regulatory", scope: "company",
    terms: ["antitrust", "class action", "competition authority", "european commission", "enforcement action", "regulatory", "money laundering", "laundering", "insider trading", "accounting fraud"],
    caps: ["SEC", "FTC", "DOJ", "CMA"],
    cue: ["lawsuit", "lawsuits", "sues", "sued", "suing", "settlement", "settles", "fined", "fines", "fine for", "penalty", "penalties", "probe", "probes", "investigation", "investigations", "investigating", "investigate", "subpoena", "indictment", "indicted", "fraud", "watchdog", "regulator", "regulators", "legal challenge", "justice department"],
    weak: ["court", "judge", "ruling", "verdict", "ban", "bans", "banned", "charged", "accused", "scandal", "scrutiny", "crisis", "affair"] },
  { id: "leadership", label: "Leadership & jobs", scope: "company",
    terms: ["chief executive", "chief financial officer", "chief operating officer", "layoffs", "layoff", "lay off", "lays off", "laid off", "laying off", "job cuts", "cut jobs", "cuts jobs", "cutting jobs", "headcount", "walkout", "hiring freeze", "leadership crisis"],
    caps: ["CEO", "CFO", "COO"],
    cue: ["steps down", "step down", "stepping down", "resigns", "resigned", "resignation", "ouster", "ousted", "oust", "ousts", "succession", "successor", "appoints", "appointed", "names new", "named ceo", "names ceo", "as ceo", "as chief executive", "new chief", "chairman", "chairwoman", "board chair", "exit", "departure", "on strike", "workers strike", "strike action"],
    weak: ["board", "chair", "hires", "replace", "replacing", "replacement", "union", "workers", "founder", "shake-up", "shakeup", "leadership"] },
  { id: "operations", label: "Products, approvals & disruptions", scope: "company",
    terms: ["outage", "outages", "recall", "recalls", "recalled", "shortage", "shortages", "cyberattack", "cyber attack", "data breach", "hacked", "ransomware", "production halt", "halts production", "end production", "ends production", "production cut", "production cuts", "cuts production", "stoppage", "stoppages", "regulatory approval", "clinical trial", "trial results", "topline results", "failed trial", "phase 3", "late-stage trial", "moratorium", "grounded"],
    caps: ["FDA"],
    cue: ["scraps", "scrapped", "invest", "invests", "investment", "plant closure", "closes plant"],
    weak: ["approval", "approved", "approves", "launch", "launches", "launched", "unveils", "unveiled", "release", "releases", "plant", "factory", "factories", "production", "output", "supply chain", "supply", "deliveries", "shipments", "contract", "contracts", "patent", "patents", "data center", "data centers", "capex", "expansion", "chips", "chip", "orders", "trial", "pipeline"] },
  { id: "capital", label: "Buybacks, debt & credit", scope: "company",
    terms: ["buyback", "buybacks", "share repurchase", "repurchase", "repurchases", "dividend", "dividends", "special dividend", "stock split", "share sale", "share sales", "share offering", "secondary offering", "convertible", "convertible bonds", "bond sale", "bond offering", "debt offering", "capital raise", "raises capital", "rights issue", "funding round", "bankruptcy", "bankrupt", "chapter 11", "insolvency", "insolvent", "credit rating", "credit ratings", "sovereign rating", "rating agency", "ratings agency", "s&p global ratings", "moody's", "fitch", "junk", "liquidity crisis", "creditors", "restructuring", "writedown", "write-down", "impairment", "margin call", "debt crisis"],
    cue: ["default", "defaults", "financing"],
    weak: ["debt", "loan", "loans", "bonds", "funding", "valuation", "capital", "liquidity", "cash", "refinancing"] },
  { id: "analyst", label: "Analyst views & ratings", scope: "company",
    terms: ["upgrade", "upgrades", "upgraded", "downgrade", "downgrades", "downgraded", "price target", "price targets", "initiates coverage", "overweight", "underweight", "outperform", "underperform", "buy rating", "sell rating", "hold rating", "rating downgrade", "rating upgrade", "strong buy", "strong sell"],
    weak: ["analyst", "analysts", "rating", "ratings", "target", "bull case", "bear case"] },
];
// Phrases that contain a rule word but mean something else; they are skipped
const NOT_REASONS = ["gold coast", "gold medal", "golden", "turf war", "culture war", "talent war", "console war", "star wars", "war room", "olive oil", "essential oil", "snake oil", "oil painting", "test results", "fell out", "fall out", "falls out", "shell company"];
// A reported price move. It counts only next to something that has a price: a named company or index, a market word, or a percentage.
const MOVES = {
  up: ["surge", "surges", "surged", "surging", "soar", "soars", "soared", "soaring", "jump", "jumps", "jumped", "jumping", "rally", "rallies", "rallied", "rallying", "gain", "gains", "gained", "gaining", "rise", "rises", "rose", "climb", "climbs", "climbed", "climbing", "rebound", "rebounds", "rebounded", "rebounding", "bounce", "bounces", "bounced", "recoup", "recoups", "record high", "record highs", "record close", "all-time high", "best week", "best day", "best month", "higher", "advance", "advances", "advanced", "pops", "popped", "spikes", "spiked", "strengthen", "strengthens", "doubles", "triples", "lifts", "boosts", "buoys", "buoyed"],
  down: ["plunge", "plunges", "plunged", "plunging", "tumble", "tumbles", "tumbled", "tumbling", "slump", "slumps", "slumped", "slumping", "slide", "slides", "slid", "sliding", "sink", "sinks", "sank", "sinking", "fall", "falls", "fell", "falling", "drop", "drops", "dropped", "dropping", "sell-off", "selloff", "rout", "crash", "crashes", "crashed", "worst week", "worst day", "worst month", "lower", "decline", "declines", "declined", "declining", "slip", "slips", "slipped", "dip", "dips", "dipped", "sheds", "shed", "wipes out", "wiped out", "dims", "retreat", "retreats", "retreated", "weaken", "weakens", "drags", "weighs on", "stumble", "stumbles", "meltdown", "unwind", "tank", "tanks", "tanked", "halves"],
};
const PRICE_WORDS = ["shares", "stock", "stocks", "equities", "index", "indexes", "indices", "futures", "market", "markets", "bonds", "treasuries", "treasurys", "yields", "oil", "crude", "gas", "gold", "silver", "copper", "bitcoin", "crypto", "dollar", "euro", "yen", "currency", "etf", "etfs", "market value"];
// Signs that a headline is about a company, used for the "cue" words
const CUE_WORDS = ["share", "shares", "stock", "stocks", "company", "companies", "firm", "firms", "inc", "corp", "corporation", "plc", "ltd", "llc", "group", "holdings", "bank", "banks", "lender", "lenders", "insurer", "maker", "makers", "giant", "retailer", "carmaker", "automaker", "chipmaker", "drugmaker", "airline", "miner", "brand", "startup", "investor", "investors", "shareholder", "shareholders", "board", "executive", "executives", "billion", "million", "trillion", "bn", "mn", "fund", "funds", "private equity", "pension"];
// Headlines that are not news about a company or market: call transcripts and slide decks, routine insider share trades,
// buying advice, personal finance letters.
const SKIP = {
  documents: "\\b(?:call|conference|remarks)\\b.{0,30}\\b(?:transcript|presentation)\\b|\\btranscript\\b|\\bslideshow\\b|\\b(?:fund|portfolio|strategy|etf|trust)\\b.{0,60}\\bcommentary\\b|\\bcommentary$|\\broundup: market talk\\b",
  filings: "\\b(?:buys|sells|sold|bought)\\s+(?:about\\s+)?[$€£][\\d.,]+\\s*[kmb]?\\s+(?:in|of|worth of)\\s+(?:[a-z.]{1,6}\\s+)?(?:class \\w+\\s+)?(?:common\\s+)?(?:stock|shares)\\b",
  advice: "^(?:should you|is it time|is now the time|prediction:|where will|could .{0,40} make you|\\d+ (?:magnificent|top|best|great|reasons|things|numbers|stocks|ways|dividend|growth|unstoppable)\\b|why i\\b|i\\b|i'm\\b|my\\b|how to\\b)|\\b(?:better buy|buy now|stocks? to buy|to buy before|to buy and hold|millionaire|retire|retirement|401\\(k\\)|social security|passive income|forever|your portfolio|your money|portfolio week|dividend harvesting)\\b|\\bmy (?:husband|wife|brother|sister|father|mother|son|daughter|family|parents|partner)\\b",
};
// Words that put a region in front of a generic market phrase: "Chinese tech stocks" is not the Nasdaq.
const REGION_BEFORE = new Set("chinese china's asian asia's european europe's japanese japan's indian india's korean kong british uk u.k. german danish french emerging global world swiss canadian australian brazilian mexican indonesian taiwanese saudi gulf".split(" "));
const NOT_TICKERS = new Set("AI CEO CFO COO US USA UK EU UN IPO ETF ETFS GDP CPI PPI PCE EPS FY ESG LNG AUM NAV PDF PFD REIT SPAC ADR FDA SEC FTC DOJ ECB BOE BOJ IMF OPEC NATO WTI LLC INC PLC AG SE SA NV LP II III IV VI TV PC EV EVS AR VR API GPU CPU".split(" "));

// ---------- matching
// curly quotes to plain ones; hyphens stay hyphens, but dashes become spaced so "Exit—Musk" is two words
const norm = (s) => String(s || "").replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑]/g, "-").replace(/\s*[‒-―]\s*/g, " - ").replace(/\s+/g, " ").trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alt = (list) => [...new Set(list)].sort((a, b) => b.length - a.length).map(esc).join("|");
// Whole words; a hyphen joins words, so "billion-dollar" does not contain "dollar". An apostrophe after a letter ("Nvidia's") is part of the word; a quote mark is not.
const wordRe = (list, flags) => (list.length ? new RegExp(`(?<![A-Za-z0-9&-])(?<![A-Za-z]')(?:${alt(list)})(?![A-Za-z0-9&-])`, flags) : null);
// Names: a single word must match its capitals exactly ("Meta", not "meta"); a phrase of several words may differ in case.
const nameRe = (list, ci) => (list.length ? new RegExp(`(?<![A-Za-z0-9&])(?:${alt(list)})(?![A-Za-z0-9&])`, ci ? "gi" : "g") : null);
const matches = (re, text) => (re ? [...text.matchAll(re)] : []);
const blankOut = (text, list) => list.reduce((t, m) => t.slice(0, m.index) + " ".repeat(m[0].length) + t.slice(m.index + m[0].length), text);

function compileRules(cfg) {
  const ents = [], excluded = [];
  const add = (key, kind, name, names, exclude) => {
    ents.push({ key, kind, name, cs: nameRe(names.filter((n) => !n.includes(" ")), false), ci: nameRe(names.filter((n) => n.includes(" ")), true) });
    excluded.push(...(exclude || []));
  };
  const byTicker = new Map();
  for (const c of (cfg && cfg.companies) || []) {
    add(c.ticker, "company", c.name, c.match || [c.name, ...(c.aliases || [])], c.exclude);
    [c.ticker, ...(c.also || [])].forEach((t) => byTicker.set(t, c.ticker));
  }
  for (const x of (cfg && cfg.indexes) || []) add(x.id, "index", x.name, x.aliases || [], x.exclude);
  const phrases = new Map(), caps = new Map(), put = (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v);
  for (const c of CATALYSTS) {
    for (const tier of ["terms", "cue", "weak"]) for (const t of c[tier] || []) put(phrases, t.toLowerCase(), { cat: c.id, tier });
    for (const t of c.caps || []) put(caps, t, { cat: c.id, tier: "terms" });
  }
  for (const t of NOT_REASONS) put(phrases, t, null);
  return {
    ents, byTicker, phrases, caps, scope: Object.fromEntries(CATALYSTS.map((c) => [c.id, c.scope])),
    excluded: nameRe(excluded, true), phraseRe: wordRe([...phrases.keys()], "g"), capsRe: wordRe([...caps.keys()], "g"),
    up: wordRe(MOVES.up, "g"), down: wordRe(MOVES.down, "g"), price: wordRe(PRICE_WORDS, "g"), cue: wordRe(CUE_WORDS, "g"),
    skip: { documents: new RegExp(SKIP.documents, "i"), filings: new RegExp(SKIP.filings, "i"), advice: new RegExp(SKIP.advice, "i") },
  };
}

// Tickers written out in a headline, as in "Siemens AG (SIEGY)" or "(NASDAQ: ABCD)", with the name in front of them
const TICKER_RE = /\((?:(?:NYSE|NASDAQ|Nasdaq|NYSEARCA|NYSE American|AMEX|OTC|OTCQX|OTCQB|TSX|LSE|CPH|XETRA|ASX|HKEX)\s*:\s*)?([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\)/g;
function tickersIn(title) {
  const out = [];
  for (const m of title.matchAll(TICKER_RE)) {
    if (NOT_TICKERS.has(m[1])) continue;
    const before = title.slice(0, m.index).trim().split(" "), label = [];
    for (let i = before.length - 1; i >= 0 && label.length < 5; i--) { const w = before[i]; if (/^[A-Z0-9]/.test(w) || /^(&|and|of|de)$/.test(w)) label.unshift(w); else break; }
    out.push({ t: m[1], label: label.join(" ").replace(/[:,;]$/, "") });
  }
  return out;
}

// Classify one headline. category: research | tech | business.
function classify(rawTitle, category, R) {
  const title = norm(rawTitle), res = { k: [], e: [], x: [], mv: null, why: [], keep: false, skip: null, scope: null };
  if (category === "research") return res;
  if (R.skip.documents.test(title)) { res.skip = "document"; return res; }
  if (R.skip.filings.test(title)) { res.skip = "filing"; return res; }
  if (R.skip.advice.test(title)) { res.skip = "advice"; return res; }
  // names first ("Apple Hospitality" is not Apple); their letters are then blanked so "Bank of America" is not read as a bank or "Euro Stoxx" as the euro
  const forNames = blankOut(title, matches(R.excluded, title));
  let masked = title;
  for (const e of R.ents) {
    const hits = matches(e.cs, forNames).concat(matches(e.ci, forNames)).filter((m) => {
      const prev = (forNames.slice(0, m.index).trim().split(" ").pop() || "").toLowerCase();
      return !(e.kind === "index" && REGION_BEFORE.has(prev) && !REGION_BEFORE.has(m[0].split(" ")[0].toLowerCase()));
    });
    if (hits.length) { res.e.push(e.key); masked = blankOut(masked, hits); }
  }
  for (const t of tickersIn(title)) { const k = R.byTicker.get(t.t); if (k) { if (!res.e.includes(k)) res.e.push(k); } else res.x.push(t); }
  const named = res.e.length > 0 || res.x.length > 0;
  // reasons: capitals-only words, then every other phrase, longest first, so "trial results" is not also earnings "results"
  const found = {}, note = (cat, tier, word) => { const f = (found[cat] = found[cat] || { terms: [], cue: [], weak: [] }); f[tier].push(word); };
  const capsHits = matches(R.capsRe, masked);
  capsHits.forEach((m) => R.caps.get(m[0]).forEach((v) => note(v.cat, v.tier, m[0])));
  const lower = blankOut(masked, capsHits).toLowerCase();
  for (const m of matches(R.phraseRe, lower)) for (const v of R.phrases.get(m[0]) || []) if (v) note(v.cat, v.tier, m[0]);
  const cue = named || matches(R.cue, lower).length > 0 || /[$€£¥]\s?\d|\d\s?%/.test(title);
  const active = {};
  for (const id of Object.keys(found)) {
    if (id === "analyst" && category === "tech" && !/\b(analyst|rating|price target|stock|shares)\b/i.test(lower)) continue; // in tech news "upgrade" is usually a device
    const f = found[id], base = f.terms.concat(cue ? f.cue : []);
    if (base.length) active[id] = { base, weak: f.weak };
  }
  // weak words: company ones need a named company or index; market-wide ones need another market-wide reason ("Iran" next to "oil")
  const marketBase = Object.keys(active).some((id) => R.scope[id] === "market");
  for (const id of Object.keys(found)) {
    if (active[id] || !found[id].weak.length) continue;
    if (R.scope[id] === "market" ? marketBase : named) active[id] = { base: [], weak: found[id].weak };
  }
  // move words inside a reason phrase are not moves: "dropped from an index", "rate rise"
  const textForMoves = blankOut(lower, matches(R.phraseRe, lower));
  const up = matches(R.up, textForMoves).length, down = matches(R.down, textForMoves).length;
  const priced = named || matches(R.price, lower).length > 0 || /\d(?:\.\d+)?\s?%/.test(title);
  if ((up || down) && priced) res.mv = up > down ? "up" : down > up ? "down" : "mixed";
  res.k = Object.keys(active).sort((a, b) => active[b].base.length - active[a].base.length || CATALYSTS.findIndex((c) => c.id === a) - CATALYSTS.findIndex((c) => c.id === b));
  if (res.mv) res.k.push("moves");
  const strongOrCue = Object.values(active).some((a) => a.base.length), marketWide = res.k.some((id) => R.scope[id] === "market");
  // Business press: any reason counts. Tech press: only with a named company or index and a real reason, so gadget launches stay out.
  res.keep = category === "business" ? res.k.length > 0 : named && (strongOrCue || marketWide || !!res.mv);
  const company = res.x.length > 0 || res.e.some((k) => R.ents.some((e) => e.key === k && e.kind === "company"));
  res.scope = !res.keep ? null : company ? "company" : named || marketWide ? "market" : "company";
  res.why = [...new Set(res.k.flatMap((id) => (active[id] ? active[id].base.concat(active[id].weak) : [])))].slice(0, 5);
  return res;
}

// ---------- the same story told by several outlets: headlines within three days that share at least three key words and
// about a third of all their key words. Words found in most market headlines do not count, so "central bank inflation" alone does not join two stories.
const GROUP_STOP = new Set("stock stocks shares market markets futures investors investor traders central bank banks rate rates price prices inflation economy wall street report data week year says".split(" "));
function groupStories(items, outletOf) {
  const sets = items.map((i) => new Set(tokens(norm(i.n)).filter((t) => t.low.length >= 4 && !STOP.has(t.low) && !GENERIC.has(t.low) && !GROUP_STOP.has(t.low)).map((t) => t.low)));
  const parent = items.map((_, i) => i), find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
    if (outletOf(items[a].s) === outletOf(items[b].s) || Math.abs(items[a].ts - items[b].ts) > 3 * DAY) continue;
    const A = sets[a], B = sets[b]; if (A.size < 3 || B.size < 3) continue;
    let inter = 0; for (const x of A) if (B.has(x)) inter++;
    if (inter >= 3 && inter / (A.size + B.size - inter) >= 0.3) parent[find(a)] = find(b);
  }
  const groups = new Map(); items.forEach((it, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)).push(it); });
  return [...groups.values()];
}

// ---------- the board
// items: archive entries {id, c, s, p, n (title), u (url)}; snippets: id -> short summary for stories still in the current feed
// sources: news/sources.json "sources"; cfg: its "market" block (tracked companies and indexes)
function buildMarket({ items, snippets, sources, cfg, now, days = 7, maxItems = 300 }) {
  const R = compileRules(cfg), srcById = new Map(sources.map((s) => [s.id, s]));
  const outletOf = (id) => (srcById.get(id) && srcById.get(id).outlet) || id;
  // History comparisons only use outlets read for the whole comparison period, so a newly added feed does not look like a surge
  const steady = (id) => { const s = srcById.get(id); return !!s && (!s.since || Date.parse(s.since) <= now - 28 * DAY); };
  const from = now - days * DAY, baseFrom = now - 28 * DAY, last = Math.floor(now / DAY);
  const seen = new Set(), pool = [];
  for (const it of items) {
    const ts = Date.parse(it.p); if (seen.has(it.id) || !Number.isFinite(ts) || ts < baseFrom || ts > now + DAY || it.c === "research") continue;
    seen.add(it.id); pool.push({ ...it, ts, cls: classify(it.n || "", it.c, R) });
  }
  const week = pool.filter((i) => i.ts >= from), relevant = week.filter((i) => i.cls.keep);
  // outlets per story
  const groups = groupStories(relevant, outletOf), groupOf = new Map();
  for (const g of groups) { const outlets = new Set(g.map((x) => outletOf(x.s))).size, gid = g.slice().sort((a, b) => b.ts - a.ts)[0].id; g.forEach((x) => groupOf.set(x.id, { gid, outlets })); }
  const outletsOf = (i) => (groupOf.get(i.id) || { outlets: 1 }).outlets;
  // a few headlines for a card: from different outlets and different stories, with a stated reason and wide coverage first, then newest
  // (sameStory: the list is one story group, so only the outlets need to differ)
  const pick = (list, n, sameStory) => {
    const out = [], used = new Set(), usedGroups = new Set();
    for (const i of list.slice().sort((a, b) => (b.cls.keep - a.cls.keep) || (outletsOf(b) - outletsOf(a)) || (b.ts - a.ts))) {
      const g = (groupOf.get(i.id) || {}).gid || i.id;
      if (used.has(outletOf(i.s)) || (!sameStory && usedGroups.has(g))) continue;
      used.add(outletOf(i.s)); usedGroups.add(g); out.push(i.id); if (out.length >= n) break;
    }
    return out;
  };
  const steadyPool = pool.filter((i) => steady(i.s)), steadyRecent = steadyPool.filter((i) => i.ts >= from), steadyBase = steadyPool.filter((i) => i.ts < from);
  const scale = steadyBase.length ? steadyRecent.length / steadyBase.length : 0;
  const ready = baselineStats(steadyPool, now).ready;
  const dayLabels = Array.from({ length: 14 }, (_, k) => dayStr((last - 13 + k) * DAY));
  const daily = (pred) => { const c = new Array(14).fill(0); for (const i of steadyPool) if (pred(i)) { const k = dayLabels.indexOf(dayStr(i.ts)); if (k >= 0) c[k]++; } return c; };
  const attention = (pred) => {
    const r = steadyRecent.filter(pred).length, b = steadyBase.filter(pred).length, expected = b * scale;
    return { base_per_week: Math.round((b / 3) * 10) / 10, ratio: ready ? Math.round(((r + 0.5) / (expected + 0.5)) * 10) / 10 : null };
  };
  const tally = (list) => { const k = {}; for (const i of list) for (const id of i.cls.k) if (id !== "moves") k[id] = (k[id] || 0) + 1; return Object.fromEntries(Object.entries(k).sort((a, b) => b[1] - a[1])); };
  const cfgOf = (kind, key) => ((kind === "company" ? (cfg.companies || []).find((c) => c.ticker === key) : (cfg.indexes || []).find((x) => x.id === key)) || {});
  const board = (kind) => R.ents.filter((e) => e.kind === kind).map((e) => {
    const mine = week.filter((i) => i.cls.e.includes(e.key)); if (!mine.length) return null;
    const row = cfgOf(kind, e.key);
    return {
      key: e.key, name: e.name, market: row.market || null, outlook: row.outlook || null,
      stories: mine.length, outlets: new Set(mine.map((i) => outletOf(i.s))).size, with_reason: mine.filter((i) => i.cls.keep).length,
      up: mine.filter((i) => i.cls.mv === "up").length, down: mine.filter((i) => i.cls.mv === "down").length,
      catalysts: tally(mine.filter((i) => i.cls.keep)), ...attention((i) => i.cls.e.includes(e.key)), daily: daily((i) => i.cls.e.includes(e.key)), top: pick(mine, 4),
    };
  }).filter(Boolean).sort((a, b) => b.with_reason - a.with_reason || b.stories - a.stories || b.outlets - a.outlets);
  // a company gets a card when at least two stories name it and at least one gives a reason; passing mentions are not enough
  const companies = board("company").filter((c) => c.stories >= 2 && c.with_reason >= 1), indexes = board("index");
  // reasons: share of all business and tech coverage, against the three weeks before
  const share = (list, id) => (list.length ? list.filter((i) => i.cls.keep && i.cls.k.includes(id)).length / list.length : 0);
  const catalysts = CATALYSTS.map((c) => ({ id: c.id, label: c.label, scope: c.scope })).concat([{ id: "moves", label: "Price moves", scope: "any" }]).map((c) => {
    const mine = relevant.filter((i) => i.cls.k.includes(c.id)), rs = share(steadyRecent, c.id), bs = share(steadyBase, c.id);
    const names = {}; mine.forEach((i) => i.cls.e.forEach((k) => (names[k] = (names[k] || 0) + 1)));
    return { ...c, stories: mine.length, outlets: new Set(mine.map((i) => outletOf(i.s))).size, change: ready && bs > 0 ? Math.round((rs / bs - 1) * 100) : null,
      names: Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k), daily: daily((i) => i.cls.keep && i.cls.k.includes(c.id)), top: pick(mine, 3) };
  }).filter((c) => c.stories > 0).sort((a, b) => b.stories - a.stories);
  // stories several outlets carried
  const top = groups.map((g) => ({ g, outlets: new Set(g.map((x) => outletOf(x.s))).size })).filter((x) => x.outlets >= 2)
    .sort((a, b) => b.outlets - a.outlets || Math.max(...b.g.map((x) => x.ts)) - Math.max(...a.g.map((x) => x.ts))).slice(0, 10)
    .map(({ g, outlets }) => { const s = g.slice().sort((a, b) => b.ts - a.ts); return { title: s[0].n, outlets, ids: pick(s, 5, true), k: [...new Set(s.flatMap((x) => x.cls.k))], e: [...new Set(s.flatMap((x) => x.cls.e))] }; });
  const list = relevant.slice().sort((a, b) => b.ts - a.ts).slice(0, maxItems);
  const wanted = new Set([...list.map((i) => i.id), ...companies.flatMap((c) => c.top), ...indexes.flatMap((c) => c.top), ...catalysts.flatMap((c) => c.top), ...top.flatMap((t) => t.ids)]);
  const refs = {};
  for (const i of week) if (wanted.has(i.id)) {
    const r = { t: i.n, u: i.u, s: i.s, p: i.p, c: i.c, sc: i.cls.scope || "company", k: i.cls.k, e: i.cls.e, why: i.cls.why, o: outletsOf(i) };
    if (i.cls.x.length) r.x = i.cls.x.map((x) => (x.label ? x.label + " (" + x.t + ")" : x.t));
    if (i.cls.mv) r.mv = i.cls.mv;
    if (snippets && snippets.get(i.id)) r.sm = snippets.get(i.id);
    refs[i.id] = r;
  }
  const usedSources = new Set(Object.values(refs).map((r) => r.s));
  return {
    as_of: dayStr(now), window_days: days, ready, days: dayLabels,
    totals: { stories: week.length, relevant: relevant.length, company: relevant.filter((i) => i.cls.scope === "company").length, market: relevant.filter((i) => i.cls.scope === "market").length, outlets: new Set(week.map((i) => outletOf(i.s))).size },
    companies, indexes, catalysts, top, items: list.map((i) => i.id), refs,
    names: Object.fromEntries(R.ents.map((e) => [e.key, e.name])),
    sources: Object.fromEntries([...usedSources].map((id) => [id, (srcById.get(id) || { name: id }).name])),
    rules: {
      catalysts: CATALYSTS.map((c) => ({ id: c.id, label: c.label, scope: c.scope, terms: (c.terms || []).concat(c.caps || []), cue: c.cue || [], weak: c.weak || [] })),
      not_reasons: NOT_REASONS, moves: MOVES, price_words: PRICE_WORDS, cue_words: CUE_WORDS, skip: SKIP,
      companies: (cfg.companies || []).map((c) => ({ key: c.ticker, name: c.name, aliases: c.match || c.aliases || [], market: c.market })),
      indexes: (cfg.indexes || []).map((x) => ({ key: x.id, name: x.name, aliases: x.aliases || [] })),
    },
    method: {
      reading: "Only headlines are read: the business and tech feeds this site already collects plus a few market feeds (research feeds are left out). A business headline is kept when it gives a reason that can move prices, from the word lists below, or reports a price move next to something that has a price. A tech headline is kept only when it also names a tracked company or index, so gadget launches stay out.",
      names: "Companies and indexes are matched by name from a fixed list, with tickers written in brackets as a fallback. Companies that are not on the list still appear in the headline list, but not on the company board.",
      attention: "\"Usual\" compares this week's share of coverage with the three weeks before, counting only outlets that were read for that whole period, so adding a feed does not look like a surge.",
      moves: "Up and down arrows repeat words in the headline (\"jumps\", \"slides\"). They are not price data and say nothing about what happens next.",
      limits: "Word lists miss things and sometimes misfire, and a story told in an unusual way can slip through. How much is written about something shows what outlets chose to cover, not what matters most. This is not investment advice.",
    },
  };
}

module.exports = { CATALYSTS, MOVES, SKIP, PRICE_WORDS, NOT_REASONS, compileRules, classify, tickersIn, groupStories, buildMarket, norm };
