// The link a partner gets on WhatsApp. The partner view is in the Android app: this page only opens it.
const PLAY = 'https://play.google.com/apps/internaltest/4700346625863226721';

export const metadata = { title: 'Nikao partner invite' };

export default async function Partner({ searchParams }) {
  const invite = String((await searchParams).invite ?? '');
  const ok = /^[\w-]{10,64}$/.test(invite); // only a token goes into the app link
  return (
    <div className="center">
      <div className="box">
        <img src="/icon.svg" alt="" />
        <h1>{ok ? 'You are invited as a partner' : 'This invite link is not complete'}</h1>
        {ok && (
          <>
            <p className="muted">Open the invite in the Nikao app on your Android phone.</p>
            <a className="btn" href={`nikao://partner?invite=${invite}`}>Open in Nikao</a>
            <a className="btn ghost" href={PLAY}>Get the app first</a>
          </>
        )}
      </div>
    </div>
  );
}
