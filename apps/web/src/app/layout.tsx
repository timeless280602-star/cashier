import { LOOK_BOOT_SCRIPT } from '@/lib/look-boot';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { Providers } from '@/components/providers';
import './globals.css';

// Fonts are vendored (latin subset, SIL OFL 1.1, see fonts/OFL.txt) so builds never depend on
// reaching Google Fonts: a bad response there broke CI once and would break an offline VPS build.
const plex = localFont({ src: './fonts/IBMPlexSans-Variable-latin.woff2', weight: '400 700', variable: '--font-plex', display: 'swap' });
const manrope = localFont({ src: './fonts/Manrope-Variable-latin.woff2', weight: '600 800', variable: '--font-manrope', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'TENANT OS', template: '%s · TENANT OS' },
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
  appleWebApp: { capable: true, title: 'TENANT OS', statusBarStyle: 'black-translucent' },
};
export const viewport: Viewport = { themeColor: '#202622', width: 'device-width', initialScale: 1 };

// Applies the saved theme before paint so there is no flash of the wrong mode. Light is the default.
const themeScript = LOOK_BOOT_SCRIPT;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={`${plex.variable} ${manrope.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-screen">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
