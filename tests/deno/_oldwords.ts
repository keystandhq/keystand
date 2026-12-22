// The frozen outputs say "the helper" and `keystand serve`; people are now told "Keystand" and `keystand start`.
// This puts today's words back to the frozen ones, so those comparisons still check everything else.
export const oldWords = (s: string): string =>
  [
    [
      "Start Keystand: keystand start (and keep Chrome open)",
      "Start the keystand helper in a terminal: keystand serve (and keep Chrome open with the extension paired)",
    ],
    ["Start Keystand: keystand start (and", "Start the keystand helper in a terminal: keystand serve (and"],
    [
      "Run keystand start, with Chrome open and the extension paired",
      "Start the keystand helper (keystand serve) with Chrome open and the extension paired",
    ],
    ["Start Keystand: keystand start", "Start the helper: keystand serve"],
    [
      "Keystand isn't running. Start it: keystand start",
      "the helper isn't running. Start it: keystand serve (it listens on 127.0.0.1:8798)",
    ],
    ["Keystand is not running", "helper isn't running"],
    ["(Keystand isn't running: keystand start;", "(helper isn't running: keystand serve;"],
    ["Keystand isn't running (keystand start)", "the helper isn't running (keystand serve)"],
    ["Keystand isn't running", "the helper isn't running"],
    ["keystand start", "keystand serve"],
  ].reduce((t, [now, then]) => t.replaceAll(now, then), s);
