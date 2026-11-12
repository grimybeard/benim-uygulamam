import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kelime Avcısı Bot — Karışık harf çözücü",
  description:
    "Sohbetteki karışık harfli kelime oyununun cevabını saniyeler içinde bulan Türkçe anagram çözücü.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr">
      <body className="bg-[#0a0f1d] text-slate-100 antialiased">{children}</body>
    </html>
  );
}
