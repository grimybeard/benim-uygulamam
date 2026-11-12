import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { rounds, words } from "@/db/schema";
import {
  canBuild,
  foldKey,
  sortKey,
  trLower,
  trUpper,
} from "@/lib/turkish";

export type Candidate = {
  word: string;
  upper: string;
  freq: number;
  tdk: boolean;
  wins: number;
};

export type SolveMode = "exact" | "fold" | "partial" | "none";

export type SolveResult = {
  letters: string;
  mode: SolveMode;
  count: number;
  best: Candidate | null;
  candidates: Candidate[];
};

/* ------------------------------------------------------------------ */
/* Sözlüğü ilk kullanımda veritabanına yükle                           */
/* ------------------------------------------------------------------ */

const g = globalThis as typeof globalThis & {
  __wordsSeedPromise?: Promise<void>;
};

// Tablolar yoksa oluşturur (drizzle-kit push çalıştırmadan da kurulum yapılabilsin diye).
const SCHEMA_SQL = `
create table if not exists words (
  id serial primary key,
  word text not null unique,
  key text not null,
  fkey text not null,
  len integer not null,
  freq integer not null default 0,
  tdk boolean not null default false,
  wins integer not null default 0
);
create index if not exists words_key_idx on words (key);
create index if not exists words_fkey_idx on words (fkey);
create table if not exists rounds (
  id serial primary key,
  letters text not null,
  answer text,
  status text not null default 'solved',
  candidates integer not null default 0,
  created_at timestamptz not null default now()
);
`;

async function seedWords() {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(424242)");
    await client.query(SCHEMA_SQL);
    const countRes = await client.query("select count(*)::int as c from words");
    if ((countRes.rows[0]?.c ?? 0) >= 1000) return;

    const file = await readFile(
      path.join(process.cwd(), "data", "words.tsv"),
      "utf8",
    );
    const rows = file
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [word, key, fkey, len, freq, tdk] = line.split("\t");
        return {
          word,
          key,
          fkey,
          len: Number(len),
          freq: Number(freq),
          tdk: tdk === "1",
        };
      });

    const BATCH = 3000;
    for (let i = 0; i < rows.length; i += BATCH) {
      await db
        .insert(words)
        .values(rows.slice(i, i + BATCH))
        .onConflictDoNothing();
    }
  } finally {
    try {
      await client.query("select pg_advisory_unlock(424242)");
    } finally {
      client.release();
    }
  }
}

export function ensureSeeded(): Promise<void> {
  if (!g.__wordsSeedPromise) {
    g.__wordsSeedPromise = seedWords().catch((err) => {
      g.__wordsSeedPromise = undefined;
      throw err;
    });
  }
  return g.__wordsSeedPromise;
}

/* ------------------------------------------------------------------ */
/* Çözücü                                                              */
/* ------------------------------------------------------------------ */

const ranking = [
  desc(words.wins),
  desc(words.tdk),
  desc(words.freq),
  asc(words.word),
];

function toCandidate(row: {
  word: string;
  freq: number;
  tdk: boolean;
  wins: number;
}): Candidate {
  return {
    word: row.word,
    upper: trUpper(row.word),
    freq: row.freq,
    tdk: row.tdk,
    wins: row.wins,
  };
}

export async function solve(lettersUpper: string): Promise<SolveResult> {
  await ensureSeeded();
  const letters = lettersUpper;

  const finish = (mode: SolveMode, list: Candidate[]): SolveResult => ({
    letters,
    mode,
    count: list.length,
    best: list[0] ?? null,
    candidates: list,
  });

  // 1) Birebir (Türkçe karakterlere duyarlı) anagram
  const exact = await db
    .select()
    .from(words)
    .where(eq(words.key, sortKey(letters)))
    .orderBy(...ranking)
    .limit(20);
  if (exact.length) return finish("exact", exact.map(toCandidate));

  // 2) ç/ğ/ı/ö/ş/ü ayrımı yapmadan yaklaşık anagram
  const folded = await db
    .select()
    .from(words)
    .where(eq(words.fkey, foldKey(letters)))
    .orderBy(...ranking)
    .limit(20);
  if (folded.length) return finish("fold", folded.map(toCandidate));

  // 3) Tam çözüm yoksa harflerin bir kısmıyla yazılabilen en uzun kelimeler
  if (letters.length >= 4) {
    const distinct = Array.from(new Set(letters)).join("");
    const pattern = `^[${distinct}]+$`;
    const rows = await db
      .select()
      .from(words)
      .where(
        and(
          sql`${words.key} ~ ${pattern}`,
          gte(words.len, 3),
          lte(words.len, letters.length - 1),
        ),
      )
      .orderBy(desc(words.len), ...ranking)
      .limit(4000);
    const partial = rows
      .filter((r) => canBuild(r.word, letters))
      .slice(0, 10)
      .map(toCandidate);
    if (partial.length) return finish("partial", partial);
  }

  return finish("none", []);
}

/* ------------------------------------------------------------------ */
/* Tur kayıtları + öğrenme                                             */
/* ------------------------------------------------------------------ */

export class InputError extends Error {}

export function normalizeAnswer(raw: string): string {
  return trLower(raw.trim())
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u");
}

export async function recordSolved(input: {
  letters: string;
  answer: string;
  candidates?: number;
}) {
  await ensureSeeded();
  const answer = normalizeAnswer(input.answer);
  if (!/^[a-zçğıöşü]+$/.test(answer)) {
    throw new InputError("Cevap yalnızca harflerden oluşmalı.");
  }
  const sameLetters =
    sortKey(answer) === sortKey(input.letters) ||
    foldKey(answer) === foldKey(input.letters);
  if (!sameLetters) {
    throw new InputError("Cevap, karışık harflerle uyuşmuyor.");
  }

  // Kelime sözlükte yoksa ekle, varsa "doğru çıktı" sayacını artır.
  await db
    .insert(words)
    .values({
      word: answer,
      key: sortKey(answer),
      fkey: foldKey(answer),
      len: answer.length,
      freq: 0,
      tdk: false,
      wins: 1,
    })
    .onConflictDoUpdate({
      target: words.word,
      set: { wins: sql`${words.wins} + 1` },
    });

  const [row] = await db
    .insert(rounds)
    .values({
      letters: input.letters,
      answer: trUpper(answer),
      status: "solved",
      candidates: input.candidates ?? 0,
    })
    .returning();
  return row;
}

export async function recordSkipped(input: {
  letters: string;
  candidates?: number;
}) {
  await ensureSeeded();
  const [row] = await db
    .insert(rounds)
    .values({
      letters: input.letters,
      answer: null,
      status: "skipped",
      candidates: input.candidates ?? 0,
    })
    .returning();
  return row;
}

export async function getOverview() {
  await ensureSeeded();
  const recent = await db
    .select()
    .from(rounds)
    .orderBy(desc(rounds.createdAt), desc(rounds.id))
    .limit(15);

  const statsRes = await pool.query(
    `select
       count(*)::int as total,
       count(*) filter (where status = 'solved')::int as solved,
       count(*) filter (where created_at > now() - interval '24 hours')::int as last24h,
       (select count(*)::int from words) as dictionary
     from rounds`,
  );
  const s = statsRes.rows[0] as {
    total: number;
    solved: number;
    last24h: number;
    dictionary: number;
  };

  return {
    rounds: recent.map((r) => ({
      id: r.id,
      letters: r.letters,
      answer: r.answer,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
    })),
    stats: {
      total: s.total,
      solved: s.solved,
      last24h: s.last24h,
      dictionary: s.dictionary,
    },
    serverNow: new Date().toISOString(),
  };
}
