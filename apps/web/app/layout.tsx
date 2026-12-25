import { themeCss } from '@openjim/ui';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'OpenJim',
  description: 'Open-source gym management',
};

/** Applies the theme the person picked on this device, if any; otherwise the device decides. */
const THEME_SCRIPT = `try{var t=localStorage.getItem('openjim.theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <style>{themeCss()}</style>
        {/* Before the first paint, so a chosen theme never flashes the other one. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
