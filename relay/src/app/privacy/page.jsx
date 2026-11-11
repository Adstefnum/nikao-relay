// The privacy policy. The Play Store listing and the app (Devices and sync) link to this page.
export const metadata = { title: 'Nikao privacy policy' };

export default function Privacy() {
  return (
    <main className="doc">
      <h1>Nikao privacy policy</h1>
      <p>Last updated: 11 November 2026</p>
      <p>Nikao is a blocker that you install on your own devices to stay away from pornography and the ways around a filter. This page says what Nikao reads, what it keeps and what it sends.</p>

      <h2>On your phone</h2>
      <ul>
      <li><b>Accessibility service.</b> Nikao reads the address bar of supported browsers, the text on the screen and the name of the open app. It does this only to compare them with your block rules and to close blocked pages, apps, searches and settings screens. This text stays on the phone. Nikao does not record, store or send it.</li>
      <li><b>VPN service (DNS filter).</b> Nikao runs a local VPN that only answers DNS lookups. It blocks the domains in your rules and sends the other lookups, encrypted, to the family DNS resolver you chose (for example Cloudflare for Families). Nikao does not route, read or log your other traffic.</li>
      <li><b>Notification access.</b> Nikao removes notifications with explicit text. It does not store or send notification content.</li>
      <li><b>Block history.</b> When Nikao blocks something, it keeps only the time and the name of the rule (for example &quot;Adult content&quot;). It never keeps the site, the search or the app.</li>
      <li><b>App time.</b> Minutes per app per day, kept on the phone for 14 days, for the Insights screen and time limits.</li>
      <li><b>Location.</b> Only if you make a block for a place: Nikao checks if you are at that place. Your location is not stored or sent.</li>
      </ul>

      <h2>Your account (optional sync)</h2>
      <ul>
      <li>Without a sign-in, your account is anonymous: no name and no email. Other devices join it with a private link code.</li>
      <li>If you sign in with Google, Nikao keeps your Google account id and your email address, so that your devices find the same account. Nikao does not read anything else from your Google account.</li>
      <li>The Nikao server keeps your block rules, lock settings and onboarding answers (your goals, your partner's phone number, chosen verses and cooldown length). Nikao does not ask for or keep any names, so other devices can use them. The account key is stored encrypted.</li>
      <li>For your accountability partner, the server counts blocked tries per week by rule name and per day. It never receives the site, search or app.</li>
      </ul>

      <h2>Your accountability partner</h2>
      <p>If you add a partner, Nikao sends them WhatsApp messages: a code to confirm, a message when you loosen your blocks, a message when you ask for help, a weekly summary of blocked tries by rule, and an alert on your 3rd blocked try in a day (only the count, never the site or search). Your partner can reply STOP at any time.</p>

      <h2>What Nikao does not do</h2>
      <ul>
      <li>No ads, no analytics, no tracking, and no sale of data.</li>
      <li>No browsing history is stored or sent.</li>
      </ul>

      <h2>Service providers</h2>
      <p>Vercel (server hosting), MongoDB Atlas (database), Google (sign-in), a WhatsApp gateway (partner messages) and the DNS resolver you choose.</p>

      <h2 id="delete">Delete your Nikao account</h2>
      <p>To delete your Nikao account and its data:</p>
      <ol>
      <li>Email <a href="mailto:stephen.adesinajobs@gmail.com?subject=Delete%20my%20Nikao%20account">stephen.adesinajobs@gmail.com</a> with the subject &quot;Delete my Nikao account&quot; and the first part of your link code (before the dot, under Devices and sync). Never send the whole code.</li>
      <li>We reply to confirm, and delete the account within 30 days.</li>
      </ol>
      <p>We delete: the account, the policy (blocks, lock, partner), your onboarding answers and the blocked-try counts. We keep nothing. To remove only one device, unlink it in Devices and sync; the data on that phone stays on that phone until you uninstall Nikao.</p>
    </main>
  );
}
