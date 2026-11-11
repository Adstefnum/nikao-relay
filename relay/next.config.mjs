import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The shared engine (../shared, a git submodule) is outside this folder: Next must trace and bundle it.
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @type {import('next').NextConfig} */
export default {
  outputFileTracingRoot: repo,
  turbopack: { root: repo },
  experimental: { externalDir: true },
  async redirects() {
    return [{ source: '/privacy.html', destination: '/privacy', permanent: true }]; // old links
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/', destination: '/index.html' }, // the landing page is one static file (public/index.html)
        { source: '/privacy', destination: '/privacy.html' }, // also one static file
        { source: '/dns/:id', destination: '/api/dns?id=:id' }, // DNS over HTTPS, one address an account
      ],
    };
  },
};
