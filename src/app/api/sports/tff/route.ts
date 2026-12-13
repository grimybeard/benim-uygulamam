import { solveTffFootballer } from "@/lib/tff";
import { parseLetters } from "@/lib/turkish";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Official TFF player-search / match-sheet lookup for Turkish club puzzles.
 * GET /api/sports/tff?club=Malatya%20Ye%C5%9Filyurt&letters=RDOIANAGS&season=2026-27
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const club = params.get("club") ?? "";
  const letters = parseLetters(params.get("letters") ?? "");
  const season = params.get("season") ?? undefined;
  const isFullName = params.get("fullName") === "1" || params.get("fullName") === "true";

  if (club.trim().length < 3 || club.trim().length > 100) {
    return Response.json({ error: "Geçersiz kulüp adı." }, { status: 400 });
  }
  if (letters.length < 3 || letters.length > 20) {
    return Response.json({ error: "Harf uzunluğu 3-20 arasında olmalı." }, { status: 400 });
  }

  try {
    const result = await solveTffFootballer({ letters, club, season, isFullName });
    return Response.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    console.error("TFF sports lookup failed", err);
    return Response.json(
      { error: "TFF kaynaklarına şu anda ulaşılamıyor." },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
