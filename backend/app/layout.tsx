import type { ReactNode } from "react";

export const metadata = { title: "JARVIS backend" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ background: "#0B0D10", color: "#E6EDF3", fontFamily: "system-ui, sans-serif" }}>
        {children}
      </body>
    </html>
  );
}
