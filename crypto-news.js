/**
 * Free crypto news (RSS, no API key) → per-coin headline log with a simple
 * keyword sentiment score and a "severe" flag (hack, exploit, rug pull,
 * delisting, SEC action…). The bot uses it as a live entry filter and logs
 * it on trades, so its value can be measured going forward. RSS only holds
 * the latest headlines, so it can't be backtested over past years; the log
 * in DATA_DIR/crypto-news.json builds that history from now on.
 *
 *   await refreshNews()            fetch feeds, merge into the log (keeps 14 days)
 *   newsFor("PEPE", Date.now())    { count, score, severe, latest } over the last 24h
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { dataPath } from "./state.js";

const FILE = dataPath("crypto-news.json");
const KEEP_MS = 14 * 86_400_000;

export const FEEDS = {
  coindesk:      "https://www.coindesk.com/arc/outboundfeeds/rss/",
  cointelegraph: "https://cointelegraph.com/rss",
  decrypt:       "https://decrypt.co/feed",
  theblock:      "https://www.theblock.co/rss.xml",
  cryptoslate:   "https://cryptoslate.com/feed/",
};

// Ticker → patterns. Tickers that are ordinary words need crypto context.
export const COIN_PATTERNS = {
  DOGE:    /\b(dogecoin|\$?DOGE)\b/i,
  SHIB:    /\b(shiba inu|\$?SHIB)\b/i,
  PEPE:    /\b(\$?pepe|pepecoin)\b/i,
  BONK:    /\b\$?BONK\b/i,
  WIF:     /\b(dogwifhat|\$WIF)\b/i,
  TRUMP:   /\b(\$TRUMP|TRUMP (coin|token|memecoin)|official trump)\b/i,
  PUMP:    /\b(pump\.fun|\$PUMP)\b/i,
  PENGU:   /\b(pudgy penguins|\$?PENGU)\b/i,
  FLOKI:   /\b\$?FLOKI\b/i,
  ORDI:    /\b\$?ORDI\b/i,
  BOME:    /\b(book of meme|\$?BOME)\b/i,
  MEW:     /\b(cat in a dogs world|\$MEW)\b/i,
  MOODENG: /\b\$?MOODENG\b/i,
  ANIME:   /\b(\$ANIME|animecoin)\b/i,
  MEME:    /\b(meme ?coins?|memecoin market)\b/i,         // sector-wide headlines
};

const SEVERE = /\b(hack(ed)?|exploit(ed)?|drain(ed)?|rug ?pull(ed)?|delist(s|ed|ing)?|sec (charges|sues|lawsuit)|lawsuit|fraud|scam|ponzi|insolven\w*|bankrupt\w*|halt(s|ed)? withdrawals?)\b/i;
const POS = [/\b(surge[sd]?|soar(s|ed)?|rall(y|ies|ied)|jump(s|ed)?|climb(s|ed)?|gain(s|ed)?|rise[sn]?|rebound(s|ed)?|up \d+%|breakout|record high|all-time high|ath)\b/i, /\b(list(s|ed|ing) on|launch(es|ed)?|partnership|integrat(es|ed|ion)|etf (filing|approval)|approv(es|ed|al)|whales? (buy|accumulat))/i];
const NEG = [/\b(plunge[sd]?|crash(es|ed)?|tumble[sd]?|slump(s|ed)?|sink(s)?|dump(s|ed)?|fall(s|en)?|drop(s|ped)?|slide[sd]?|down \d+%|sell-?off|liquidat\w*)\b/i, /\b(warning|probe|investigat\w*|ban(s|ned)?|outflows?)\b/i];

const strip = s => String(s || "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ").trim();
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i")); return m ? strip(m[1]) : ""; };

/** Score a headline: { coins, score (−2..+2), severe }. */
export function scoreHeadline(text) {
  const coins = Object.entries(COIN_PATTERNS).filter(([, re]) => re.test(text)).map(([c]) => c);
  const severe = SEVERE.test(text);
  const score = POS.filter(r => r.test(text)).length - NEG.filter(r => r.test(text)).length - (severe ? 2 : 0);
  return { coins, score: Math.max(-2, Math.min(2, score)), severe };
}

function load() {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { items: [] }; } catch { return { items: [] }; }
}

/** Fetch every feed and merge new coin-related headlines into the log. */
export async function refreshNews({ log = () => {} } = {}) {
  const db = load();
  const seen = new Set(db.items.map(i => i.link || i.title));
  let added = 0;
  for (const [source, url] of Object.entries(FEEDS)) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (trading-bot news reader)" }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
      if (!res.ok) { log(`[News] ${source}: HTTP ${res.status}`); continue; }
      const xml = await res.text();
      for (const block of xml.split(/<item[\s>]/i).slice(1)) {
        const title = tag(block, "title"), link = tag(block, "link"), desc = tag(block, "description");
        const time = Date.parse(tag(block, "pubDate")) || Date.now();
        if (!title || seen.has(link || title)) continue;
        const s = scoreHeadline(`${title}. ${desc.slice(0, 400)}`);
        if (!s.coins.length) continue;
        db.items.push({ time, source, title, link, ...s });
        seen.add(link || title); added++;
      }
    } catch (e) { log(`[News] ${source}: ${e.message}`); }
  }
  const cutoff = Date.now() - KEEP_MS;
  db.items = db.items.filter(i => i.time >= cutoff).sort((a, b) => b.time - a.time);
  db.updatedAt = new Date().toISOString();
  writeFileSync(FILE, JSON.stringify(db, null, 1));
  return { added, total: db.items.length };
}

/** News for a coin (ticker, or "DOGE/USD") over the last `hours`, incl. sector-wide meme headlines. */
export function newsFor(symbol, now = Date.now(), hours = 24) {
  const coin = String(symbol).split("/")[0].toUpperCase();
  const items = load().items.filter(i => i.time >= now - hours * 3_600_000 && i.time <= now && (i.coins.includes(coin) || i.coins.includes("MEME")));
  const own = items.filter(i => i.coins.includes(coin));
  return {
    count: items.length,
    score: items.reduce((a, i) => a + i.score, 0),
    severe: own.some(i => i.severe),                 // severe flags only count for the coin itself
    latest: own[0]?.title || null,
  };
}
