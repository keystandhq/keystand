// `keystand tour [deepgram|weather] [--city NAME] [--json] [--reset]` (docs/cli.md): the first run, from a fresh
// install to a first key and one thing it does. Keystand gets the key the normal way (`keystand get`: reuse, adopt,
// else mint, every approval as usual; sign_up stays off, so no account means needs_human), then the CLI itself makes
// one call with it: Deepgram says one line aloud (the audio is saved under ~/.keystand/tour and handed to the helper
// so the setup page can play it), or WeatherAPI says what it's like outside. The key is read through the same store
// path `check` uses, goes only into a request header and is never printed, logged or put in a URL, argv or env.
// With --json, or when stdin isn't a terminal (an agent), `keystand tour` alone prints a keystand.tour/1 plan whose
// `steps` the agent follows; `keystand tour <site>` runs it. State: ~/.keystand/setup.json `tour`.
import { join, resolve } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import * as fs from "../core/fs.ts";
import * as P from "../core/policy.ts";
import { human as humanOf } from "../core/result.ts";
import {
  AUDIO_FILE,
  AUDIO_MAX,
  CITY_RE,
  deepgramSpeak,
  type Failure,
  fallbackLine,
  TOUR_DIR,
  TOUR_LINE,
  TOUR_NAMES,
  TOUR_SCHEMA,
  TOUR_SITES,
  type TourSite,
  weatherNow,
  writeTour,
} from "../core/tour.ts";
import { browserIsPlaywright, closeFlow, flowFor } from "../helper/phase4.ts";
import { pairingFor, readBrowser } from "./browser.ts";
import { Project } from "../helper/flow.ts";
import { STORES } from "../helper/stores/registry.ts";
import { buildPlan, gather, type PlanDeps } from "./plan.ts";
import { call as helperCall, type Ctx, HelperDown, UsageError } from "./next.ts";
import { requestGet } from "./phase4.ts";
import { env } from "../core/compat.ts";
import { freshen } from "../core/latest.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

const LABEL: Record<TourSite, string> = { deepgram: "Deepgram", weatherapi: "WeatherAPI" };
const WHERE: Record<TourSite, string> = { deepgram: "deepgram.com", weatherapi: "weatherapi.com" };
const CMD: Record<TourSite, string> = { deepgram: "deepgram", weatherapi: "weather" };

/** What the tour knows about one candidate site. */
export interface Assess {
  site: TourSite;
  /** exactly one live key Keystand already holds for it (the tour is instant) */
  instant: { id: string } | null;
  /** plan's verdict: ready (Keystand can do it end to end now), or someone must act first */
  group: string;
  /** the first sentence plan says the human must do first, when there is one */
  firstStep: string | null;
  /** this profile is known to be signed out there (and has no key) */
  signedOut: boolean;
  /** sign_up is on */
  signUp: boolean;
  /** the account this run uses (--profile, else the default Playwright pairing), when one is known */
  account?: string | null;
  /** Keystand holds keys for this site and none is that account's: the get must make one */
  fresh?: boolean;
}

/** The names (Chrome profile folder, signed-in email) of the account a run uses: `--profile` when given, else the default
 * Playwright pairing when that is the browser. null: the extension picks, as ever. */
export async function runAccount(
  home: string,
  cwd: string,
  profile: string | null,
): Promise<{ label: string; names: string[] } | null> {
  const b = await readBrowser(home);
  const pw = await browserIsPlaywright(home, cwd);
  const p = profile ? (pw ? pairingFor(b, profile) : null) : (pw ? b.playwright ?? null : null);
  const names = [profile, p?.profile, p?.account].filter((x): x is string => !!x);
  return names.length ? { label: p?.account ?? profile ?? names[0], names: names.map((x) => x.toLowerCase()) } : null;
}

export interface TourIO {
  stdinTty: () => boolean;
  assess: (site: TourSite) => Promise<Assess>;
  /** `keystand get <site>` (a keystand.result/1 object); fresh: `--new`, because the keys here are other accounts' */
  get: (site: TourSite, quiet: boolean, fresh?: boolean) => Promise<Obj>;
  /** "has this site's recipe changed?", once per tour (src/core/latest.ts); absent in tests */
  check?: (site: TourSite) => Promise<void>;
  /** the key value for a ledger id, or null when no store gives it back. Used only as a request header. */
  readKey: (id: string) => Promise<string | null>;
  /** where a ledger key is ({store, to, path?}; path: this folder's .env, when the key's .env copy is that one) */
  places?: (id: string) => Promise<Place[]>;
  fetch: typeof fetch;
  /** the helper; null when it isn't running (the tour still works, the setup page just won't show it) */
  helper: (method: string, path: string, body?: unknown) => Promise<[number, Obj] | null>;
  now: () => Date;
  /** the folder the tour was run in: the mp3 goes in its test_keystand/. Absent or not writable: Keystand's own folder. */
  folder?: () => string;
}

/** One place a key was delivered to: a get result's `delivered` row, or a ledger pointer described the same way. */
export interface Place {
  store?: string;
  to?: string;
  path?: string;
}

/** `profile`: the Chrome profile to use (--profile); null lets the pins and the helper decide, as `get` does. */
export function realIO(c: Ctx, profile: string | null = null, deps: PlanDeps = {}): TourIO {
  return {
    folder: () => Deno.cwd(),
    check: (site) => freshen({ command: "tour", site }, c.places),
    stdinTty: () => {
      try {
        return Deno.stdin.isTerminal();
      } catch {
        return false;
      }
    },
    assess: async (site) => {
      const d = await gather(c, profile, deps);
      // a key counts only if it is the run's account's: a row with no recorded account or profile is not
      const who = await runAccount(c.home, Deno.cwd(), profile);
      const is = (v: unknown) => typeof v === "string" && who!.names.includes(v.toLowerCase());
      const ours = (e: Obj) => !who || is(e.profile) || is(e.account);
      // readiness is judged on this account's keys too: other accounts' keys must not make it "say which of the N"
      const plan = await buildPlan([site], { ...d, ledger: d.ledger.filter(ours) });
      const row = plan.sites[0];
      const live = d.ledger.filter((e) =>
        e && e.site === site && e.status === "active" && e.valueKnown !== false && typeof e.id === "string"
      );
      const mine = live.filter(ours);
      // with --profile, only that profile's sign-in state counts
      const doc = (d.sitesDoc.sites[site] ?? []).filter((x) => !profile || x.profile === row?.profile);
      const out = doc.some((x) => x.state === "signed-out") && !doc.some((x) => x.state === "signed-in");
      const pol = P.forConfig(d.config, row?.profile ?? null, d.projectPolicy);
      return {
        site,
        instant: mine.length === 1 ? { id: mine[0].id } : null,
        group: row?.group ?? "not_learned",
        firstStep: row?.steps?.[0] ?? null,
        signedOut: out && !d.ledger.some((e) => e && e.site === site && ours(e)),
        signUp: !!pol.sign_up,
        account: who?.label ?? null,
        fresh: live.length > 0 && mine.length === 0,
      };
    },
    get: async (site, quiet, fresh) => {
      const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
      try {
        return await requestGet(c, fl, site, { env: ".env", profile, isNew: !!fresh, nameAs: "tour" }, quiet);
      } finally {
        closeFlow(fl);
      }
    },
    readKey: async (id) => {
      const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
      try {
        const s = await fl.readKey(id);
        return s ? s.revealStr() : null;
      } finally {
        closeFlow(fl);
      }
    },
    places: async (id) => {
      const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
      try {
        const e = await fl.ledger.get(id);
        if (!e || e.id !== id) return [];
        const envFile = resolve(".env");
        let pid: string | null = null;
        try {
          pid = (await Project.at(fl.cfg, { envFile })).id;
        } catch {
          pid = null;
        }
        // deno-lint-ignore no-explicit-any
        return (e.pointers ?? []).map((p: any): Place => ({
          store: p.store,
          to: fl.describe(p),
          ...(p.store === "env" && pid && String(p.loc ?? "").startsWith(`env:${pid}:`) ? { path: envFile } : {}),
        }));
      } finally {
        closeFlow(fl);
      }
    },
    fetch: globalThis.fetch.bind(globalThis), // the two demo calls in src/core/tour.ts, nothing else
    helper: async (m, p, b) => {
      try {
        return await helperCall(c.home, m, p, b, 5000);
      } catch (e) {
        if (e instanceof HelperDown || (e as Error).name === "TimeoutError") return null;
        throw e;
      }
    },
    now: () => new Date(),
  };
}

// ---------------------------------------------------------------- choosing
export interface Pick {
  site: TourSite | null;
  why: string;
  /** when nothing is usable: the exact sentence for the person */
  needs: string | null;
}

/** Which tour to run. An asked-for site is used if possible; otherwise a tour whose site already has a key (instant),
 * else the first of deepgram, weather this profile can use: ready, and signed in or able to sign in (never a sign-up
 * unless sign_up is on). Both need no card. */
export function choose(cands: Assess[], asked: TourSite | null): Pick {
  const usable = (a: Assess) => a.instant !== null || (a.group === "ready" && (!a.signedOut || a.signUp));
  const pool = asked ? cands.filter((a) => a.site === asked) : cands;
  const ordered = [...pool.filter((a) => a.instant), ...pool.filter((a) => !a.instant)];
  const hit = ordered.find(usable);
  if (hit) {
    const n = LABEL[hit.site];
    return {
      site: hit.site,
      needs: null,
      why: hit.instant
        ? `you already have a ${n} key, so this is instant`
        : asked
        ? `you asked for ${n}`
        : `${n} needs no card and you can sign in with your browser's account (free)`,
    };
  }
  const first = pool[0];
  const names = pool.map((a) => `${LABEL[a.site]} (${WHERE[a.site]})`).join(" or ");
  const blocked = pool.find((a) => a.signedOut && !a.signUp);
  // no recipe is not a sign-in problem: say so, or the person signs in and nothing changes
  if (pool.length && pool.every((a) => a.group === "not_learned")) {
    const which = pool.map((a) => LABEL[a.site]).join(" or ");
    return {
      site: null,
      why: "no recipe for a tour site",
      needs: `This copy of Keystand has no recipe for ${which}, so it can't make the key (no recipe feed yet). ` +
        "Signing in won't change that. From a Keystand checkout, run the helper and the tour with KEYSTAND_DEV=1.",
    };
  }
  const needs = first && first.firstStep && !blocked
    ? first.firstStep
    : `Sign in to ${names} in Chrome (Google works for both), then run keystand tour again. ` +
      "Keystand won't create an account for you unless you turn sign_up on (keystand settings set sign_up on).";
  return { site: null, why: "no tour site is ready for this Chrome profile", needs };
}

// ---------------------------------------------------------------- the plan an agent follows
/** What an agent does with a needs_human: relay, wait, run `then` once. Never a loop. */
export const NEEDS_HUMAN_ONCE =
  "Exit 2 (needs_human): tell the user human.action in plain words, wait until they say it's done, then run " +
  "human.then once. If that is exit 2 again, tell the user and stop; don't retry in a loop.";

/** The agent's plan: one command (`keystand tour <site> --json` gets the key if needed and runs the demo), then one
 * sentence to tell the user, which that command returns (`tell_user`: where the key is, with the full .env path). */
export function planSteps(site: TourSite, instant: boolean, city: string | null, profile: string | null = null): Obj[] {
  const n = LABEL[site];
  const demo = site === "deepgram"
    ? "has Deepgram say the welcome line, saves the audio and hands it to the Keystand setup page"
    : "asks WeatherAPI what it's like where the user is";
  const run = `keystand tour ${CMD[site]}${city ? ` --city ${JSON.stringify(city)}` : ""}${
    profile ? ` --profile ${JSON.stringify(profile)}` : ""
  } --json`;
  const key = instant
    ? `uses the ${n} key Keystand already has`
    : `gets a ${n} key from the Chrome the user is signed in to (it may take a minute or two)`;
  return [
    {
      id: "tour",
      say: `Run the tour: Keystand ${key}, then ${demo}. Keystand makes the call; the key is never shown to you.`,
      run,
      expect: "Exit 0: status ok; go on with tell_user. " + NEEDS_HUMAN_ONCE +
        (site === "deepgram"
          ? " Exit 3: the key is delivered but the demo call failed; relay `message`."
          : " Exit 3: the key is delivered but the call failed; relay `message` (with city_needed: ask the user for " +
            "their city and run it once more with --city)."),
    },
    {
      id: "tell-user",
      say: "Tell the user the tour result's `tell_user` sentence as it is (where their key is and what to do next).",
      expect: "the user has heard or read the result",
    },
  ];
}

/** Where the key is, in words: the .env with its full path when there is one, then the other places by name. */
export function whereText(places: Place[]): string {
  const title = (p: Place) => (p.store && STORES[p.store]?.title) || p.store || p.to || "a store";
  const env = places.find((p) => p.store === "env");
  const parts: string[] = [];
  if (env) parts.push(env.path ? `the .env file at ${env.path}` : "the project's .env file");
  for (const p of places) if (p !== env) parts.push(title(p));
  if (!parts.length) return "Keystand's stores";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// ---------------------------------------------------------------- the command
function finish(c: Ctx, asJson: boolean, r: Obj, text: string[]): number {
  if (asJson) c.out(dumps(r, { indent: 2, ensureAscii: false }));
  else for (const l of text) c.out(l);
  return r.exit;
}

export async function cmdTour(c: Ctx, pos: string[], flags: Flags, over?: TourIO): Promise<number> {
  const profile = typeof flags["--profile"] === "string" ? flags["--profile"] : env("PROFILE") ?? null;
  const io = over ?? realIO(c, profile);
  const usage = "usage: keystand tour [deepgram|weather] [--city NAME] [--profile EMAIL] [--json] [--reset]";
  if (pos.length > 1) throw new UsageError(usage);
  let asked: TourSite | null = null;
  if (pos[0]) {
    asked = TOUR_NAMES[pos[0].toLowerCase()] ?? null;
    if (!asked) {
      throw new UsageError(`${usage}\n  (no tour called ${JSON.stringify(pos[0].slice(0, 40))}: deepgram or weather)`);
    }
  }
  const city = flags["--city"];
  if (city === true) throw new UsageError("--city needs a name: keystand tour weather --city Chicago");
  if (typeof city === "string" && !CITY_RE.test(city)) {
    throw new UsageError("--city: letters, digits, spaces and . , ' - only (up to 64)");
  }
  if (typeof city === "string") {
    if (asked && asked !== "weatherapi") throw new UsageError("--city goes with the weather tour");
    asked = "weatherapi";
  }
  const agent = !!flags["--json"] || !io.stdinTty();
  const asJson = agent;
  const cityName = typeof city === "string" ? city : null;
  const say = (l: string) => {
    if (!asJson) c.out(l);
  };

  if (flags["--reset"]) {
    await writeTour(c.home, { state: "not-started", stage: null, site: null, at: null }, io.now());
    await io.helper("POST", "/tour/result", { kind: "none" });
    say("The tour is reset.");
  }

  // 1. choose
  const cands: Assess[] = [];
  for (const s of TOUR_SITES) if (!asked || s === asked) cands.push(await io.assess(s));
  const pick = choose(cands, asked);
  if (!pick.site) {
    const r = {
      schema: TOUR_SCHEMA,
      status: "needs_human",
      site: asked,
      why: pick.why,
      human: humanOf(pick.needs!, "keystand tour"),
      steps: [],
      exit: 2,
    };
    await writeTour(c.home, { state: "in-progress", stage: "needs-human", site: asked }, io.now()).catch(() => {});
    return finish(c, asJson, r, [`keystand: needs a human: ${pick.needs}`, "keystand: then: keystand tour"]);
  }
  const site = pick.site;
  const a = cands.find((x) => x.site === site)!;

  // an agent that gave no site gets the plan to follow; it runs `keystand tour <site>` itself
  if (agent && !asked) {
    const r = {
      schema: TOUR_SCHEMA,
      status: "ok",
      site,
      why: pick.why,
      instant: a.instant !== null,
      steps: planSteps(
        site,
        a.instant !== null,
        cityName,
        typeof flags["--profile"] === "string" ? flags["--profile"] : null,
      ),
      exit: 0,
    };
    return finish(c, true, r, []);
  }

  const n = LABEL[site];
  say(`Keystand tour: ${n}. Why this one: ${pick.why}.`);
  if (a.account) say(`Account: ${a.account}`);

  // 2. the key
  await writeTour(c.home, { state: "in-progress", stage: "getting-key", site }, io.now());
  await io.check?.(site);
  let keyId: string | null = a.instant?.id ?? null;
  let places: Place[] = [];
  let partial = false;
  if (keyId) {
    say(`1. Your ${n} key is already here (Keystand never shows it). Using it.`);
    places = await (io.places?.(keyId) ?? Promise.resolve([])).catch(() => []); // where it is, from the ledger
  } else {
    say(
      `1. Getting your ${n} key from the browser you're signed in to. This can take a minute; Keystand asks you first if your settings say so.`,
    );
    const res = await io.get(site, asJson, a.fresh);
    if (res.status === "needs_human" || res.status === "error" || !res.key_id) {
      const h = res.human?.action ??
        (res.status === "error"
          ? null
          : `Run keystand get ${site} and follow what it asks, then run keystand tour again.`);
      await writeTour(c.home, { state: "in-progress", stage: "needs-human", site }, io.now()).catch(() => {});
      const r: Obj = {
        schema: TOUR_SCHEMA,
        status: h ? "needs_human" : "error",
        site,
        why: pick.why,
        human: h ? humanOf(h, "keystand tour") : null,
        error: res.error ? String(res.error).slice(0, 300) : null,
        steps: [],
        exit: h ? 2 : 1,
      };
      return finish(c, asJson, r, [
        h ? `keystand: needs a human: ${h}` : `keystand: the key couldn't be made: ${r.error ?? "unknown error"}`,
        ...(h ? ["keystand: then: keystand tour"] : []),
      ]);
    }
    keyId = String(res.key_id);
    partial = res.status === "partial";
    places = (res.delivered ?? []).filter((d: unknown) => d && typeof d === "object");
    say(
      `   Key ${res.action === "reused" ? "found" : "made"}${
        places.length ? ` and saved in ${whereText(places)}` : ""
      }.`,
    );
  }
  const envPlace = places.find((p) => p.store === "env");
  const first = envPlace ?? places[0];
  const delivered = first ? `${first.to ?? first.store ?? ""}${first.path ? ` at ${first.path}` : ""}` : "";
  const where = whereText(places);

  // 3. the demo, made by Keystand itself
  await writeTour(c.home, { state: "in-progress", stage: "demo", site }, io.now());
  say(
    `2. Trying it: ${
      site === "deepgram" ? "Deepgram says one line" : "asking WeatherAPI about the weather where you are"
    }.`,
  );
  const key = await io.readKey(keyId).catch(() => null);
  const base: Obj = {
    schema: TOUR_SCHEMA,
    site,
    why: pick.why,
    instant: a.instant !== null, // the same meaning as in the plan: a key Keystand already had, no get
    key_id: keyId,
    delivered_to: delivered || null,
  };
  let fail: Failure | null = null;
  let line: string | null = null;
  let audioPath: string | null = null;
  if (key === null) {
    fail = {
      ok: false,
      kind: "other",
      status: null,
      message: "Keystand couldn't read the key back from its store just now (is the vault locked?)",
    };
  } else if (site === "deepgram") {
    const r = await deepgramSpeak(key, io.fetch);
    if (!r.ok) fail = r;
    else {
      if (r.audio.length > AUDIO_MAX) {
        fail = { ok: false, kind: "other", status: 200, message: "the audio was larger than the tour keeps" };
      } else {
        const places: [string, string][] = [
          ...(io.folder ? [[join(io.folder(), "test_keystand"), "deepgram.mp3"] as [string, string]] : []),
          [join(c.home, TOUR_DIR), AUDIO_FILE],
        ];
        for (const [dir, file] of places) {
          try {
            fs.allow(dir);
            await fs.mkdirp(dir, 0o700);
            fs.allow(join(dir, file));
            await fs.writeAtomic0600Bytes(join(dir, file), r.audio);
            audioPath = join(dir, file);
            fail = null;
            break;
          } catch (e) {
            fail = {
              ok: false,
              kind: "other",
              status: null,
              message: `the audio couldn't be saved (${(e as Error).message.split("\n")[0]})`,
            };
          }
        }
        if (audioPath) {
          let bin = "";
          for (let i = 0; i < r.audio.length; i += 8192) bin += String.fromCharCode(...r.audio.subarray(i, i + 8192));
          await io.helper("POST", "/tour/audio", { type: "audio/mpeg", audio: btoa(bin), site });
        }
      }
    }
  } else {
    const r = await weatherNow(key, cityName, io.fetch);
    if (!r.ok) fail = r;
    else {
      line = r.line;
      await io.helper("POST", "/tour/result", { kind: "weather", site, line });
    }
  }

  if (fail) {
    await writeTour(c.home, { state: "in-progress", stage: "demo-failed", site }, io.now());
    const noCity = site === "weatherapi" && fail.kind === "location";
    const msg = noCity
      ? "Your key works, but WeatherAPI couldn't tell where you are from your IP address. Tell it a city: keystand tour weather --city NAME"
      : fallbackLine(site, fail);
    const r: Obj = {
      ...base,
      status: "partial",
      message: msg,
      failure: { kind: fail.kind, status: fail.status },
      ...(noCity ? { city_needed: true } : {}),
      steps: [],
      exit: 3,
    };
    return finish(c, asJson, r, [`   ${msg}`]);
  }

  await writeTour(c.home, { state: "done", stage: "done", site }, io.now());
  const tell = `Your ${n} key is in ${where} (your agent never saw it). ` +
    (line
      ? `WeatherAPI says: ${line}`
      : `Deepgram's welcome line is ready: press Play on the Keystand setup page in Chrome` +
        (audioPath ? `, or open ${audioPath}.` : "."));
  const r: Obj = {
    ...base,
    status: partial ? "partial" : "ok",
    tell_user: tell,
    // what's left for the agent: tell the user (the run itself is done; it isn't listed back)
    steps: [{ id: "tell-user", say: `Tell the user: ${tell}`, expect: "the user has heard or read the result" }],
    exit: partial ? 3 : 0,
  };
  const text: string[] = [];
  if (line) {
    r.line = line;
    text.push(`   ${line}`);
  } else if (audioPath) {
    r.audio = {
      path: audioPath,
      mime: "audio/mpeg",
      say: "Press Play on the Keystand setup page in Chrome (Keystand icon, then the setup page)",
    };
    text.push(`   Deepgram said: "${TOUR_LINE}"`);
    text.push(`   Saved to ${audioPath}. Press Play on the Keystand setup page in Chrome, or open that file.`);
  }
  text.push(`   Done. Your ${n} key is in ${where}, and your agent can use it now.`);
  if (partial) text.push("   Some stores are still pending: keystand sync retries them.");
  text.push("   Next: in a project, keystand init; before more keys, keystand plan <site>.");
  return finish(c, asJson, r, text);
}
