# keystand

Get your API keys in one tap. Keystand gets a key from your already-logged-in browser in one command, puts it where your
app reads it, and the agent never sees the value.

```sh
npm install -g keystand
keystand doctor
```

Then run `keystand setup` and connect Chrome one of two ways: add the
[Keystand extension](https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid) (recommended)
from the Chrome Web Store, click Allow automation on its setup page and run `keystand pair <code>` with the 6-digit code
in the Keystand extension's popup; or add Microsoft's
[Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)
and run `keystand pair playwright` (in Chrome: puzzle-piece icon > Playwright Extension > Copy, or paste the token).
Then `keystand tour` for your first key, or `keystand get <site>`. Or tell your agent "set up keystand": it explains
each step first, and it never sees a key value. Docs: https://keystand.dev/docs/

This package is a small launcher. npm installs the native binaries for your platform as an optional dependency
(`@keystand/darwin-arm64`, `@keystand/darwin-x64`, `@keystand/linux-x64`, `@keystand/linux-arm64`,
`@keystand/win32-x64`). There are no install scripts and nothing is downloaded at run time.

Other ways to install: `curl -fsSL https://keystand.dev/install.sh | sh`, or the archives and `SHA256SUMS` on the GitHub
release.
