import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Sans, Manrope } from 'next/font/google';
import { Providers } from '@/components/providers';
import './globals.css';

const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex', display: 'swap' });
const manrope = Manrope({ subsets: ['latin'], weight: ['600', '700', '800'], variable: '--font-manrope', display: 'swap' });

export const metadata: Metadata = { title: { default: 'TENANT OS', template: '%s · TENANT OS' } };
export const viewport: Viewport = { themeColor: '#202622', width: 'device-width', initialScale: 1 };

// Applies the saved theme before paint so there is no flash of the wrong mode. Light is the default.
const themeScript = `try{if(localStorage.getItem('tos-theme')==='dark')document.documentElement.classList.add('dark')}catch(e){}`;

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
