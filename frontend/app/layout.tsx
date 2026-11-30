export const runtime = "edge"
import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "./providers";
import { TweaksPanel } from "@/components/shared/TweaksPanel";

export const metadata: Metadata = {
  title: "Synthire — Applicant Tracking",
  description: "AI-powered ATS for high-volume hiring",
  // A file in public/, not app/icon.svg: the Pages build refuses the route Next makes of that (SYN-031).
  icons: { icon: "/icon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" data-density="comfortable">
      <head>
        <meta name="color-scheme" content="dark light" />
      </head>
      <body>
        <Providers>
          {children}
          <TweaksPanel />
        </Providers>
      </body>
    </html>
  );
}
