'use client';

import { useCallback, useEffect, useState } from 'react';

// Nikao's admin: for the owner of the app, over every end user. Every call goes to the relay's admin API,
// which checks the token from the password on each call; this page only shows what it returns.
const NAV = [['overview', 'Overview'], ['whatsapp', 'WhatsApp'], ['requests', 'Requests'], ['users', 'Users'], ['suggestions', 'Suggestions'], ['global', 'Global lists'], ['catalog', 'Block lists'], ['safety', 'Safety agent']];

const when = (t) => (t ? new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const ago = (t) => {
  if (!t) return 'Never';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

async function post(path, body) {
  const res = await fetch(`/api/account/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export default function Admin() {
  const [me, setMe] = useState(undefined); // undefined: not read yet; null: signed out; { token }
  const [error, setError] = useState('');
  const [view, setView] = useState('overview');
  const [requests, setRequests] = useState(0);

  useEffect(() => {
    setMe(JSON.parse(sessionStorage.getItem('nikaoAdmin') ?? 'null')); // gone when the tab closes
    const read = () => setView(NAV.some(([k]) => k === location.hash.slice(1)) ? location.hash.slice(1) : 'overview');
    read();
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);

  const signOut = useCallback((why = '') => {
    sessionStorage.removeItem('nikaoAdmin');
    setMe(null);
    setError(why);
  }, []);
  // Every admin call: the account goes with it, and a refusal signs the page out.
  const api = useCallback(async (path, body = {}) => {
    try {
      return await post(path, { admin: me.token, ...body });
    } catch (e) {
      if (e.message === 'Admins only.') signOut('Sign in again.'); // the token lasts 12 hours
      throw e;
    }
  }, [me, signOut]);

  if (me === undefined) return null;
  if (!me) return <SignIn error={error} onDone={(m) => (sessionStorage.setItem('nikaoAdmin', JSON.stringify(m)), setError(''), setMe(m))} onError={setError} />;

  const Page = { overview: Overview, whatsapp: WhatsApp, requests: Requests, users: Users, suggestions: Suggestions, global: GlobalLists, catalog: Catalog, safety: Safety }[view];
  return (
    <div className="shell">
      <aside>
        <div className="brand"><img src="/icon.svg" alt="" />Nikao admin</div>
        {NAV.map(([k, label]) => (
          <button key={k} className="nav" aria-current={view === k} onClick={() => (location.hash = k)}>
            {label}
            {k === 'requests' && requests > 0 && <span className="badge">{requests}</span>}
          </button>
        ))}
        <div className="who"><a href="#" onClick={(e) => (e.preventDefault(), signOut())}>Sign out</a></div>
      </aside>
      <main><Page key={view} api={api} go={(k) => (location.hash = k)} onRequests={setRequests} /></main>
    </div>
  );
}

function SignIn({ error, onDone, onError }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    await post('admin', { op: 'login', password }).then(onDone, (err) => onError(err.message));
    setBusy(false);
  };
  return (
    <div className="center">
      <form className="box" onSubmit={submit}>
        <img src="/icon.svg" alt="" />
        <h1>Nikao admin</h1>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Admin password" autoComplete="current-password" autoFocus />
        {error && <div className="msg" role="alert">{error}</div>}
        <button className="btn" disabled={busy || !password}>Sign in</button>
      </form>
    </div>
  );
}

/** Loads one thing from the admin API; `reload` loads it again. */
function useLoad(get, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => get().then((d) => (setData(d), setError('')), (e) => setError(e.message)), deps);
  useEffect(() => void reload(), [reload]);
  return [data, error, reload, setData];
}
const Head = ({ title, lead }) => (<><h1>{title}</h1>{lead && <p className="lead">{lead}</p>}</>);
const Wait = ({ data, error }) => (error ? <div className="msg" role="alert">{error}</div> : !data ? <div className="empty">Loading…</div> : null);
const Dot = ({ tone = '', label }) => <span className={`dot ${tone}`} role={label ? 'img' : undefined} aria-label={label} />;

const WA = { ready: ['on', 'Connected'], qr_ready: ['warn', 'Scan the QR code'], initializing: ['', 'Starting'], authenticating: ['', 'Linking'], created: ['warn', 'Not started'], disconnected: ['warn', 'Disconnected'], failed: ['warn', 'Failed'] };
function waState(w) {
  if (!w) return ['', 'Checking'];
  if (w.configured === false) return ['warn', 'Not set up'];
  if (w.reachable === false) return ['warn', 'Server not reachable'];
  return WA[w.status] ?? ['warn', w.error ? 'Error' : w.status ?? 'Unknown'];
}

function Overview({ api, go, onRequests }) {
  const [list] = useLoad(() => api('admin', { op: 'list' }), [api]);
  const [users] = useLoad(() => api('admin', { op: 'users' }).then((r) => r.users), [api]);
  const [sugg] = useLoad(() => api('suggest', { op: 'suggestions' }).then((r) => r.suggestions), [api]);
  const [wa] = useLoad(() => api('admin', { op: 'whatsapp' }), [api]);
  useEffect(() => { if (list) onRequests(list.requests.length); }, [list]);
  const [tone, label] = waState(wa);
  const g = list?.global;
  const week = Date.now() - 7 * 86_400_000;
  const Tile = ({ to, n, l, dot }) => (
    <button className="tile" onClick={() => go(to)}>
      <div className="n">{n ?? '–'}</div>
      <div className="l">{dot != null && <Dot tone={dot} />}{l}</div>
    </button>
  );
  return (
    <>
      <Head title="Overview" lead="What Nikao holds and what needs you." />
      <div className="tiles">
        <Tile to="whatsapp" n={label} l="WhatsApp" dot={tone} />
        <Tile to="requests" n={list?.requests.length} l="Requests to review" dot={list?.requests.length ? 'warn' : 'on'} />
        <Tile to="users" n={users?.length} l="Accounts" />
        <Tile to="users" n={users?.filter((u) => u.created > week).length} l="New this week" />
        <Tile to="users" n={users?.filter((u) => u.hasPartner).length} l="With a partner" />
        <Tile to="users" n={users?.filter((u) => u.seen > Date.now() - 86_400_000).length} l="Phones seen today" />
        <Tile to="suggestions" n={sugg?.length} l="Block suggestions" />
        <Tile to="global" n={g && g.blocks.block + g.blocks.blockKeywords + g.blocks.blockApps} l="Global blocks" />
        <Tile to="global" n={g && g.allow.length + g.allowKeywords.length} l="Global allows" />
      </div>
    </>
  );
}

function WhatsApp({ api }) {
  const [w, error, reload, setW] = useLoad(() => api('admin', { op: 'whatsapp' }), [api]);
  const [busy, setBusy] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  // The QR changes about every 20 s, and a scan changes the state: keep the page fresh.
  useEffect(() => {
    const t = setInterval(() => document.hidden || reload(), 5000);
    return () => clearInterval(t);
  }, [reload]);
  const act = (op) => async () => {
    setBusy(op);
    setW(await api('admin', { op }).catch((e) => ({ configured: true, reachable: true, error: e.message })));
    setBusy('');
  };
  const test = async () => {
    setBusy('test');
    setNote(await api('admin', { op: 'whatsapp-test', phone: phone.replace(/[\s-]/g, '') }).then(() => 'Sent.', (e) => e.message));
    setBusy('');
  };
  const [tone, label] = waState(w);
  const up = w && w.configured !== false && w.reachable !== false;
  return (
    <>
      <Head title="WhatsApp" lead="The WhatsApp account that sends partner codes and alerts." />
      <Wait data={w} error={error} />
      {w && (
        <div className="card">
          <div className="row"><Dot tone={tone} /><span className="strong grow">{label}</span>{w.phone && <span className="muted">{w.phone}</span>}</div>
          {w.error && <div className="msg">{w.error}</div>}
          {w.configured === false && <p className="muted">Set OPENWA_BASE_URL and OPENWA_API_KEY on the relay (OPENWA_SESSION is optional: the session name, default "nikao").</p>}
          {w.reachable === false && <p className="muted">The relay cannot reach the OpenWA server. Check that it runs and that OPENWA_BASE_URL is an address the relay can reach.</p>}
          {/* Only an image that the OpenWA server made: never a link from elsewhere. */}
          {w.qr?.startsWith('data:image/') && (
            <div className="stack">
              <img className="qr" src={w.qr} alt="WhatsApp link QR code" />
              <p className="muted">On the phone with the Nikao number: WhatsApp → Linked devices → Link a device. The code refreshes by itself.</p>
            </div>
          )}
          {w.configured !== false && (
            <div className="row">
              {up && !['ready', 'qr_ready', 'initializing', 'authenticating'].includes(w.status) && <button className="btn" disabled={!!busy} onClick={act('whatsapp-start')}>Connect</button>}
              {up && <button className="btn ghost" disabled={!!busy} onClick={act('whatsapp-restart')}>Restart the session</button>}
              <button className="btn ghost" disabled={!!busy} onClick={reload}>Check again</button>
            </div>
          )}
        </div>
      )}
      {w?.status === 'ready' && (
        <>
          <h2>Send a test message</h2>
          <div className="card">
            <div className="row">
              <div className="grow"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+370 612 34567" aria-label="Phone number for the test message" /></div>
              <button className="btn" disabled={!!busy || !phone.trim()} onClick={test}>Send</button>
            </div>
            <span className="small muted" role="status">{busy === 'test' ? 'Sending…' : note}</span>
          </div>
        </>
      )}
    </>
  );
}

function Requests({ api, onRequests }) {
  const [d, error, reload] = useLoad(() => api('admin', { op: 'list' }), [api]);
  useEffect(() => { if (d) onRequests(d.requests.length); }, [d]);
  return (
    <>
      <Head title="Requests" lead="Exceptions that users asked for. The partner decides; you can deny one before it applies." />
      <Wait data={d} error={error} />
      {d && (d.requests.length ? <div className="stack">{d.requests.map((r) => <Request key={r.id} r={r} api={api} onDone={reload} />)}</div> : <div className="empty">Nothing to review.</div>)}
      {d && (
        <>
          <h2>Changes that users approved themselves (no partner)</h2>
          {d.selfLog.length ? (
            <div className="tablewrap"><table>
              <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
              <tbody>{d.selfLog.map((x, i) => <tr key={i}><td>{when(x.at)}</td><td>{x.email || 'No sign-in'}</td><td>{x.reasons.join(', ')}</td></tr>)}</tbody>
            </table></div>
          ) : <div className="empty">None yet.</div>}
        </>
      )}
    </>
  );
}
function Request({ r, api, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = (approve) => async () => {
    setBusy(true);
    setError('');
    try { await api('admin', { op: 'decide', reqId: r.id, approve, note: note.trim() }); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  };
  const old = r.status === 'pending-admin'; // before partners decided on their own
  return (
    <div className="card">
      <div className="row"><span className="strong grow">{r.kind === 'domain' ? `Site: ${r.value}` : `Word: "${r.value}"`}</span><span className="muted small">{when(r.created)}</span></div>
      <div className="muted small">{[r.user?.email || 'No sign-in', r.user?.hasPartner ? 'has a partner' : 'no partner', old ? 'waits for you' : 'waits for the partner'].join(' · ')}</div>
      <div>{r.reason}</div>
      <input type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Note to the user (optional)" aria-label="Note to the user" />
      <div className="row">
        {old && <button className="btn" disabled={busy} onClick={decide(true)}>Approve</button>}
        <button className="btn ghost" disabled={busy} onClick={decide(false)}>Deny</button>
      </div>
      {error && <div className="msg" role="alert">{error}</div>}
    </div>
  );
}

const FILTERS = [['all', 'All accounts'], ['partner', 'With a partner'], ['nopartner', 'No partner'], ['signedin', 'Signed in with Google'], ['silent', 'No check-in for a day'], ['partners', 'Is a partner of someone']];
function Users({ api }) {
  const [users, error] = useLoad(() => api('admin', { op: 'users' }).then((r) => r.users), [api]);
  const [q, setQ] = useState('');
  const [f, setF] = useState('all');
  const day = Date.now() - 86_400_000;
  const keep = { all: () => true, partner: (u) => u.hasPartner, nopartner: (u) => !u.hasPartner, signedin: (u) => !!u.email, silent: (u) => u.seen < day, partners: (u) => u.watching > 0 }[f];
  const shown = (users ?? []).filter((u) => keep(u) && (!q.trim() || `${u.email} ${u.id}`.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <>
      <Head title="Users" lead="Every account. Nikao keeps no names and no browsing history." />
      <Wait data={users} error={error} />
      {users && (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <div className="grow"><input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by email or account id" aria-label="Search accounts" /></div>
            <select value={f} onChange={(e) => setF(e.target.value)} aria-label="Filter accounts">{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <span className="muted small">{shown.length} of {users.length}</span>
          </div>
          {shown.length ? (
            <div className="tablewrap"><table>
              <thead><tr><th>Account</th><th>Joined</th><th>Partner</th><th>Strict</th><th className="num">Blocks</th><th>Filters on</th><th>Last check-in</th></tr></thead>
              <tbody>{shown.map((u) => (
                <tr key={u.id}>
                  <td>{u.email || <span className="muted">No sign-in · {u.id}</span>}{u.watching > 0 && <span className="muted small"> · partner of {u.watching}</span>}</td>
                  <td>{when(u.created)}</td>
                  <td><Dot tone={u.hasPartner ? 'on' : ''} label={u.hasPartner ? 'Has a partner' : 'No partner'} /></td>
                  <td><Dot tone={u.strict ? 'on' : ''} label={u.strict ? 'Strict mode on' : 'Strict mode off'} /></td>
                  <td className="num">{u.blocks}</td>
                  <td className="small muted">{u.filters.join(', ')}</td>
                  <td>{ago(u.seen)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <div className="empty">No accounts here.</div>}
        </>
      )}
    </>
  );
}

const KIND = { site: 'Site', keyword: 'Word', app: 'App' };
function Suggestions({ api }) {
  const [list, error, reload] = useLoad(() => api('suggest', { op: 'suggestions' }).then((r) => r.suggestions), [api]);
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState('');
  const act = (op, item) => async () => {
    setBusy(item);
    setFailed('');
    await api('suggest', { op, item }).then(reload, (e) => setFailed(e.message));
    setBusy('');
  };
  return (
    <>
      <Head title="Suggestions" lead="What users block for themselves, counted by accounts with no names. Block one for everyone, or dismiss it." />
      <Wait data={list} error={error || failed} />
      {list && (list.length ? (
        <div className="tablewrap"><table>
          <thead><tr><th>Kind</th><th>Value</th><th className="num">People</th><th>First seen</th><th /></tr></thead>
          <tbody>{list.map((s) => (
            <tr key={s.item}>
              <td>{KIND[s.type] ?? s.type}</td><td>{s.value}</td><td className="num">{s.count}</td><td>{when(s.firstSeen)}</td>
              <td><div className="row">
                <button className="btn" disabled={busy === s.item} onClick={act('promote', s.item)}>Block for everyone</button>
                <button className="btn ghost" disabled={busy === s.item} onClick={act('dismiss', s.item)}>Dismiss</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <div className="empty">No suggestions.</div>)}
    </>
  );
}

const LISTS = [['block', 'Blocked sites', 'One site or pattern a line: example.com or *.x.com/*nsfw*'], ['blockKeywords', 'Blocked words', 'Blocked in addresses, searches and typed text'], ['blockApps', 'Blocked apps', 'App ids: com.example.app'],
  ['allow', 'Allowed sites', 'False positives. Allowed over every filter'], ['allowKeywords', 'Allowed words', 'The word is dropped from every filter']];
const lines = (t) => t.split('\n').map((x) => x.trim()).filter(Boolean);
// The relay never sends the blocks back: their boxes only add, and empty themselves once saved.
const isBlock = (k) => k.startsWith('block');
function GlobalLists({ api }) {
  const [d, error] = useLoad(() => api('admin', { op: 'list' }), [api]);
  const [g, setG] = useState(null); // allows in full, blocks as counts
  const [text, setText] = useState(null);
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    if (!d) return;
    setG(d.global);
    setText(Object.fromEntries(LISTS.map(([k]) => [k, isBlock(k) ? '' : d.global[k].join('\n')])));
  }, [d]);
  // Saves one box when you leave it.
  const save = async (k) => {
    const value = lines(text[k]);
    if (isBlock(k) ? !value.length : value.join('\n') === g[k].join('\n')) return;
    setMsg({ text: 'Saving…' });
    try {
      const next = (await api('admin', { op: 'global', global: { [k]: value } })).global; // cleaned by the relay
      const added = isBlock(k) && next.blocks[k] - g.blocks[k];
      setG(next);
      setText((t) => ({ ...t, [k]: isBlock(k) ? '' : next[k].join('\n') }));
      setMsg({ ok: true, text: `${isBlock(k) ? (added ? `Added ${added}.` : 'Nothing new: already there or not valid.') : 'Saved.'} Devices get it within about 10 minutes.` });
    } catch (e) { setMsg({ text: e.message }); }
  };
  return (
    <>
      <Head title="Global lists" lead="Extra blocks and allows for every device, on top of the built-in lists. Each box saves when you leave it." />
      <Wait data={text} error={error} />
      {text && (
        <>
          {msg && <div className={`msg ${msg.ok ? 'ok' : ''}`} role="status">{msg.text}</div>}
          {LISTS.map(([k, title, hint]) => (
            <div key={k}>
              <h2>{title} · {isBlock(k) ? g.blocks[k] : lines(text[k]).length}</h2>
              <div className="stack">
                <textarea value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} onBlur={() => save(k)} spellCheck={false} aria-label={title}
                  placeholder={isBlock(k) ? 'Add new ones, one a line' : undefined} />
                <span className="muted small">{hint}{isBlock(k) && '. Hidden once saved: you can add, never see or remove.'}</span>
              </div>
            </div>
          ))}
        </>
      )}
    </>
  );
}

const List = ({ title, items }) => (items?.length ? <div><div className="muted small">{title} · {items.length}</div><div className="mono">{items.join(', ')}</div></div> : null);
const Links = ({ title, urls }) => (urls?.length ? (
  <div><div className="muted small">{title} · {urls.length}</div><div className="stack small">{urls.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer">{u}</a>)}</div></div>
) : null);
const Fold = ({ title, right, children }) => (<details><summary><span className="strong">{title}</span><span className="muted">{right}</span></summary><div className="body">{children}</div></details>);

/** Everything a device blocks, as the devices download it (GET /api/catalog), with the community lists such as HaGeZi. */
function Catalog() {
  const [c, error] = useLoad(() => fetch('/api/catalog').then((r) => r.json()), []);
  return (
    <>
      <Head title="Block lists" lead="What every device blocks. These lists change with a relay deploy (shared/lists.js); the global lists change at once." />
      <Wait data={c} error={error} />
      {c && (
        <>
          <h2>Categories</h2>
          {Object.entries(c.CATEGORIES).map(([k, x]) => (
            <Fold key={k} title={x.name} right={`${x.domains?.length ?? 0} sites · ${(x.keywords?.length ?? 0) + (x.words?.length ?? 0)} words · ${x.apps?.length ?? 0} apps · ${c.CATEGORY_LISTS[k]?.length ?? 0} lists`}>
              <p className="muted">{x.description}</p>
              <Links title="Community lists, on with the category" urls={c.CATEGORY_LISTS[k]} />
              <List title="Sites" items={x.domains} /><List title="Keywords" items={x.keywords} /><List title="Whole words" items={x.words} />
              <List title="Patterns" items={x.patterns} /><List title="Never matched" items={x.except} /><List title="Apps" items={x.apps} /><List title="Store words" items={x.store} />
            </Fold>
          ))}
          <h2>List subscriptions that an account can add</h2>
          <div className="tablewrap"><table><tbody>{c.LIST_PRESETS.map((l) => <tr key={l.url}><td>{l.name}</td><td><a href={l.url} target="_blank" rel="noreferrer">{l.url}</a></td></tr>)}</tbody></table></div>
          <h2>DNS resolvers</h2>
          <div className="tablewrap"><table>
            <thead><tr><th>Resolver</th><th>DoH address</th><th>Plain DNS</th></tr></thead>
            <tbody>{Object.entries(c.UPSTREAMS).map(([k, u]) => <tr key={k}><td>{u.name}</td><td>{u.doh}</td><td>{u.ip}</td></tr>)}</tbody>
          </table></div>
          <h2>Always-on guards</h2>
          <Fold title="SafeSearch" right={`${Object.keys(c.SAFE_SEARCH).length} search engines`}>{Object.entries(c.SAFE_SEARCH).map(([to, hosts]) => <List key={to} title={`Sent to ${to}`} items={hosts} />)}</Fold>
          <Fold title="YouTube Restricted Mode" right={`${c.YOUTUBE_HOSTS.length} hosts`}><List title="Hosts" items={c.YOUTUBE_HOSTS} /></Fold>
          <Fold title="Install guard" right={`${c.INSTALL_GUARD.domains?.length ?? 0} sites`}>{Object.entries(c.INSTALL_GUARD).map(([k, v]) => (Array.isArray(v) ? <List key={k} title={k} items={v} /> : null))}</Fold>
          <Fold title="Browsers that Nikao reads on Android" right={`${Object.keys(c.ANDROID_BROWSERS).length} browsers`}><List title="App ids" items={Object.keys(c.ANDROID_BROWSERS)} /></Fold>
          <Fold title="Sign-in pages where keywords do not apply" right={`${c.KEYWORD_FREE_HOSTS.length} hosts`}><List title="Hosts" items={c.KEYWORD_FREE_HOSTS} /></Fold>
        </>
      )}
    </>
  );
}

const ASKS = [
  'Run a safety check and explain what failed.',
  'Pentest my filter: find obscure adult sites and proxies that still get through, then lock them down.',
  'Search for new web proxies and DNS-over-HTTPS sites and block any that are open.',
  'Test misspelled searches for adult terms and block the ones that work.',
];
/** The safety agent: Claude over MCP tests the filter and adds blocks. It is for the admin only. */
function Safety() {
  return (
    <>
      <Head title="Safety agent" lead="Claude connects to Nikao over MCP on your computer. It audits, pentests with web search and adds blocks. It can never loosen anything." />
      <h2>Connect Claude Code</h2>
      <div className="card"><div className="mono">claude mcp add nikao -- node /path/to/nikao-desktop/desktop/mcp.js</div></div>
      <h2>Then ask</h2>
      <div className="stack">{ASKS.map((a) => <div key={a} className="card">{a}</div>)}</div>
    </>
  );
}
