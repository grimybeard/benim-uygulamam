// Türkçe harf yardımcıları. scripts/build-words.mjs ile aynı mantığı kullanır.

const FOLD_MAP: Record<string, string> = {
  Ç: "C",
  Ğ: "G",
  İ: "I",
  Ö: "O",
  Ş: "S",
  Ü: "U",
};

const LETTER = "A-ZÇĞİIÖŞÜa-zçğıöşü";

export function trUpper(s: string): string {
  return s.replace(/i/g, "İ").replace(/ı/g, "I").toUpperCase();
}

export function trLower(s: string): string {
  return s.replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
}

export function foldUpper(upper: string): string {
  return upper.replace(/[ÇĞİÖŞÜ]/g, (c) => FOLD_MAP[c] ?? c);
}

export function sortKey(word: string): string {
  return Array.from(trUpper(word)).sort().join("");
}

export function foldKey(word: string): string {
  return Array.from(foldUpper(trUpper(word))).sort().join("");
}

/**
 * Kullanıcının yazdığı / yapıştırdığı metinden karışık harfleri çıkarır.
 *  - "U G R K U"                      -> "UGRKU"
 *  - "Tur başladı Karışık harfler U G R K U Cevabı doğrudan..." -> "UGRKU"
 *  - "ugrku"                          -> "UGRKU"
 */
export function extractSpacedLetters(input: string): string {
  const text = input.replace(/\u00a0/g, " ");
  // Boşlukla ayrılmış tek harflerden oluşan en uzun dizi (en az 3 harf).
  const runRe = new RegExp(
    `(?:^|\\s)((?:[${LETTER}]\\s+){2,}[${LETTER}])(?=\\s|$|[.,;:!?])`,
    "g",
  );
  let best = "";
  for (const m of text.matchAll(runRe)) {
    const run = m[1].replace(/\s+/g, "");
    if (run.length > best.length) best = run;
  }
  return best ? trUpper(best) : "";
}

export function parseLetters(input: string): string {
  const text = input.replace(/\u00a0/g, " ").trim();
  if (!text) return "";

  const spaced = extractSpacedLetters(text);
  if (spaced) return spaced;

  // "Karışık harfler: UGRKU" gibi tek parça
  const after = text.match(
    new RegExp(`harfler\\s*[:：-]?\\s*([${LETTER}]{3,})`, "i"),
  );
  if (after) return trUpper(after[1]);

  // Aksi halde yalnızca harfleri tut.
  const only = text.replace(new RegExp(`[^${LETTER}]`, "g"), "");
  return trUpper(only);
}

/** Aynı harf çoklu kümesine sahip mi? (word, available'ın içinden çıkarılabilir mi) */
export function canBuild(word: string, availableUpper: string): boolean {
  const pool = new Map<string, number>();
  for (const ch of availableUpper) pool.set(ch, (pool.get(ch) ?? 0) + 1);
  for (const ch of trUpper(word)) {
    const left = pool.get(ch) ?? 0;
    if (left <= 0) return false;
    pool.set(ch, left - 1);
  }
  return true;
}
