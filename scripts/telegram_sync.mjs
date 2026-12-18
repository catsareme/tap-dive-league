#!/usr/bin/env node
// Reads MapTap and Krillion results posted in the group's Telegram chat (through the
// league's bot) and saves them to the shared Firestore scoreboard the website reads.
//
// Runs from .github/workflows/telegram-sync.yml every ~15 minutes.
// Needs the repository secret TELEGRAM_BOT_TOKEN. Nothing else is stored: each run reads the
// bot's waiting messages, saves any game results, then tells Telegram they were handled.
//
// Who is who: telegram-players.json maps Telegram user ids or first names to player ids.
// Unknown senders are listed in the run log so they can be added.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = "tap-n-dive-league";
const API_KEY = "AIzaSyBDhA2wzu00ho7qpAzXjvVar8THCmEx2U8"; // Firebase web key (public, same as index.html)
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const PLAYERS = ["alissa", "colton", "will", "tess", "sophie", "tyler"];
const KR_EPOCH = Date.UTC(2026, 6, 16); // Krillion #1 = 2026-07-16
const TZ = "America/Los_Angeles";

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, "0");
const ymdUTC = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const krDate = n => ymdUTC(new Date(KR_EPOCH + (n - 1) * 86400000));
export const krNumber = date => Math.round((Date.parse(date + "T00:00:00Z") - KR_EPOCH) / 86400000) + 1;
export function localDate(unixSeconds) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(unixSeconds * 1000));
  const g = t => p.find(x => x.type === t).value;
  return `${g("year")}-${g("month")}-${g("day")}`;
}
const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];

/* ---------- parsers (same rules as the website's paste box) ---------- */
const PTS = { OK: 100, DC: 85, R: 60, S: 30, TC: 15, P: 10, X: 0 };
const PTS_TIER = { 100: "OK", 85: "DC", 60: "R", 30: "S", 15: "TC", 10: "P", 0: "X" };
const EMOJI_TIER = { "\u{1FAE7}": "P", "\u{1F921}": "TC", "\u{1F41F}": "S", "\u{1F991}": "R", "\u{1F3EE}": "DC", "\u{1F31F}": "OK", "\u2B1B": "X", "\u2B1C": "X" };
const tierEmojis = line => Array.from(line).map(ch => EMOJI_TIER[ch]).filter(Boolean);

export function splitPaste(text) {
  const lines = String(text || "").split(/\r?\n/);
  const kr = [], mt = [], ct = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*["“”]?\s*the\s*catch/i.test(lines[i]) || (/^\s*round\s*\d*\s*$/i.test(lines[i]) && !ct.length)) {
      while (i < lines.length && !/maptap\.gg|krillion\s*#\s*\d+|final\s*score/i.test(lines[i])) { ct.push(lines[i]); i++; }
      continue;
    }
    if (/krillion\s*#\s*\d+/i.test(lines[i])) {
      kr.push(lines[i]); i++;
      let taken = 0;
      while (i < lines.length && taken < 2) {
        const L = lines[i];
        if (!L.trim()) { i++; continue; }
        if (/^\s*[\d,]+\s*(m|pts|points)?\s*$/i.test(L) || tierEmojis(L).length >= 3) { kr.push(L); i++; taken++; } else break;
      }
      continue;
    }
    mt.push(lines[i]); i++;
  }
  return { mtText: mt.join("\n"), krText: kr.join("\n"), catchText: ct.join("\n") };
}

export function parseMapTap(text, msgDate) {
  const out = {};
  if (!/maptap\.gg/i.test(text) || !/final\s*score/i.test(text)) return out;
  const fm = text.match(/final\s*score\s*:?\s*(\d{1,4})/i);
  if (fm) out.final = +fm[1];
  const dm = text.match(/maptap\.gg\s+([A-Za-z]+)\.?\s+(\d{1,2})/i);
  if (dm) {
    const mi = MONTHS.findIndex(m => m.startsWith(dm[1].toLowerCase().slice(0, 3)));
    if (mi >= 0) {
      const ref = new Date(msgDate + "T12:00:00Z");
      let y = ref.getUTCFullYear();
      let d = new Date(Date.UTC(y, mi, +dm[2]));
      if (d - ref > 2 * 86400000) d = new Date(Date.UTC(y - 1, mi, +dm[2]));
      out.date = ymdUTC(d);
    }
  }
  const rounds = [], places = [];
  for (const raw of text.split(/\r?\n/)) {
    const L = raw.trim();
    if (!L || /maptap\.gg/i.test(L) || /final\s*score/i.test(L) || /streak|^https?:/i.test(L)) continue;
    const nums = L.match(/\d{1,3}/g) || [];
    const letters = L.replace(/[^\p{L}\s,.'’()-]/gu, " ").replace(/\s+/g, " ").trim();
    if (nums.length >= 3 && !/[A-Za-z]{3,}/.test(L)) { for (const n of nums) if (+n <= 100) rounds.push(+n); continue; }
    const lead = L.match(/^(\d{1,3})\D/);
    if (lead && +lead[1] <= 100 && rounds.length < 5 && /\p{L}{2,}/u.test(letters)) rounds.push(+lead[1]);
    if (/\p{L}{2,}/u.test(letters)) places.push(letters.replace(/^[,.\s-]+|[,.\s-]+$/g, ""));
  }
  if (rounds.length >= 5) out.rounds = rounds.slice(0, 5);
  if (places.length === 5) out.places = places;
  return out;
}

export function parseKrillion(text) {
  const out = {};
  if (!text.trim()) return out;
  const hdr = text.match(/krillion\s*#\s*(\d{1,5})/i);
  if (hdr) { out.dive = +hdr[1]; out.date = krDate(out.dive); }
  let tiers = [];
  for (const line of text.split(/\r?\n/)) { const t = tierEmojis(line); if (t.length >= 3) tiers = tiers.concat(t); }
  if (tiers.length >= 7) out.tiers = tiers.slice(0, 7);
  for (const raw of text.split(/\r?\n/)) {
    const L = raw.replace(/krillion\s*#\s*\d+/i, "").trim();
    const m = L.match(/^(\d{1,3}(?:,\d{3})?)\s*(m|pts|points)?$/i);
    if (m) { let v = +m[1].replace(/,/g, ""); if ((m[2] || "").toLowerCase() === "m" || v > 700) v = v / 10; if (v <= 700) { out.score = Math.round(v); break; } }
  }
  if (out.tiers && out.score == null) out.score = out.tiers.reduce((a, c) => a + PTS[c], 0);
  return out;
}

export function parseCatch(text) {
  const lines = String(text || "").split(/\r?\n/).map(l => l.trim().replace(/^["“”]+|["“”]+$/g, "").trim()).filter(Boolean);
  const PTSRE = /^(\d{1,3})\s*\+?\s*(?:points?|pts)?\s*\+?$/i;
  const rounds = []; let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (/the\s*catch/i.test(L) && !cur) continue;
    let n = null, marker = false;
    const rm = L.match(/^round\s*(\d{1,2})?$/i), bm = L.match(/^[*•·\-–]\s*(\d{1,2})$/);
    if (rm) { marker = true; n = rm[1] ? +rm[1] : null; if (n == null && /^\d{1,2}$/.test(lines[i + 1] || "")) { n = +lines[i + 1]; i++; } }
    else if (bm) { marker = true; n = +bm[1]; }
    else if (/^\d$/.test(L) && +L === rounds.length + 1 && (!cur || cur.body.length >= 2)) { marker = true; n = +L; }
    if (marker) { cur = { n: n || rounds.length + 1, body: [] }; rounds.push(cur); continue; }
    if (cur) cur.body.push(L);
  }
  if (!rounds.length) return {};
  const out = { prompts: Array(7).fill(""), answers: Array(7).fill(""), points: Array(7).fill(null), tiers: Array(7).fill(null) };
  for (const r of rounds) {
    const k = r.n - 1; if (k < 0 || k > 6) continue;
    const body = r.body.filter(L => !/players?\s+chose\s+this|nobody\s+else|no\s+one\s+else/i.test(L));
    let pts = null, end = body.length;
    for (let j = body.length - 1; j >= 1; j--) { const m = body[j].match(PTSRE); if (m) { pts = +m[1]; end = j; break; } }
    out.prompts[k] = (body[0] || "").slice(0, 200);
    out.answers[k] = body.slice(1, end).join(" ").slice(0, 120);
    out.points[k] = pts;
    out.tiers[k] = pts != null && PTS_TIER[pts] ? PTS_TIER[pts] : null;
  }
  out.count = rounds.length;
  if (out.points.every(v => v != null)) out.score = out.points.reduce((a, v) => a + v, 0);
  return out;
}

/* Everything one message says: [{game, date, entry, shared}] */
export function readMessage(text, msgDate) {
  const { mtText, krText, catchText } = splitPaste(text);
  const found = [];
  const mt = parseMapTap(mtText, msgDate);
  if (mt.final != null && mt.final >= 0 && mt.final <= 1000) {
    const date = mt.date || msgDate;
    const shared = mt.places ? { places: mt.places } : null;
    found.push({ game: "maptap", date, dateFrom: mt.date ? "the MapTap date line" : "the message time", entry: { score: mt.final, rounds: mt.rounds || null }, shared });
  }
  const kr = parseKrillion(krText), ct = parseCatch(catchText);
  if (kr.score != null || ct.count) {
    const date = kr.date || msgDate;
    const tiers = ct.count && ct.tiers.some(Boolean) ? ct.tiers.map((t, i) => t || (kr.tiers ? kr.tiers[i] : null)) : (kr.tiers || null);
    const score = kr.score != null ? kr.score : ct.score;
    if (score != null && score >= 0 && score <= 700) {
      const entry = { score, tiers, dive: kr.dive || null };
      if (ct.count && ct.answers.some(Boolean)) entry.answers = ct.answers;
      const shared = ct.count && ct.prompts.filter(Boolean).length === 7 ? { prompts: ct.prompts } : null;
      found.push({ game: "krillion", date, dateFrom: kr.date ? `Krillion #${kr.dive}` : "the message time", entry, shared });
    }
  }
  return found;
}

/* ---------- date check ----------
   Each puzzle belongs to the day the share text names (MapTap's "December 17" line, Krillion's
   dive number). Results are only accepted for the day the message was sent or up to 2 days
   before it (late posters); anything else is skipped and logged rather than saved to the
   wrong day. A recap with no dive number is matched to the day whose saved questions it
   repeats, checking the message's day and the day before. */
export const addDaysStr = (date, n) => ymdUTC(new Date(Date.parse(date + "T00:00:00Z") + n * 86400000));
export function dateProblem(date, msgDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "no usable date";
  if (date > msgDate) return `it is for ${date}, after the day it was posted (${msgDate})`;
  if (date < addDaysStr(msgDate, -2)) return `it is for ${date}, more than 2 days before it was posted (${msgDate})`;
  return null;
}
const normQ = q => String(q || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function promptsMatch(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  let hits = 0;
  for (let i = 0; i < 7; i++) if (a[i] && b[i] && normQ(a[i]) === normQ(b[i])) hits++;
  return hits >= 5;   // allow small wording differences between sources
}

/* ---------- Firestore REST ---------- */
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
  return { stringValue: String(v) };
}
function fromValue(v) {
  if (!v) return null;
  if ("nullValue" in v) return null;
  if ("integerValue" in v) return +v.integerValue;
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("stringValue" in v) return v.stringValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  if ("mapValue" in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromValue(x)]));
  return null;
}
const docUrl = date => `${FS}/seasons/${date.slice(0, 4)}/days/${date}`;
export async function getDay(date, f = fetch) {
  const r = await f(`${docUrl(date)}?key=${API_KEY}`);
  if (r.status === 404) return {};
  if (!r.ok) throw new Error(`read ${date}: ${r.status} ${await r.text()}`);
  const j = await r.json();
  return fromValue({ mapValue: { fields: j.fields || {} } });
}
export async function patchDay(date, fields, f = fetch) {
  // fields: { "maptap.alissa": {...}, "kr": {...} } -> only those paths change
  const paths = Object.keys(fields);
  const nested = { date };
  for (const [path, val] of Object.entries(fields)) {
    const [a, b] = path.split(".");
    if (b) (nested[a] = nested[a] || {})[b] = val; else nested[a] = val;
  }
  const qs = ["date", ...paths].map(p => "updateMask.fieldPaths=" + encodeURIComponent(p)).join("&");
  const r = await f(`${docUrl(date)}?${qs}&key=${API_KEY}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: toValue(nested).mapValue.fields })
  });
  if (!r.ok) throw new Error(`write ${date}: ${r.status} ${await r.text()}`);
}

// the bot's own notes (which group to post in) live beside the score days so the
// existing database rules cover them; the website never reads this document
const BOT_DOC = `${FS}/seasons/meta/days/telegram`;
export async function getBotDoc(f = fetch) {
  const r = await f(`${BOT_DOC}?key=${API_KEY}`);
  if (r.status === 404) return {};
  if (!r.ok) throw new Error(`read bot settings: ${r.status}`);
  const j = await r.json();
  return fromValue({ mapValue: { fields: j.fields || {} } });
}
export async function setBotDoc(fields, f = fetch) {
  const qs = Object.keys(fields).map(p => "updateMask.fieldPaths=" + encodeURIComponent(p)).join("&");
  const r = await f(`${BOT_DOC}?${qs}&key=${API_KEY}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: toValue(fields).mapValue.fields }) });
  if (!r.ok) throw new Error(`write bot settings: ${r.status}`);
}

/* ---------- daily group messages ---------- */
const SITE = "https://catsareme.github.io/tap-dive-league/";
const NAMES = { alissa: "Alissa", colton: "Colton", will: "Will", tess: "Tess", sophie: "Sophie", tyler: "Tyler" };
export const REMIND_HOUR = 16; // 4 PM Pacific
export function localHour(unixSeconds) {
  return +new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date(unixSeconds * 1000));
}
export function missingFor(day) {
  const miss = g => PLAYERS.filter(p => !(day[g] && day[g][p] && typeof day[g][p].score === "number"));
  return { maptap: miss("maptap"), krillion: miss("krillion") };
}
// Decide what (if anything) to post for today; returns {text, flag} or null
export function dailyNotice(day, nowUnix) {
  const m = missingFor(day), notes = day.tg || {};
  if (!m.maptap.length && !m.krillion.length) {
    return notes.allIn ? null : { text: `All scores in! Check the website for the leaderboard!\n${SITE}`, flag: "allIn" };
  }
  if (localHour(nowUnix) >= REMIND_HOUR && !notes.reminded) {
    const lines = [];
    if (m.maptap.length) lines.push(`MapTap: ${m.maptap.map(p => NAMES[p]).join(", ")}`);
    if (m.krillion.length) lines.push(`Krillion: ${m.krillion.map(p => NAMES[p]).join(", ")}`);
    return { text: `Still waiting on today's scores\n${lines.join("\n")}\nPost your results here or add them at ${SITE}`, flag: "reminded" };
  }
  return null;
}

/* ---------- who sent it ---------- */
export function playerFor(from, map) {
  if (!from) return null;
  const byId = (map && map.byUserId) || {}, byName = (map && map.byName) || {};
  if (byId[String(from.id)]) return byId[String(from.id)];
  const names = [from.username, [from.first_name, from.last_name].filter(Boolean).join(" "), from.first_name].filter(Boolean);
  for (const n of names) {
    const k = n.toLowerCase().trim();
    for (const [name, pid] of Object.entries(byName)) if (name.toLowerCase() === k) return pid;
  }
  const first = (from.first_name || "").toLowerCase().trim().split(/\s+/)[0];
  return PLAYERS.includes(first) ? first : null;
}

/* ---------- one message -> saved scores ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export async function saveFromMessage(msg, map, f = fetch, log = console.log) {
  const text = msg.text || msg.caption || "";
  if (!text) return [];
  const msgDate = localDate(msg.date);
  const found = readMessage(text, msgDate);
  if (!found.length) return [];
  const pid = playerFor(msg.from, map);
  if (!pid) { log(`Unknown sender for a game result: id=${msg.from && msg.from.id} name="${[msg.from && msg.from.first_name, msg.from && msg.from.last_name].filter(Boolean).join(" ")}" username=${msg.from && msg.from.username || "-"} — add them to telegram-players.json`); return []; }
  const saved = [];
  for (const item of found) {
    // a recap without a dive number: use the day whose questions it repeats
    if (item.game === "krillion" && item.dateFrom === "the message time" && item.shared) {
      let todayQs = null;
      for (const d of [msgDate, addDaysStr(msgDate, -1)]) {
        const dd = await getDay(d, f);
        if (d === msgDate && dd.kr && Array.isArray(dd.kr.prompts) && dd.kr.prompts.filter(Boolean).length === 7) todayQs = dd.kr.prompts;
        if (dd.kr && promptsMatch(dd.kr.prompts, item.shared.prompts)) { item.date = d; item.dateFrom = "matching that day's Krillion questions"; break; }
      }
      if (item.dateFrom === "the message time" && todayQs) {
        log(`Skip ${pid} krillion recap (${item.entry.score}): its questions don't match ${msgDate}'s saved questions or the day before's.`);
        continue;
      }
    }
    const bad = dateProblem(item.date, msgDate);
    if (bad) { log(`Skip ${pid} ${item.game} (${item.entry.score}): ${bad}. Date came from ${item.dateFrom}.`); continue; }
    const day = await getDay(item.date, f);
    const prev = day[item.game] && day[item.game][pid];
    const fields = {};
    let entry = { ...item.entry, src: "telegram", at: new Date(msg.date * 1000).toISOString() };
    if (prev && typeof prev.score === "number") {
      if (prev.src !== "telegram") { log(`Skip ${pid} ${item.game} ${item.date}: already entered on the website (${prev.score})`); entry = null; }
      else {
        // a later recap adds answers/tiers to an earlier emoji share
        const merged = { ...prev, src: "telegram", at: prev.at };
        for (const [k, v] of Object.entries(item.entry)) if (v != null) merged[k] = v;  // never blank out what an earlier message gave
        entry = same(merged, prev) ? null : merged;
      }
    }
    if (entry) fields[`${item.game}.${pid}`] = entry;
    // a THE CATCH recap carries the day's questions; save them if nobody has yet
    // (MapTap places are left to the website, which matches them to countries)
    if (item.game === "krillion" && item.shared && !(day.kr && day.kr.done))
      fields.kr = { prompts: item.shared.prompts, done: true, by: pid, at: new Date().toISOString(), dive: item.entry.dive || krNumber(item.date) };
    if (Object.keys(fields).length) {
      await patchDay(item.date, fields, f);
      saved.push(`${pid} ${item.game} ${item.date}: ${item.entry.score}`);
      log(`Saved ${pid} ${item.game} for ${item.date}: ${item.entry.score}${fields.kr ? " (+ Krillion questions)" : ""} [date from ${item.dateFrom}; posted ${msgDate}]`);
    }
  }
  return saved;
}

/* ---------- Telegram ---------- */
async function tg(token, method, params = {}, f = fetch) {
  const r = await f(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params)
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result;
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) { console.error("TELEGRAM_BOT_TOKEN is not set (add it under Settings > Secrets and variables > Actions)."); process.exit(1); }
  const map = JSON.parse(readFileSync(join(ROOT, "telegram-players.json"), "utf8"));
  const updates = await tg(token, "getUpdates", { timeout: 0, allowed_updates: ["message", "edited_message"] });
  console.log(`${updates.length} new message(s)`);
  let last = null, failed = false;
  const bot = await getBotDoc();
  let chatId = process.env.TELEGRAM_CHAT_ID || bot.chatId || null;
  for (const u of updates) {
    const msg = u.message || u.edited_message;
    try {
      if (msg && msg.migrate_to_chat_id) chatId = String(msg.migrate_to_chat_id);   // group upgraded to a supergroup
      else if (msg && msg.chat && (msg.chat.type === "group" || msg.chat.type === "supergroup")) chatId = String(msg.chat.id);
      if (msg) {
        const saved = await saveFromMessage(msg, map);
        if (saved.length) {
          try { await tg(token, "setMessageReaction", { chat_id: msg.chat.id, message_id: msg.message_id, reaction: [{ type: "emoji", emoji: "\u{1F44D}" }] }); } catch {}
        }
      }
      last = u.update_id;
    } catch (e) {
      console.error(`Update ${u.update_id}: ${e.message}`);
      failed = true;
      break; // leave this and later messages for the next run
    }
  }
  if (last !== null) await tg(token, "getUpdates", { offset: last + 1, limit: 1, timeout: 0 }); // mark handled
  if (chatId && String(chatId) !== String(bot.chatId || "")) await setBotDoc({ chatId: String(chatId) });

  // daily group messages: "all scores in" once everyone has played both games, and a 4 PM reminder
  const now = Math.floor(Date.now() / 1000), todayStr = localDate(now);
  if (!chatId) console.log("No group chat seen yet; daily messages start after the bot sees a message in the group.");
  else {
    const day = await getDay(todayStr);
    const notice = dailyNotice(day, now);
    if (notice) {
      await tg(token, "sendMessage", { chat_id: chatId, text: notice.text, disable_web_page_preview: true });
      await patchDay(todayStr, { [`tg.${notice.flag}`]: true });
      console.log(`Posted to the group: ${notice.text.split("\n")[0]}`);
    }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
