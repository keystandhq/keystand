// The part of the sign-up rule set (consent.ts) that signInPage needs inside the page: which question a field asks, a
// field's hard limit, a sign-up form's own submit. tools/build_extension.ts bundles this entry into extension/signin.js
// (INLINE); the bundler keeps only what these three use, so the copy carries no more of consent.ts than that.
export { fieldAsks, hardStop, signupSubmit } from "./consent.ts";
