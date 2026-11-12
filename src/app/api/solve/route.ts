import { solve } from "@/lib/solver";
import { parseLetters } from "@/lib/turkish";

export const dynamic = "force-dynamic";

/**
 * Karışık harf çözücü.
 *
 *   GET  /api/solve?letters=U G R K U
 *   GET  /api/solve?text=<sohbetten kopyalanan tüm mesaj>
 *   GET  /api/solve?letters=UGRKU&format=text   -> sadece "KURGU" (düz metin)
 *   POST /api/solve  { "text": "Karışık harfler U G R K U" }
 */
async function handle(input: string, format: string | null) {
  const letters = parseLetters(input);

  if (letters.length < 3 || letters.length > 20) {
    if (format === "text") {
      return new Response("", {
        status: 400,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return Response.json(
      { error: "Karışık harfler bulunamadı (3-20 harf olmalı)." },
      { status: 400 },
    );
  }

  try {
    const result = await solve(letters);

    if (format === "text") {
      return new Response(result.best?.upper ?? "", {
        status: result.best && result.mode !== "partial" ? 200 : 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return Response.json(result);
  } catch (err) {
    console.error("solve failed", err);
    return Response.json({ error: "Çözücü hatası." }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  const input = sp.get("letters") ?? sp.get("text") ?? sp.get("q") ?? "";
  return handle(input, sp.get("format"));
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  let input = "";
  try {
    const body = (await request.json()) as {
      letters?: string;
      text?: string;
      message?: string;
    };
    input = body.letters ?? body.text ?? body.message ?? "";
  } catch {
    return Response.json({ error: "Geçersiz JSON." }, { status: 400 });
  }
  return handle(input, url.searchParams.get("format"));
}
