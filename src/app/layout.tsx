import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Inter (SIL Open Font License), the latin subset, served from this repo: no font network call at build or run time.
const inter = localFont({ src: "./fonts/inter-latin.woff2", variable: "--font-inter", weight: "400 700", display: "swap" });

export const metadata: Metadata = {
  title: "Twiggy Genie",
  description: "Conversational food ordering assistant",
};

export const viewport: Viewport = { themeColor: "#0b0c0f", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  );
}
