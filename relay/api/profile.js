import { randomUUID } from 'node:crypto';
import { redis } from './_lib.js';

// Apple configuration profile (macOS / iPhone / iPad): system-wide encrypted DNS
// through this account's filter. Install: open the link, then System Settings →
// Profiles (Mac) or Settings → Profile Downloaded (iPhone).
export default async function handler(req, res) {
  const id = new URL(req.url, 'http://x').searchParams.get('id') ?? '';
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(id) || !(await redis('EXISTS', `acct:${id}`))) return res.status(404).end();
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  const proto = host?.startsWith('localhost') ? 'http' : 'https';
  const dohUrl = `${proto}://${host}/dns/${id}`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>app.nikao.dns.${id}</string>
      <key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
      <key>PayloadDisplayName</key><string>Nikao DNS filter</string>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>${dohUrl}</string>
      </dict>
      <key>ProhibitDisablement</key><true/>
    </dict>
  </array>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>app.nikao.profile.${id}</string>
  <key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
  <key>PayloadDisplayName</key><string>Nikao protection</string>
  <key>PayloadDescription</key><string>Filters DNS on this device with your Nikao blocks (adult content, SafeSearch, your lists).</string>
  <key>PayloadOrganization</key><string>Nikao</string>
</dict>
</plist>`;
  res.setHeader('Content-Type', 'application/x-apple-aspen-config');
  res.setHeader('Content-Disposition', 'attachment; filename="nikao.mobileconfig"');
  res.status(200).end(xml);
}
