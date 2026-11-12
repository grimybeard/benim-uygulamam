import {
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * Türkçe sözlük. `key` = kelimenin harflerinin (büyük harf, Türkçe kurallı) sıralanmış hali.
 * `fkey` = aynısı ama Türkçe karakterler ASCII'ye çevrilmiş hali (yaklaşık eşleşme için).
 */
export const words = pgTable(
  "words",
  {
    id: serial("id").primaryKey(),
    word: text("word").notNull().unique(),
    key: text("key").notNull(),
    fkey: text("fkey").notNull(),
    len: integer("len").notNull(),
    freq: integer("freq").notNull().default(0),
    tdk: boolean("tdk").notNull().default(false),
    // Daha önce doğru çıkan cevaplar bir sonraki seferde öne alınır (öğrenme).
    wins: integer("wins").notNull().default(0),
  },
  (t) => [
    index("words_key_idx").on(t.key),
    index("words_fkey_idx").on(t.fkey),
  ],
);

/** Çözülen / atlanan turların geçmişi. */
export const rounds = pgTable("rounds", {
  id: serial("id").primaryKey(),
  letters: text("letters").notNull(),
  answer: text("answer"),
  status: text("status").notNull().default("solved"), // solved | skipped
  candidates: integer("candidates").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type Word = typeof words.$inferSelect;
export type Round = typeof rounds.$inferSelect;
