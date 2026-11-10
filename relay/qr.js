// Writes the current WhatsApp link QR for the local OpenWA session to qr.png and opens it.
// Scan from WhatsApp → Linked devices → Link a device. The QR refreshes about every 20s; rerun if it expires.
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

process.loadEnvFile?.(new URL('.env.local', import.meta.url).pathname);
const { OPENWA_BASE_URL, OPENWA_SESSION, OPENWA_API_KEY } = process.env;
const res = await fetch(`${OPENWA_BASE_URL}/api/sessions/${OPENWA_SESSION}/qr`, { headers: { 'X-API-Key': OPENWA_API_KEY } });
const { qrCode, message } = await res.json();
if (!qrCode) {
  console.log(message ?? 'No QR. The session may already be linked, or not started.');
  process.exit(0);
}
const out = new URL('qr.png', import.meta.url).pathname;
writeFileSync(out, Buffer.from(qrCode.split(',')[1], 'base64'));
console.log(`QR written to ${out}`);
if (process.platform === 'darwin') execFileSync('open', [out]);
