// The first-run tour (`keystand tour`, docs/cli.md): get a first key, then use it once so the person sees what it
// was for. Two tours: Deepgram says one line aloud ("hear it"), WeatherAPI answers "what's it like outside"
// ("ask it something real"). This file is the pure part: the constants, the two API calls (made by the CLI itself,
// with an injectable fetch, the key only in a request header, never in a URL, argv or env), the plain-English
// failure lines, and the tour state kept in ~/.keystand/setup.json under `tour` (no secrets; other fields kept).
import * as fs from "./fs.ts";
import { join } from "./path.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

/** The one line Deepgram speaks. */
export const TOUR_LINE = "Welcome to Keystand. Autofetch hundreds of API keys in a fast and secure way.";
export const TOUR_SCHEMA = "keystand.tour/1";
export const TOUR_SITES = ["deepgram", "weatherapi"] as const;
export type TourSite = typeof TOUR_SITES[number];
/** Names accepted on the command line. */
export const TOUR_NAMES: Record<string, TourSite> = {
  deepgram: "deepgram",
  weather: "weatherapi",
  weatherapi: "weatherapi",
};

// Deepgram text-to-speech: POST /v1/speak?model=...&encoding=mp3, `Authorization: Token <key>`, JSON {"text"}.
// Aura-2 voices are named aura-2-<voice>-en (https://developers.deepgram.com/docs/tts-models). Not run live.
export const DEEPGRAM_URL = "https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3";
// WeatherAPI current weather; the key goes in the `key` header (the recipe's check does the same), never the query.
export const WEATHER_URL = "https://api.weatherapi.com/v1/current.json";
/** The audio the helper will hold (an mp3 of one sentence is about 100 KB). */
export const AUDIO_MAX = 512 * 1024;
export const AUDIO_FILE = "welcome.mp3";
export const TOUR_DIR = "tour";
export const SETUP_FILE = "setup.json";
export const CITY_RE = /^[\p{L}\p{M}0-9 .,'\-]{1,64}$/u;

export type TourStateName = "not-started" | "in-progress" | "done";
export interface TourRecord {
  state: TourStateName;
  stage: string | null;
  site: string | null;
  at: string | null;
}
export const STAGES = ["getting-key", "demo", "demo-failed", "needs-human", "done"];

export const blankTour = (): TourRecord => ({ state: "not-started", stage: null, site: null, at: null });

/** The tour record in a setup.json object (anything unexpected reads as not started). */
export function tourOf(d: unknown): TourRecord {
  const t = d && typeof d === "object" ? (d as Obj).tour : null;
  if (!t || typeof t !== "object") return blankTour();
  const state = ["not-started", "in-progress", "done"].includes(t.state) ? t.state as TourStateName : "not-started";
  const stage = typeof t.stage === "string" && STAGES.includes(t.stage) ? t.stage : null;
  const site = typeof t.site === "string" && (TOUR_SITES as readonly string[]).includes(t.site) ? t.site : null;
  const at = typeof t.at === "string" && t.at.length <= 40 ? t.at : null;
  return { state, stage, site, at };
}

async function readSetup(home: string): Promise<Obj> {
  try {
    const d = JSON.parse(await fs.readText(join(home, SETUP_FILE)));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

export async function readTour(home: string): Promise<TourRecord> {
  return tourOf(await readSetup(home));
}

/** Change the tour record only; every other field of setup.json stays as it was. */
export async function writeTour(home: string, patch: Partial<TourRecord>, now: Date = new Date()): Promise<TourRecord> {
  const d = await readSetup(home);
  const cur = tourOf(d);
  const next: TourRecord = { ...cur, ...patch, at: patch.at !== undefined ? patch.at : now.toISOString() };
  d.tour = next;
  await fs.mkdirp(home, 0o700);
  await fs.writeAtomic0600(join(home, SETUP_FILE), JSON.stringify(d, null, 2) + "\n");
  return next;
}

/** First time = the tour isn't done and Keystand holds no active key yet. */
export const isFirstTime = (t: TourRecord, activeKeys: number) => t.state !== "done" && activeKeys === 0;

// ---------------------------------------------------------------- failure lines (never a body, never the key)
export type FailKind = "auth" | "credit" | "quota" | "rate" | "server" | "timeout" | "network" | "location" | "other";
export interface Failure {
  ok: false;
  kind: FailKind;
  status: number | null;
  message: string;
}
const SITE_NAME: Record<string, string> = { deepgram: "Deepgram", weatherapi: "WeatherAPI" };
const name = (s: string) => SITE_NAME[s] ?? s;

async function errCode(r: Response): Promise<number | null> {
  try {
    const j = JSON.parse((await r.text()).slice(0, 4000));
    const c = j?.error?.code;
    return typeof c === "number" ? c : null;
  } catch {
    return null;
  }
}

/** One plain line for a failed demo call, by the HTTP status (WeatherAPI's own error code refines a 400/403). */
export function failure(site: string, status: number | null, code: number | null = null): Failure {
  const n = name(site);
  const f = (kind: FailKind, message: string): Failure => ({ ok: false, kind, status, message });
  if (status === null) return f("network", `${n} could not be reached (is this computer online?)`);
  if (status === 401) {
    return f(
      "auth",
      `${n} didn't accept the key (HTTP 401). Check it with keystand check, or make a new one: keystand get ${site} --new`,
    );
  }
  if (status === 402) {
    return f(
      "credit",
      `${n} says the account has no credit left (HTTP 402). Its free credit may be used up: add credit on ${n}'s billing page, then run keystand tour again`,
    );
  }
  if (status === 403 && code === 2007) {
    return f(
      "quota",
      `${n}'s free monthly limit for this key is used up (HTTP 403). It resets next month, or upgrade the plan`,
    );
  }
  if (status === 403 && code === 2011) {
    return f("quota", `${n}'s monthly cap for this key is reached (HTTP 403). Raise it on the dashboard`);
  }
  if (status === 403 && code === 2008) {
    return f("auth", `${n} says this key has been disabled (HTTP 403). Make a new one: keystand get ${site} --new`);
  }
  if (status === 403) {
    return f("auth", `${n} refused this key for that request (HTTP 403). Its plan may not include it`);
  }
  if (status === 429) {
    return f(
      "rate",
      `${n} is rate limiting this key right now (HTTP 429). That's the free tier's limit: wait a minute and run keystand tour again`,
    );
  }
  if (status === 400 && code === 1006) return f("location", `${n} could not work out where you are`);
  if (status >= 500) return f("server", `${n} had a problem on its side (HTTP ${status}). Try again in a few minutes`);
  return f("other", `${n} answered HTTP ${status}, which the tour didn't expect`);
}

/** What to tell the person when the key is fine but the demo call failed (never leaves them thinking setup failed). */
export function fallbackLine(site: string, f: Failure): string {
  const n = name(site);
  const stored = `Setup worked: your ${n} key was delivered and your agent can use it`;
  if (f.kind === "auth") return `${stored}, but ${n} rejected it just now. ${f.message}.`;
  return `${stored}${f.kind === "network" ? "" : " (it works)"}. Only the demo call failed: ${f.message}.`;
}

const TIMEOUT_MS = 20000;

// ---------------------------------------------------------------- Deepgram
export type Speak = { ok: true; audio: Uint8Array } | Failure;

/** Is this an mp3 (an ID3 tag or an MPEG frame sync)? */
export function looksLikeMp3(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;
  return b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
}

export async function deepgramSpeak(
  key: string,
  fetchFn: typeof fetch = fetch,
  text: string = TOUR_LINE,
  timeoutMs = TIMEOUT_MS,
): Promise<Speak> {
  let r: Response;
  try {
    r = await fetchFn(DEEPGRAM_URL, {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
        "User-Agent": "keystand/0.2",
      },
      body: JSON.stringify({ text }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const t = (e as Error).name === "TimeoutError";
    return t
      ? {
        ok: false,
        kind: "timeout",
        status: null,
        message: "Deepgram took too long to answer (20 seconds). Try again in a minute",
      }
      : failure("deepgram", null);
  }
  if (r.status !== 200) {
    const code = await errCode(r);
    return failure("deepgram", r.status, code);
  }
  const buf = new Uint8Array(await r.arrayBuffer());
  if (!buf.length || buf.length > AUDIO_MAX || !looksLikeMp3(buf)) {
    return {
      ok: false,
      kind: "other",
      status: 200,
      message: "Deepgram answered, but not with an mp3 the tour can play",
    };
  }
  return { ok: true, audio: buf };
}

// ---------------------------------------------------------------- WeatherAPI
export type Weather = { ok: true; line: string; place: string } | Failure;

/** The friendly line for a current.json answer, or null when it has no usable location or temperature. */
export function weatherLine(j: unknown, byIp: boolean): { line: string; place: string } | null {
  const o = (j ?? {}) as Obj;
  const clean = (x: unknown) =>
    // deno-lint-ignore no-control-regex
    typeof x === "string" ? x.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 60) : "";
  const place = clean(o.location?.name);
  const t = o.current?.temp_c;
  if (!place || typeof t !== "number" || !Number.isFinite(t)) return null;
  const cond = clean(o.current?.condition?.text).toLowerCase();
  const how = byIp
    ? "Found you by your IP; this is what your key just did."
    : `Looked up ${place} for you; this is what your key just did.`;
  return { place, line: `It's ${Math.round(t)}°C${cond ? ` and ${cond}` : ""} in ${place}. (${how})` };
}

export async function weatherNow(
  key: string,
  city: string | null,
  fetchFn: typeof fetch = fetch,
  timeoutMs = TIMEOUT_MS,
): Promise<Weather> {
  if (city !== null && !CITY_RE.test(city)) {
    return {
      ok: false,
      kind: "other",
      status: null,
      message: "That city name has characters the tour won't send (letters, digits, spaces, . , ' - only)",
    };
  }
  const url = `${WEATHER_URL}?${new URLSearchParams({ q: city ?? "auto:ip" })}`; // the place, never the key
  let r: Response;
  try {
    r = await fetchFn(url, {
      method: "GET",
      headers: { key, Accept: "application/json", "User-Agent": "keystand/0.2" },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const t = (e as Error).name === "TimeoutError";
    return t
      ? {
        ok: false,
        kind: "timeout",
        status: null,
        message: "WeatherAPI took too long to answer (20 seconds). Try again in a minute",
      }
      : failure("weatherapi", null);
  }
  if (r.status !== 200) return failure("weatherapi", r.status, await errCode(r));
  let j: unknown = null;
  try {
    j = JSON.parse((await r.text()).slice(0, 100_000));
  } catch { /* not json */ }
  const w = weatherLine(j, city === null);
  if (!w) return failure("weatherapi", 400, 1006);
  return { ok: true, ...w };
}
