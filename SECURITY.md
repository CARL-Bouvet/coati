# Security

## Reporting a vulnerability

Use GitHub's private reporting: repo **Security** tab → **Report a vulnerability**, or directly
[github.com/CARL-Bouvet/coati/security/advisories/new](https://github.com/CARL-Bouvet/coati/security/advisories/new).
Reports are visible only to maintainers. Please don't open a public issue for a vulnerability.

Useful in a report: version (or commit), OS and browser, reproduction steps, and what an attacker
gains.

## Scope and trust boundary

Coati is a browser extension plus a local program (the broker) that talks to your own model.
The trust boundary is your user account on the machine, not a process: any program running under
your account can talk to the broker, and an administrator of the machine can read its key. Coati
does not defend against either. Page content is untrusted by construction.

## What Coati protects

**Pairing.** The browser launches a native host for Coati's own extension id only; it hands the
extension a key drawn fresh each time the broker starts (file mode 0600). The key never crosses
the connection: both sides prove they hold it with a mutual challenge (`docs/PROTOCOL.md`,
"Handshake `v: 2`"). The broker ignores anything from a connection that has not made the proof,
and allows 16 unproven connections at once. The extension keeps the key in session storage only.
A browser installed as a Snap or a Flatpak cannot start the native host outside its sandbox: the
broker copies itself, a launcher, the manifest and the key (0600, in a 0700 folder) into the folder
of each Chromium-family Snap or Flatpak browser it finds, rewrites the key copy at each start and
deletes it when it stops. No Flatpak permission is changed.

**Local program.**
- Listens on `127.0.0.1` only. A request with the wrong `Host`, or with a missing or foreign
  `Origin`, is refused with 403 before the WebSocket upgrade. `GET /oauth/callback` and
  `GET /auth/callback` (the browser's return from the OpenRouter and ChatGPT sign-ins) are the
  two exceptions to the `Origin` rule; `Host` and the connecting user are still checked.
- On Linux, the connecting process must belong to your user.
- Accepts a closed set of typed JSON messages; anything else is rejected, never executed.
- Model credentials stay in the broker's config on your machine. The extension never holds them.
  Each online service has its own key, bound to that service's origin and sent only there;
  switching service keeps the keys, and the broker never sends a key back to the extension.
  Config and key files are written 0600, in folders set to 0700 (not applicable on Windows, see
  below).
- A ChatGPT sign-in stores its access and refresh tokens in clear in `chatgpt-auth.json`, next to
  `config.json` in the same folder (mode 0600, like the keys). "Sign out" asks OpenAI to revoke the
  refresh token before deleting it. `--uninstall --purge` deletes the file without revoking
  anything: sign out in Coati first, or the session stays open on OpenAI's side.

**Extension.**
- Never reads a password field's value. Dev-level reading drops every field value, scripts,
  styles and comments.
- Never builds page-sourced HTML: answers are rendered node by node.
- Permissions: `sidePanel`, `activeTab`, `storage`, `scripting`, `alarms`, `favicon`,
  `nativeMessaging`, `search` at install (no `tabs`, no `contextMenus`); "all sites" is optional
  and asked at the first feature that needs it.
- The background script accepts internal messages only from the extension's own pages.

**What the model can do.** Page text is sent as fenced data, never as instructions.
- *Read on demand.* The model gets the page only when it asks for it; every answer says whether
  the page was read.
- *Search.* The model may search in your browser's default engine (up to 4 searches, 6 opened
  pages per question). Once a page has been read in the conversation, each search first shows its
  full query on a card with Allow / Refuse; a refused search is not run. Before any read,
  searches run without asking.
- *Open guard.* A result page is opened only if it is `http(s)`, not a local or private address
  (except at dev level), and the model can only pick results the broker numbered. After loading,
  the page is read only if its final address passes the same guard and stays on the result's own
  site.
- *Links.* A link in an answer is clickable only if it is `https` to a domain name (no IP, port or
  `user@`), with its domain shown beside it (`xn--…` for look-alike scripts). Once the
  conversation has read or searched anything, only links found in the sources or the current page
  stay clickable, compared in full (fragment included). A link whose domain is named in a page
  title sent with a question is never "from memory". A domain imitating a source, or a label
  reading as another domain, stays text. With nothing read, a link is clickable but marked "from memory, check it".
  A link opens only when you click it, in a new tab. Rules: `docs/DECISIONS.md` (T61).
- *Show.* The model can point at an element; Coati only highlights it. It never clicks, types,
  pays, sends, deletes, publishes or signs in.

## Privacy

- Your question, the page text or HTML the model asked for, the last 10 exchanges of the
  conversation and any image you attach go to the model you chose. With a local model (Ollama)
  they stay on your machine; with an online provider they go to that provider.
- Search queries go to your browser's default search engine. Opened result pages are fetched by
  your browser.
- Without a question, the broker sends an online service you set up only requests that list its
  models or test its key, with that service's key: for the service in use when the panel opens or
  comes back to the front (at most every 10 s), for every service you set up when the model menu,
  Settings or the welcome page opens. After a Gemini or OpenRouter key is saved, and on « Check the
  models again », it asks each free model a one-word question (OpenRouter: every price field at
  zero; Gemini, which publishes no prices: every listed model).
- The broker's log (Linux: your user journal; macOS: `~/Library/Logs/Coati/`) records outcomes,
  durations, the method, host and path of each request to a service, HTTP statuses with the
  service's error code and type, and the model check's verdicts. It never records questions, page
  content, answers, keys or the services' error messages.
- Before dev-level HTML goes to an online model, Coati warns if it finds API keys, card numbers
  or IBANs. It never masks anything.
- No telemetry, no analytics, no server of ours. The extension page may only connect to the local
  program.
- The conversation is kept in the browser's local storage, in clear, for 30 days by default
  (adjustable in settings). No secret is stored there.

## Known limits

- The sensitive-data warning covers only dev-level HTML sent to an online model. Text level,
  screenshots and opened pages are not scanned.
- A result page is read with your browser's cookies, on the result's own site only.
- Once you allow a search, the choice of pages the model opens can still carry a few bits to a
  site that sees the visits.
- The conversation is shared across sites and replayed to the model on each question. Clear it to
  separate contexts.
- A page can make the model relay instructions (a command to run, a link shown as text). Coati
  does not detect them; check commands and links before using them.
- Dev mode sends hidden text and attributes (`title`, `alt`, `aria-*`…) to the model and lifts
  the local-address block of the open guard. You confirm it once and accept the risk.
- Text-level reading skips near-zero font, clipped, off-screen and same-colour text. This
  reduces hidden text; it does not stop it.
- Any process of your user account can talk to the broker. This is the trust boundary above.
- Only Linux checks the connecting user. On macOS and Windows the key file's permissions are the
  remaining protection, and another local account can fill the 16 unauthenticated slots and
  block pairing.
- On Windows, the installer sets the ACL on the data and config folders (your account, `SYSTEM`,
  Administrators); Coati does not re-check it afterwards. Moving the profile or editing
  permissions by hand can expose the key.
- Traffic between the extension and the broker is `ws://`, readable only by your user or root.
- The key copy in a Snap or Flatpak browser's folder can be read by anything running inside that
  browser's sandbox, which can then pass the handshake as the extension does. The copy goes to
  every Chromium-family Snap or Flatpak browser found, whether or not Coati is installed in it.
- Legacy pairing is off by default, a last resort for a browser the broker cannot link. When on,
  the secret is permanent and readable by any program of your account (`docs/INSTALL.md` explains
  how to renew it).
- With billing turned on for a Gemini key, the model check is billed: Gemini publishes no prices,
  so every listed model gets its one-word question at each key save or check.
- Release executables carry no Apple/Microsoft signature. `SHA256SUMS` checks integrity only
  (`docs/INSTALL.md`). Releases are built by CI with actions pinned by commit and a frozen
  lockfile.
