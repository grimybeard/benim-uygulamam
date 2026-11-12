// Sunucu açılırken sözlüğü arka planda veritabanına yükler,
// böylece ilk çözüm isteği beklemez.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureSeeded } = await import("./lib/solver");
  void ensureSeeded().catch((err) => {
    console.error("Sözlük yüklenemedi (istek sırasında tekrar denenecek):", err);
  });
}
