// In-page readers for `revoke.panel` (engine 16; docs/recipes.md "A delete inside a panel"). They live in
// src/core/revoke_hops.ts, shared with the Keystand extension (bundled into extension/replay.js): one copy, both runners.
export { findPanel, markPanelBefore, type PanelLook } from "../core/revoke_hops.ts";
