import type { Metadata } from 'next';
import './guest.css';

// Guest pages carry secret tokens in their URL: never index them, never leak them in a Referer.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function GuestLayout({ children }: { children: React.ReactNode }) {
  return <div className="gst">{children}</div>;
}
