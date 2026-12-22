# Keystand design base

The shared look for the website, the extension popup, the welcome page and the docs: direction **B, "Clear trust"**, chosen
2026-12-06. Calm and light, the visual language of password managers and "authorize this app" screens, so people who
aren't developers feel safe. Tokens: [`tokens.css`](tokens.css) (light default, dark via the OS or `data-theme`).

## Logo

A key's ring followed by two arrows: `o>>`. The arrows are the key's teeth and the command-line prompt at once.

| File | Use |
|---|---|
| `logo/keystand-mark.svg` | the mark on its blue tile (40 grid, 2px margin): app icon, favicon, social |
| `logo/keystand-mark-full.svg` | the tile edge to edge; source of `extension/icons/icon-{16,32,48,128}.png` |
| `logo/keystand-glyph.svg` | no tile, navy ring and blue arrows: next to the wordmark on light backgrounds |
| `logo/keystand-glyph-reversed.svg` | no tile, white and light blue: on navy or dark backgrounds |
| `logo/keystand-lockup.svg` | tile and wordmark together (needs Hanken Grotesk loaded) |

- The wordmark is **keystand**, lowercase, Hanken Grotesk 800, letter-spacing -0.035em, in `--ks-ink`.
- Keep clear space of half the tile around the mark. Don't recolour it beyond the files above, rotate it, add a line
  between the ring and the arrows, or put it on a busy image.
- Smallest size: 16px (Chrome toolbar). Below 24px use the tile version, never the glyph.
- Regenerate the PNGs after a change to the mark: render `keystand-mark-full.svg` at each size with headless Chrome
  (ImageMagick drops the strokes).

## Type

Hanken Grotesk for headings and text, IBM Plex Mono for commands, keys, labels and anything a person types. Both from
Google Fonts. Headings are bold and tight (`--ks-text-h1`, letter-spacing -0.02em); body 15/24.

## Colour

- White ground, navy ink, one blue. Blue is for the logo, primary buttons and links only; don't use it for decoration.
- Status chips: green = working, amber = expiring or needs attention, orange = revoked, failed or destructive. Never
  rely on colour alone: every chip has a word.
- Terminal and code blocks are navy in both themes.

## Pieces

- **Buttons**: pill-shaped. Primary = blue fill (`Create key`, `Connect`, `Add to Chrome`); secondary = outline
  (`Cancel`, `Not now`); destructive = orange outline (`Revoke`, `Forget`). One primary per view.
- **Install command**: a pill in `--ks-surface-1` with a `$` in `--ks-muted` and a copy button.
- **Cards and popups**: `--ks-surface-1`, `--ks-radius-lg`, 1px `--ks-line`; popups add `--ks-shadow-popup`.
- **Connect / consent**: the GitHub pattern: our mark and the computer joined by a dashed line with a green check,
  then a short list of what Keystand will do (check marks), the pairing code in mono, `Not now` and `Connect`.
- **Keys table**: site name bold, key label in mono, where it is saved, a status chip, one action.

Mockups: onboarding https://claude.ai/artifact/JjCdcXE4s9QVALbzouHvGF, directions
https://claude.ai/artifact/TreupCdY6vW6ZuX82KuENA (B), logo options https://claude.ai/artifact/UoX5KxMfUVYfa4jVvB7Kva
(19). Private links; the owner can share them.

## Still to do

- Apply the tokens to `site/build.ts` (replacing the black and gold "Night shift" styles), `extension/popup.*`, and a
  new welcome page.
- Favicon and social image for keystand.dev from `keystand-mark.svg`.
- The domain keystand.dev isn't registered yet.
