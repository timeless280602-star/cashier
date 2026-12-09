import path from 'node:path';
import type { NextConfig } from 'next';

// The browser only ever talks to the web origin; /api/* is proxied to the API service,
// so session cookies stay first-party and no CORS is needed.
// Rewrites are resolved at build time: the Docker build passes API_INTERNAL_URL=http://api:4000.
const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  transpilePackages: ['@tenant-os/contracts', '@tenant-os/domain'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};
export default config;
