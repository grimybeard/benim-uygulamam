import {
  InputError,
  getOverview,
  recordSkipped,
  recordSolved,
} from "@/lib/solver";
import { parseLetters } from "@/lib/turkish";

export const dynamic = "force-dynamic";

/** Son turlar + istatistikler */
export async function GET() {
  try {
    return Response.json(await getOverview());
  } catch (err) {
    console.error("overview failed", err);
    return Response.json({ error: "Veri okunamadı." }, { status: 500 });
  }
}

/**
 * Tur kaydı.
 *   { letters, answer }            -> doğru cevap onaylandı (sözlük öğrenir)
 *   { letters, skipped: true }     -> tur atlandı / cevap bulunamadı
 */
export async function POST(request: Request) {
  let body: {
    letters?: string;
    answer?: string;
    skipped?: boolean;
    candidates?: number;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Geçersiz JSON." }, { status: 400 });
  }

  const letters = parseLetters(body.letters ?? "");
  if (letters.length < 3 || letters.length > 20) {
    return Response.json({ error: "Geçersiz harfler." }, { status: 400 });
  }

  try {
    if (body.skipped || !body.answer) {
      const round = await recordSkipped({
        letters,
        candidates: body.candidates,
      });
      return Response.json({ round });
    }
    const round = await recordSolved({
      letters,
      answer: body.answer,
      candidates: body.candidates,
    });
    return Response.json({ round });
  } catch (err) {
    if (err instanceof InputError) {
      return Response.json({ error: err.message }, { status: 400 });
    }
    console.error("record failed", err);
    return Response.json({ error: "Kayıt başarısız." }, { status: 500 });
  }
}
