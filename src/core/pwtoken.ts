// The Playwright Extension's token (docs/browser-backend.md). The extension makes it as 32 random bytes in base64url (43 characters
// of A-Z a-z 0-9 - _) and its Copy button copies the whole line `PLAYWRIGHT_MCP_EXTENSION_TOKEN=<token>`. Pure: no I/O.
export const PW_TOKEN_ENV = "PLAYWRIGHT_MCP_EXTENSION_TOKEN";
export const PW_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** The token from what the user pasted: the bare token, the env line the extension copies, or `export NAME="token"`. null if it is
 * not shaped like a token. */
export function parsePwToken(input: string): string | null {
  let s = String(input ?? "").trim();
  s = s.replace(/^export\s+/, "");
  if (s.startsWith(PW_TOKEN_ENV)) s = s.slice(PW_TOKEN_ENV.length).replace(/^\s*=\s*/, "");
  s = s.replace(/^["']|["']$/g, "").trim();
  return PW_TOKEN_RE.test(s) ? s : null;
}

/** What may be shown about a token: nothing of its value. */
export const describePwToken = (t: string): string => `${t.length} characters`;
