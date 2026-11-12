// Türkçe sözlüğü indirir, temizler ve anagram anahtarlarıyla birlikte data/words.tsv olarak yazar.
// Kullanım: node scripts/build-words.mjs
// Kaynaklar:
//   - TDK tabanlı kelime listesi (mertemin/turkish-word-list)
//   - Kelime sıklık listesi (hermitdave/FrequencyWords, tr_50k)
import { writeFileSync, readFileSync, existsSync } from "node:fs";

const TDK_URL =
  "https://raw.githubusercontent.com/mertemin/turkish-word-list/master/words.txt";
const FREQ_URL =
  "https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/tr/tr_50k.txt";

// --- src/lib/turkish.ts ile birebir aynı mantık olmalı ---
const trLower = (s) =>
  s.replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
const trUpper = (s) => s.replace(/i/g, "İ").replace(/ı/g, "I").toUpperCase();
const FOLD = { Ç: "C", Ğ: "G", İ: "I", Ö: "O", Ş: "S", Ü: "U" };
const fold = (upper) => upper.replace(/[ÇĞİÖŞÜ]/g, (c) => FOLD[c]);
const sortKey = (word) => Array.from(trUpper(word)).sort().join("");
const foldKey = (word) => Array.from(fold(trUpper(word))).sort().join("");
// ----------------------------------------------------------

const normalize = (raw) =>
  trLower(raw.trim())
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u");

const VALID = /^[a-zçğıöşü]+$/;

async function load(url, cache) {
  if (existsSync(cache)) return readFileSync(cache, "utf8");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`İndirilemedi: ${url}`);
  const text = await res.text();
  writeFileSync(cache, text);
  return text;
}

const tdkText = await load(TDK_URL, "data/tdk.raw.txt");
const freqText = await load(FREQ_URL, "data/freq.raw.txt");

const entries = new Map(); // word -> { freq, tdk }

for (const line of tdkText.split(/\r?\n/)) {
  const w = normalize(line);
  if (!w || !VALID.test(w) || w.length < 2 || w.length > 20) continue;
  entries.set(w, { freq: 0, tdk: 1 });
}

for (const line of freqText.split(/\r?\n/)) {
  const [rawWord, rawCount] = line.split(" ");
  if (!rawWord) continue;
  const w = normalize(rawWord);
  const count = Number(rawCount) || 0;
  if (!VALID.test(w) || w.length < 3 || w.length > 14) continue;
  const existing = entries.get(w);
  if (existing) {
    existing.freq = Math.max(existing.freq, count);
  } else if (count >= 300) {
    entries.set(w, { freq: count, tdk: 0 });
  }
}

const rows = [];
for (const [word, { freq, tdk }] of entries) {
  rows.push([word, sortKey(word), foldKey(word), word.length, freq, tdk].join("\t"));
}

writeFileSync("data/words.tsv", rows.join("\n") + "\n");
console.log(`${rows.length} kelime yazıldı -> data/words.tsv`);
