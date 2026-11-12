// Yerel kurulum: PostgreSQL şifresini sorar, "kelime_bot" veritabanını oluşturur
// ve .env dosyasını yazar. Zaten hazırsa hiçbir şey sormaz.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import pg from "pg";

const { Client } = pg;
const DB_NAME = "kelime_bot";

function readEnvUrl() {
  if (!existsSync(".env")) return null;
  const m = readFileSync(".env", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/m);
  return m ? m[1].replace(/^["']|["']$/g, "") : null;
}

async function tryConnect(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    return { client };
  } catch (err) {
    await client.end().catch(() => {});
    return { error: err };
  }
}

const existing = readEnvUrl();
if (existing) {
  const res = await tryConnect(existing);
  if (res.client) {
    await res.client.end();
    console.log("Veritabani hazir.");
    process.exit(0);
  }
}

console.log("");
console.log("=== Veritabani kurulumu ===");
console.log("PostgreSQL kurarken belirledigin sifreyi yaz (kullanici: postgres).");
console.log("");

const rl = createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
const ask = async (q, def) => {
  process.stdout.write(def ? `${q} [${def}]: ` : `${q}: `);
  const { value, done } = await lines.next();
  if (done) {
    console.log("\nGiris alinamadi.");
    process.exit(1);
  }
  const a = String(value).trim();
  return a || def || "";
};

let done = false;
for (let attempt = 1; attempt <= 3 && !done; attempt++) {
  let host = "localhost";
  let port = "5432";
  let user = "postgres";
  if (attempt > 1) {
    host = await ask("Adres", host);
    port = await ask("Port", port);
    user = await ask("Kullanici", user);
  }
  const password = await ask("PostgreSQL sifresi");

  const enc = encodeURIComponent;
  const base = `postgresql://${enc(user)}:${enc(password)}@${host}:${port}`;

  const admin = await tryConnect(`${base}/postgres`);
  if (!admin.client) {
    console.log("");
    console.log(`Baglanilamadi: ${admin.error?.message ?? "bilinmeyen hata"}`);
    console.log("Sifreyi kontrol et. PostgreSQL servisinin calistigindan emin ol.");
    console.log("");
    continue;
  }

  try {
    const found = await admin.client.query(
      "select 1 from pg_database where datname = $1",
      [DB_NAME],
    );
    if (!found.rowCount) {
      await admin.client.query(`create database ${DB_NAME}`);
      console.log(`"${DB_NAME}" veritabani olusturuldu.`);
    } else {
      console.log(`"${DB_NAME}" veritabani zaten var.`);
    }
  } finally {
    await admin.client.end();
  }

  writeFileSync(".env", `DATABASE_URL=${base}/${DB_NAME}\n`);
  console.log(".env dosyasi yazildi.");
  done = true;
}

rl.close();

if (!done) {
  console.log("Kurulum tamamlanamadi. Sifreyi dogru yazdigindan emin olup tekrar dene.");
  process.exit(1);
}
