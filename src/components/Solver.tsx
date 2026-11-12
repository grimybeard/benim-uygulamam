"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { extractSpacedLetters, parseLetters } from "@/lib/turkish";

/* ------------------------------------------------------------------ */
/* Tipler                                                              */
/* ------------------------------------------------------------------ */

type Candidate = {
  word: string;
  upper: string;
  freq: number;
  tdk: boolean;
  wins: number;
};

type SolveResult = {
  letters: string;
  mode: "exact" | "fold" | "partial" | "none";
  count: number;
  best: Candidate | null;
  candidates: Candidate[];
};

type RoundRow = {
  id: number;
  letters: string;
  answer: string | null;
  status: string;
  createdAt: string;
};

type Overview = {
  rounds: RoundRow[];
  stats: { total: number; solved: number; last24h: number; dictionary: number };
  serverNow: string;
};

const PERIOD_MS = 5 * 60 * 1000;
const LS_ANCHOR = "kelime-bot:anchor";
const LS_SETTINGS = "kelime-bot:settings";

/* ------------------------------------------------------------------ */
/* Yardımcılar                                                         */
/* ------------------------------------------------------------------ */

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function beep() {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.18, 0.36].forEach((offset, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = i === 2 ? 1175 : 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.15);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.16);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {
    /* ses desteklenmiyor */
  }
}

function fmt(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Bileşen                                                             */
/* ------------------------------------------------------------------ */

export default function Solver() {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<SolveResult | null>(null);
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  const [autoCopy, setAutoCopy] = useState(true);
  const [sound, setSound] = useState(true);
  const [watchClipboard, setWatchClipboard] = useState(true);

  const [now, setNow] = useState(() => Date.now());
  const [localAnchor, setLocalAnchor] = useState<number | null>(null);
  const [clockOffset, setClockOffset] = useState(0);

  const autoCopyRef = useRef(autoCopy);
  const lastClipboardRef = useRef("");
  const beepedForRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    autoCopyRef.current = autoCopy;
  }, [autoCopy]);

  const letters = useMemo(() => parseLetters(input), [input]);
  const activeResult =
    result && letters.length >= 3 && result.letters === letters ? result : null;

  /* ---- ayarları ve yerel sayaç başlangıcını yükle ------------------ */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LS_SETTINGS);
      if (raw) {
        const s = JSON.parse(raw) as {
          autoCopy?: boolean;
          sound?: boolean;
          watchClipboard?: boolean;
        };
        if (typeof s.autoCopy === "boolean") setAutoCopy(s.autoCopy);
        if (typeof s.sound === "boolean") setSound(s.sound);
        if (typeof s.watchClipboard === "boolean")
          setWatchClipboard(s.watchClipboard);
      }
      const a = Number(localStorage.getItem(LS_ANCHOR));
      if (a > 0) setLocalAnchor(a);
    } catch {
      /* yoksay */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        LS_SETTINGS,
        JSON.stringify({ autoCopy, sound, watchClipboard }),
      );
    } catch {
      /* yoksay */
    }
  }, [autoCopy, sound, watchClipboard]);

  /* ---- geçmiş / istatistik ----------------------------------------- */
  const loadOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/rounds", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Overview;
      setOverview(data);
      setClockOffset(Date.parse(data.serverNow) - Date.now());
    } catch {
      /* yoksay */
    }
  }, []);

  useEffect(() => {
    // İlk açılışta ayrıca sözlüğü sunucuda ısıtır (ilk çözümü hızlandırır).
    void loadOverview();
  }, [loadOverview]);

  /* ---- saniyelik sayaç ---------------------------------------------- */
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const serverAnchor = useMemo(() => {
    const last = overview?.rounds[0];
    return last ? Date.parse(last.createdAt) - clockOffset : null;
  }, [overview, clockOffset]);

  const anchor = useMemo(() => {
    const list = [serverAnchor, localAnchor].filter(
      (v): v is number => typeof v === "number",
    );
    return list.length ? Math.max(...list) : null;
  }, [serverAnchor, localAnchor]);

  const remaining = anchor ? anchor + PERIOD_MS - now : null;
  const overdue = remaining !== null && remaining <= 0;
  const progress =
    remaining === null
      ? 0
      : Math.min(100, Math.max(0, ((PERIOD_MS - remaining) / PERIOD_MS) * 100));

  // Süre dolunca bir kez uyar.
  useEffect(() => {
    if (anchor && overdue && beepedForRef.current !== anchor) {
      beepedForRef.current = anchor;
      if (sound) beep();
    }
  }, [anchor, overdue, sound]);

  // Sekme başlığında geri sayım.
  useEffect(() => {
    if (remaining === null) {
      document.title = "Kelime Avcısı Bot";
    } else if (overdue) {
      document.title = "🔔 Yeni tur! — Kelime Avcısı";
    } else {
      document.title = `⏱ ${fmt(remaining)} — Kelime Avcısı`;
    }
  }, [remaining, overdue]);

  const startTimer = useCallback(() => {
    const t = Date.now();
    setLocalAnchor(t);
    beepedForRef.current = null;
    try {
      localStorage.setItem(LS_ANCHOR, String(t));
    } catch {
      /* yoksay */
    }
  }, []);

  /* ---- toast --------------------------------------------------------- */
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  }, []);

  const doCopy = useCallback(
    async (text: string, silent = false) => {
      const ok = await copyText(text);
      lastClipboardRef.current = text;
      if (ok) {
        setCopied(text);
        setTimeout(() => setCopied((c) => (c === text ? null : c)), 2000);
        if (!silent) showToast(`“${text}” kopyalandı`);
      } else if (!silent) {
        showToast("Kopyalanamadı — kelimeyi elle seç");
      }
      return ok;
    },
    [showToast],
  );

  /* ---- çözüm ---------------------------------------------------------- */
  useEffect(() => {
    if (letters.length < 3) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      const started = performance.now();
      try {
        const res = await fetch(
          `/api/solve?letters=${encodeURIComponent(letters)}`,
          { signal: ctrl.signal },
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Hata");
        setResult(data as SolveResult);
        setTookMs(Math.round(performance.now() - started));
        setError(null);
        const r = data as SolveResult;
        if (autoCopyRef.current && r.best && r.mode !== "partial") {
          void doCopy(r.best.upper, true);
        }
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setError((e as Error).message || "Bir hata oluştu");
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [letters, doCopy]);

  /* ---- panodan otomatik okuma ----------------------------------------- */
  const pasteFromClipboard = useCallback(
    async (opts: { onlyChatMessages: boolean }) => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text || text === lastClipboardRef.current) return;
        if (opts.onlyChatMessages && !extractSpacedLetters(text)) return;
        lastClipboardRef.current = text;
        setInput(text);
        setManual("");
      } catch {
        if (!opts.onlyChatMessages) {
          showToast("Pano okunamadı — kutuya yapıştır (Ctrl+V)");
        }
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!watchClipboard) return;
    const onFocus = () => void pasteFromClipboard({ onlyChatMessages: true });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watchClipboard, pasteFromClipboard]);

  /* ---- tur kaydı -------------------------------------------------------- */
  const finishRound = useCallback(
    async (answer: string | null) => {
      if (letters.length < 3) return;
      try {
        const res = await fetch("/api/rounds", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            letters,
            answer: answer ?? undefined,
            skipped: answer ? undefined : true,
            candidates: activeResult?.count ?? 0,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error ?? "Kaydedilemedi");
          return;
        }
        showToast(answer ? `“${answer}” doğru olarak kaydedildi` : "Tur atlandı");
        setInput("");
        setResult(null);
        setManual("");
        setError(null);
        startTimer();
        await loadOverview();
        inputRef.current?.focus();
      } catch {
        showToast("Bağlantı hatası");
      }
    },
    [letters, activeResult, loadOverview, showToast, startTimer],
  );

  /* ---- görünüm ----------------------------------------------------------- */
  const modeLabel = (r: SolveResult) => {
    if (r.mode === "exact")
      return r.count === 1
        ? { text: "Kesin eşleşme", tone: "emerald" as const }
        : { text: `${r.count} olası cevap`, tone: "emerald" as const };
    if (r.mode === "fold")
      return {
        text: "Türkçe karakter farkıyla eşleşti (Ç/Ğ/İ/Ö/Ş/Ü)",
        tone: "amber" as const,
      };
    if (r.mode === "partial")
      return {
        text: "Tam çözüm yok — en uzun yakın kelimeler",
        tone: "amber" as const,
      };
    return { text: "Sonuç bulunamadı", tone: "rose" as const };
  };

  const toneClass = {
    emerald: "bg-emerald-500/15 text-emerald-300 ring-emerald-400/30",
    amber: "bg-amber-500/15 text-amber-300 ring-amber-400/30",
    rose: "bg-rose-500/15 text-rose-300 ring-rose-400/30",
  } as const;

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://alan-adin";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:py-10">
      {/* Başlık */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-emerald-400 to-cyan-500 text-xl shadow-lg shadow-emerald-500/20">
            🎯
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">
              Kelime Avcısı Bot
            </h1>
            <p className="text-xs text-slate-400">
              Karışık harfler → cevap, saniyeler içinde
            </p>
          </div>
        </div>
        <div className="flex gap-2 text-[11px] text-slate-300">
          <span className="rounded-full bg-white/5 px-3 py-1 ring-1 ring-white/10">
            📚 {overview ? overview.stats.dictionary.toLocaleString("tr-TR") : "…"} kelime
          </span>
          <span className="rounded-full bg-white/5 px-3 py-1 ring-1 ring-white/10">
            ✅ Son 24 sa: {overview?.stats.last24h ?? "…"}
          </span>
        </div>
      </header>

      {/* Sayaç */}
      <section className="rounded-2xl border border-white/10 bg-[#111a2e] p-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Sonraki tur
            </p>
            <p
              className={`mt-1 font-mono text-4xl font-semibold tabular-nums ${
                overdue ? "animate-pulse text-amber-300" : "text-white"
              }`}
            >
              {remaining === null
                ? "--:--"
                : overdue
                  ? "Şimdi!"
                  : fmt(remaining)}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {remaining === null
                ? "İlk turu çözünce ya da aşağıdaki düğmeyle sayaç başlar."
                : overdue
                  ? `Yeni tur her an gelebilir (${fmt(-remaining)} gecikti).`
                  : "Her tur sonrası 5 dakikada bir yeni kelime gelir."}
            </p>
          </div>
          <button
            onClick={startTimer}
            className="shrink-0 rounded-xl bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 ring-1 ring-white/10 transition hover:bg-white/10"
          >
            ⏱ Tur bitti, 5 dk başlat
          </button>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${
              overdue ? "bg-amber-400" : "bg-gradient-to-r from-emerald-400 to-cyan-400"
            }`}
            style={{ width: `${remaining === null ? 0 : progress}%` }}
          />
        </div>
      </section>

      {/* Giriş */}
      <section className="rounded-2xl border border-white/10 bg-[#111a2e] p-5">
        <div className="mb-2 flex items-center justify-between">
          <label
            htmlFor="letters"
            className="text-xs uppercase tracking-wider text-slate-400"
          >
            Karışık harfler
          </label>
          <div className="flex gap-2">
            <button
              onClick={() => void pasteFromClipboard({ onlyChatMessages: false })}
              className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
            >
              📋 Panodan yapıştır
            </button>
            {input && (
              <button
                onClick={() => {
                  setInput("");
                  setResult(null);
                  setError(null);
                  inputRef.current?.focus();
                }}
                className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
              >
                Temizle
              </button>
            )}
          </div>
        </div>
        <textarea
          id="letters"
          ref={inputRef}
          value={input}
          rows={2}
          autoFocus
          spellCheck={false}
          onChange={(e) => setInput(e.target.value)}
          placeholder="U G R K U  — ya da sohbet mesajını olduğu gibi yapıştır"
          className="w-full resize-none rounded-xl border border-white/10 bg-[#0a1122] px-4 py-3 font-mono text-base tracking-widest text-white outline-none placeholder:tracking-normal placeholder:text-slate-500 focus:border-emerald-400/60"
        />

        {letters.length >= 3 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {Array.from(letters).map((ch, i) => (
              <span
                key={`${ch}-${i}`}
                className="grid h-11 w-11 place-items-center rounded-xl bg-[#1a2645] text-xl font-bold text-white ring-1 ring-white/10"
              >
                {ch}
              </span>
            ))}
            <span className="ml-1 text-xs text-slate-400">
              {letters.length} harf
            </span>
          </div>
        )}
        {letters.length > 20 && (
          <p className="mt-3 text-xs text-rose-300">
            Çok fazla harf algılandı. Sadece karışık harfleri yapıştır.
          </p>
        )}
      </section>

      {/* Cevap */}
      {letters.length >= 3 && (
        <section className="rounded-2xl border border-white/10 bg-[#111a2e] p-5">
          <div className="mb-3 flex items-center justify-between">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Cevap
            </p>
            {tookMs !== null && activeResult && (
              <span className="text-[11px] text-slate-500">⚡ {tookMs} ms</span>
            )}
          </div>

          {error && (
            <p className="rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300 ring-1 ring-rose-400/30">
              {error}
            </p>
          )}

          {!activeResult && !error && (
            <div className="space-y-3">
              <div className="h-16 animate-pulse rounded-xl bg-white/5" />
              <p className="text-xs text-slate-500">
                {loading ? "Aranıyor…" : "Hazırlanıyor…"}
              </p>
            </div>
          )}

          {activeResult && (
            <div className="space-y-4">
              <span
                className={`inline-block rounded-full px-3 py-1 text-xs ring-1 ${
                  toneClass[modeLabel(activeResult).tone]
                }`}
              >
                {modeLabel(activeResult).text}
              </span>

              {activeResult.best && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-gradient-to-br from-emerald-500/15 to-cyan-500/10 p-5 ring-1 ring-emerald-400/30">
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-emerald-300/80">
                      Sohbete yaz
                    </p>
                    <p className="mt-1 break-all text-4xl font-extrabold tracking-wider text-white sm:text-5xl">
                      {activeResult.best.upper}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => void doCopy(activeResult.best!.upper)}
                      className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-emerald-950 transition hover:bg-emerald-300"
                    >
                      {copied === activeResult.best.upper
                        ? "✓ Kopyalandı"
                        : "Kopyala"}
                    </button>
                    <button
                      onClick={() => void finishRound(activeResult.best!.word)}
                      className="rounded-xl bg-white/10 px-4 py-2.5 text-sm font-medium text-white ring-1 ring-white/15 transition hover:bg-white/15"
                    >
                      ✓ Doğruydu
                    </button>
                  </div>
                </div>
              )}

              {activeResult.candidates.length > 1 && (
                <div>
                  <p className="mb-2 text-xs text-slate-400">
                    {activeResult.mode === "partial"
                      ? "Yakın kelimeler"
                      : "Diğer olasılıklar"}
                  </p>
                  <ul className="divide-y divide-white/5 overflow-hidden rounded-xl ring-1 ring-white/10">
                    {activeResult.candidates.slice(1).map((c) => (
                      <li
                        key={c.word}
                        className="flex items-center justify-between gap-2 bg-[#0d1527] px-4 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-base font-semibold tracking-wide">
                            {c.upper}
                          </span>
                          {c.wins > 0 && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                              öğrenilmiş ×{c.wins}
                            </span>
                          )}
                          {c.tdk && (
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                              TDK
                            </span>
                          )}
                          {c.freq > 0 && (
                            <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">
                              yaygın
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <button
                            onClick={() => void doCopy(c.upper)}
                            className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
                          >
                            {copied === c.upper ? "✓" : "Kopyala"}
                          </button>
                          {activeResult.mode !== "partial" && (
                            <button
                              onClick={() => void finishRound(c.word)}
                              className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
                            >
                              Doğru
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Cevabı elle öğret */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (manual.trim()) void finishRound(manual.trim());
                }}
                className="rounded-xl bg-[#0d1527] p-4 ring-1 ring-white/10"
              >
                <p className="mb-2 text-xs text-slate-400">
                  {activeResult.best
                    ? "Doğru cevap farklı mıydı? Yaz, sözlüğe ekleyip bir dahaki sefere öne alayım."
                    : "Cevabı sen biliyorsan yaz, sözlüğe ekleyeyim."}
                </p>
                <div className="flex gap-2">
                  <input
                    value={manual}
                    onChange={(e) => setManual(e.target.value)}
                    placeholder="Gerçek cevap"
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0a1122] px-3 py-2 text-sm uppercase text-white outline-none focus:border-emerald-400/60"
                  />
                  <button
                    type="submit"
                    disabled={!manual.trim()}
                    className="rounded-lg bg-emerald-400 px-3 py-2 text-sm font-semibold text-emerald-950 disabled:opacity-40"
                  >
                    Kaydet
                  </button>
                  <button
                    type="button"
                    onClick={() => void finishRound(null)}
                    className="rounded-lg bg-white/5 px-3 py-2 text-sm text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
                  >
                    Atla
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>
      )}

      {/* Ayarlar */}
      <section className="rounded-2xl border border-white/10 bg-[#111a2e] p-5">
        <p className="mb-3 text-xs uppercase tracking-wider text-slate-400">
          Ayarlar
        </p>
        <div className="grid gap-2 sm:grid-cols-3">
          <Toggle
            checked={autoCopy}
            onChange={setAutoCopy}
            title="Otomatik kopyala"
            desc="Cevap bulunur bulunmaz panoya alınır"
          />
          <Toggle
            checked={watchClipboard}
            onChange={setWatchClipboard}
            title="Panoyu izle"
            desc="Sekmeye dönünce kopyaladığın sohbet mesajını okur"
          />
          <Toggle
            checked={sound}
            onChange={setSound}
            title="Sesli uyarı"
            desc="5 dk dolunca bip sesi çalar"
          />
        </div>
        <p className="mt-3 text-xs text-slate-500">
          İş akışı: sohbetteki harfleri kopyala → bu sekmeye dön → cevap
          otomatik kopyalanır → sohbete yapıştırıp gönder.
        </p>
      </section>

      {/* Geçmiş */}
      <section className="rounded-2xl border border-white/10 bg-[#111a2e] p-5">
        <div className="mb-3 flex items-center justify-between">
          <p className="text-xs uppercase tracking-wider text-slate-400">
            Son turlar
          </p>
          {overview && (
            <span className="text-[11px] text-slate-500">
              Toplam {overview.stats.total} · Çözülen {overview.stats.solved}
            </span>
          )}
        </div>
        {!overview?.rounds.length ? (
          <p className="text-sm text-slate-500">Henüz tur kaydı yok.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {overview.rounds.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="font-mono text-xs tracking-[0.25em] text-slate-400">
                    {r.letters}
                  </span>
                  <span className="text-slate-600">→</span>
                  {r.answer ? (
                    <span className="truncate font-semibold text-emerald-300">
                      {r.answer}
                    </span>
                  ) : (
                    <span className="text-slate-500">atlandı</span>
                  )}
                </div>
                <time className="shrink-0 text-xs text-slate-500">
                  {new Date(r.createdAt).toLocaleTimeString("tr-TR", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* API */}
      <details className="rounded-2xl border border-white/10 bg-[#111a2e] p-5 text-sm">
        <summary className="cursor-pointer text-xs uppercase tracking-wider text-slate-400">
          Bot API (kendi botuna / entegrasyonuna bağla)
        </summary>
        <div className="mt-3 space-y-3 text-xs text-slate-300">
          <p>
            Sohbet mesajını olduğu gibi gönder; harfleri kendisi ayıklar ve
            cevabı döner.
          </p>
          <pre className="overflow-x-auto rounded-lg bg-[#0a1122] p-3 text-[11px] leading-relaxed text-emerald-200">
{`# Düz metin cevap (sadece "KURGU")
curl "${origin}/api/solve?letters=U%20G%20R%20K%20U&format=text"

# JSON — tüm olasılıklar
curl "${origin}/api/solve?text=Karışık%20harfler%20U%20G%20R%20K%20U"

# POST
curl -X POST ${origin}/api/solve \\
  -H "content-type: application/json" \\
  -d '{"text":"Karışık harfler U G R K U"}'`}
          </pre>
        </div>
      </details>

      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 flex justify-center px-4">
          <div className="rounded-full bg-white px-4 py-2 text-sm font-medium text-slate-900 shadow-xl">
            {toast}
          </div>
        </div>
      )}
    </main>
  );
}

function Toggle({
  checked,
  onChange,
  title,
  desc,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  desc: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex items-start gap-3 rounded-xl p-3 text-left ring-1 transition ${
        checked
          ? "bg-emerald-500/10 ring-emerald-400/30"
          : "bg-white/5 ring-white/10"
      }`}
    >
      <span
        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
          checked ? "bg-emerald-400" : "bg-slate-600"
        }`}
      >
        <span
          className={`h-4 w-4 rounded-full bg-white transition-transform ${
            checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </span>
      <span>
        <span className="block text-sm font-medium text-white">{title}</span>
        <span className="block text-[11px] leading-snug text-slate-400">
          {desc}
        </span>
      </span>
    </button>
  );
}
