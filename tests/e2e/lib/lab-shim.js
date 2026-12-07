// Click lab only (tests/e2e): loaded first by the lab's copy of background.js, never shipped. A lab Chromium isn't
// signed in to Chrome, so chrome.identity has no email; this gives the profile the one the test sets
// (self.__LAB.profile), so the account chooser and pairing see a profile exactly as they would live.
self.__LAB = { profile: "" };
chrome.identity.getProfileUserInfo = async () => ({ email: self.__LAB.profile || "", id: self.__LAB.profile ? "lab" : "" });
