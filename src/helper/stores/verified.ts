// The one place that says which stores are "verified": a store is verified only when its real lifecycle (place, find,
// delete, a foreign item left alone, no key in argv/env/output) passed `tools/live_stores.sh` against the real tool
// or server, and the run is written up in docs/research/stores-live-results-2026-12-14.md. Everything else is
// "beta", including any store nobody has evidence for. Add a store here only with that evidence (a run, a date).
// Shown by `keystand doctor`, `keystand stores` (and --json `label`), and the table in docs/stores.md.

export type StoreLabel = "verified" | "beta";

/** store name -> the evidence (what it was run against, when). */
export const VERIFIED: Record<string, string> = {
  "env": "a throwaway git repo on macOS, 2026-12-17",
  "keychain": "the real macOS login Keychain, under a test service name, 2026-12-17",
  "wincred": "the real Windows Credential Manager, Windows VM, five runs, 2026-12-17",
  "pass": "pass 1.7.4 + gpg in a Debian container, 2026-12-14",
  "secret-tool": "libsecret-tools + gnome-keyring in a Debian container, 2026-12-14",
  "vault": "Vault 2.2.2 -dev server (OpenBao 2.7.3 too), 2026-12-14",
  "bw": "Vaultwarden over TLS + bw CLI 2026.11.1, 2026-12-14",
  "infisical": "self-hosted Infisical + postgres + redis, 2026-12-14",
  "latchkey": "latchkey 3.30.1 with a throwaway store dir, 2026-12-14 (rotate not run)",
  "gcp-sm": "Google Cloud SDK 594.0.0, real account, throwaway project, 2026-12-15",
  "doppler": "Doppler CLI 3.77.1, real account, throwaway project, 2026-12-15",
  "vercel": "vercel CLI, real account, throwaway project, 2026-12-15",
  "wrangler": "wrangler 4.33, real account, throwaway Worker, 2026-12-15",
  "supabase": "supabase CLI 2.75.0, real account, one project, 2026-12-15",
  "gh-secret": "gh, real account, throwaway private repo, 2026-12-15",
  "onecli": "OneCLI 3.15.0, real account, throwaway vault, 2026-12-15",
  "authsome": "authsome 0.7.2, claimed test install, 2026-12-15",
};

export function storeLabel(name: string): StoreLabel {
  return Object.hasOwn(VERIFIED, name) ? "verified" : "beta";
}

export function storeEvidence(name: string): string | null {
  return Object.hasOwn(VERIFIED, name) ? VERIFIED[name] : null;
}
