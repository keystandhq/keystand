// A guided recording (Muse named each control, Playwright pressed it: keystand-internal/tools/muse_guide.ts writes a .jsonl) turned
// into the phases of a Keystand recipe (recipes/phases/<site>.json). Pure: rows in, phases out. It writes what the recording shows and
// marks every guess in a note, so a person or Muse can check it on replay.
//   Google's own pages        -> signUp.screens (the sign-in routine does them; they are not recipe steps)
//   clicks before the form    -> onboarding (optional steps: terms boxes, welcome screens) and the navigation to the keys page
//   the key name fill         -> the create steps: {label}, the create click is the one `mints`, then readKey, then tidy-up clicks
//   Delete on the key's row   -> revoke (rowText {label}, the button, the confirm)
//   what comes after          -> deleteAccount (the steps in words)

export interface RecRow {
  kind: string;
  do?: string;
  role?: string;
  text?: string;
  row?: string;
  value?: string;
  page?: string;
  after?: string;
  label?: string;
  el?: {
    tag?: string;
    id?: string;
    name?: string;
    placeholder?: string;
    aria?: string;
    testid?: string;
    type?: string;
    inRow?: string;
    inDialog?: boolean;
  };
  domain?: string;
  selector?: string;
  /** what the guide found when it tried `selector` on the page before pressing */
  selectorOk?: string;
  objective?: string;
  /** the words of the browser confirm() this click opened, which the guide answered OK */
  nativeConfirm?: string;
  /** Muse's word that this is the one click which makes the key */
  creates_key?: boolean;
  /** Muse's word for where in the flow the step is, and whether only a new account sees it */
  phase?: string;
  first_time?: boolean;
}
type V1 = {
  action: string;
  selector: string | null;
  text?: string;
  value?: string;
  mints?: boolean;
  optional?: boolean;
  note?: string;
  reveal?: { text: string };
};

export interface MusePhases {
  signUp: { screens: string[] };
  onboarding: V1[];
  create: V1[];
  revoke:
    | {
      rowText: string;
      rowButton?: string;
      rowButtonSelector?: string;
      menuItem?: string;
      confirmType?: string;
      confirmButton?: string;
      nativeConfirm?: string;
      note: string;
    }
    | null;
  deleteAccount: {
    status: "mapped" | "not-offered";
    url?: string;
    steps: string[];
    run?: { do: "click" | "fill"; role?: string; text: string; value?: string }[];
  };
  notes: string[];
}

// ids a UI library makes up on each render are different next time
const stableId = (id?: string) => id && !/^(_r_|:r|radix-|headlessui-|react-aria|mui-)|:/i.test(id) ? id : undefined;
const host = (p?: string) => (p ?? "").split("/")[0];
const isGoogle = (p?: string) => host(p) === "accounts.google.com";
const wordsOf = (r: RecRow) =>
  `${r.role ?? "control"} "${r.text ?? ""}"${
    r.row ? ` in the row "${r.row.replace(/ks-muse-[0-9a-f]+/g, "{label}")}"` : ""
  }`;
const ONBOARD =
  /(terms|privacy|agree|accept|welcome|onboarding|survey|skip|not now|reject|decline|got it|dismiss|setup|continue)/i;
// pages and controls of the way in: cookie banners, sign-in callbacks, welcome screens
const WAY_IN = /\/(log-?in|sign-?(in|up)|auth|oauth|callback|sso|welcome|onboarding)(\/|$)/i;
const COOKIES = /^(essential|necessary) (only|cookies)|^(reject|decline|accept)( all)?( cookies)?$|cookie/i;
const OPENER = /(create|new|generate|add)\b/i;
const MINT = /^(create|save|generate|add|submit|continue|done)/i;
// the recipe lint refuses an attribute value of 20 characters or more (it may be per-account): a long one is matched by its start
const attr = (name: string, value: string) => {
  if (value.length < 20) return `[${name}="${value}"]`;
  const cut = value.slice(0, 19);
  return `[${name}^="${(cut.match(/^.{6,}(?=[\s_-])/)?.[0] ?? cut).trimEnd()}"]`;
};
const anyAccount = (page: string) =>
  page.split("/").map((p, i) =>
    i && (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(p) || (/\d/.test(p) && p.length >= 12)) ? "*" : p
  )
    .join("/");
// an option's date is today's ("30 days (Jan 15, 2027)"): the words before it are the control
const undated = (t: string) => t.replace(/\s*\([^()]*\b(?:19|20)\d\d\b[^()]*\)\s*$/, "");

// A delete behind the browser's own confirm(): the runner answers OK only to words the recipe names, so the recipe gets
// the longest part of what it said that doesn't name this run's key.
function nativeOf(rows: (RecRow | undefined)[]): { nativeConfirm?: string } {
  const said = rows.find((r) => r?.nativeConfirm)?.nativeConfirm ?? "";
  const part = said.split(/ks-muse-[0-9a-z]+|<masked>|<email>|["'“”]/).map((x) => x.trim())
    .sort((a, b) => b.length - a.length)[0] ?? "";
  return part.length >= 8 && /delete|remove|revoke/i.test(part) ? { nativeConfirm: part } : {};
}

export function phasesFromRecording(rows: RecRow[]): MusePhases {
  const label = rows.find((r) => r.kind === "run")?.label ?? "";
  // an address carries the account's own ids (/o/<uuid>/keys): pages end up in notes, and the lint refuses them there
  let steps = rows.filter((r) => r.kind === "step").map((r) => r.page ? { ...r, page: anyAccount(r.page) } : r);
  // a control named after the key ("Delete ks-muse-ab12") has another name on the next run
  const unnamed = (t: string) =>
    label ? t.replaceAll(label, "").replace(/["'“”‘’`]/g, "").replace(/\s+/g, " ").trim() : t;
  const retried: string[] = [];
  const out: MusePhases = {
    signUp: { screens: [] },
    onboarding: [],
    create: [],
    revoke: null,
    deleteAccount: { status: "not-offered", steps: [] },
    notes: retried,
  };

  // a create the site refused at first (it wanted a fresh sign-in, say) is in the recording twice: what led into the failed
  // attempt and out of it is not the recipe
  if (label) {
    const names = steps.flatMap((s, i) => s.do === "fill" && s.value === label && !s.el?.inDialog ? [i] : []);
    const made = names.filter((i, k) => steps.slice(i + 1, names[k + 1] ?? steps.length).some((s) => s.creates_key));
    if (made.length > 1) {
      const opener = (before: number) => {
        for (let i = before - 1; i >= 0; i--) {
          if (steps[i].do === "click" && OPENER.test(steps[i].text ?? "") && !isGoogle(steps[i].page)) return i;
        }
        return before;
      };
      steps = [...steps.slice(0, opener(made[0])), ...steps.slice(opener(made.at(-1)!))];
      retried.push(`the create was tried ${made.length} times; the steps are the last attempt's`);
    }
  }

  // where the key's name was typed, and where its row was deleted
  const fillAt = steps.findIndex((s) => s.do === "fill" && label && s.value?.includes(label));
  const afterFill = (s: RecRow, i: number) =>
    i > Math.max(fillAt, 0) && s.do === "click" &&
    (/(revoke|delete|remove).*(key|token)|^(delete|revoke|remove)$/i.test(s.text ?? "") ||
      !!label && (s.text ?? "").includes(label) && /^(delete|revoke|remove)$/i.test(unnamed(s.text ?? "")));
  const named = steps.findIndex((s, i) => afterFill(s, i) && (s.row ?? "").includes(label));
  const inRow = steps.findIndex((s, i) =>
    i > Math.max(fillAt, 0) && s.do === "click" && !!s.el?.inRow && !s.el.inDialog &&
    /^(delete|revoke|remove)\b/i.test(s.text ?? "")
  );
  // a trash can has no words: it is found by its own attribute, inside the row
  const iconSelector = (s: RecRow) =>
    s.el?.testid ? attr("data-testid", s.el.testid) : s.el?.aria ? attr("aria-label", s.el.aria) : undefined;
  const icon = steps.findIndex((s, i) =>
    i > Math.max(fillAt, 0) && s.do === "click" && !s.text && !!s.el?.inRow && !s.el.inDialog && !!iconSelector(s) &&
    (s.objective === "delete_key" || /delete|remove|revoke|trash/i.test(`${s.el.testid} ${s.el.aria}`))
  );
  const found = icon >= 0 ? icon : inRow >= 0 ? inRow : named >= 0 ? named : steps.findIndex(afterFill);
  // a menu button that has a name ("Actions for <key>") is neither an icon nor a delete: it is the row's control when
  // the delete that was found is an item in the menu it opened
  const prev = steps[found - 1];
  const trigger = found > 0 && steps[found].role === "menuitem" && prev.do === "click" && !!prev.el?.inRow &&
    !prev.el.inDialog && found - 1 > fillAt;
  const delAt = trigger ? found - 1 : found;
  if (fillAt < 0) out.notes.push("the recording never types the test key's name: no create steps could be written");

  // sign-up screens: the first visit to each page, in words
  const seenPages = new Set<string>();
  for (const s of steps) {
    if (isGoogle(s.page)) {
      if (!seenPages.has("google")) {
        out.signUp.screens.push(
          "Google's account list and basic-identity consent: the sign-in routine presses the profile's own account (not recipe steps).",
        );
      }
      seenPages.add("google");
    }
  }
  const firstSite = steps.find((s) => !isGoogle(s.page));
  if (firstSite) {
    out.signUp.screens.unshift(
      `${host(firstSite.page)}: ${
        wordsOf(firstSite)
      }. Sign-up and sign-in are the same button when it leads to Google.`,
    );
  }

  const upTo = fillAt < 0 ? steps.length : fillAt;
  const openerAt = (() => {
    for (let i = upTo - 1; i >= 0; i--) {
      if (steps[i].do === "click" && OPENER.test(steps[i].text ?? "") && !isGoogle(steps[i].page)) return i;
    }
    return -1;
  })();
  // before the form: onboarding screens and navigation
  for (let i = 0; i < (openerAt < 0 ? upTo : openerAt); i++) {
    const s = steps[i];
    if (isGoogle(s.page) || s.do !== "click" || /(with google|sign ?in|log ?in|sign ?up)/i.test(s.text ?? "")) continue;
    // the provider's button on a sign-in or sign-up page often says only "Google": the sign-in routine presses it, and a
    // recipe step for it fails the moment the run is signed in (context7, 2026-12-16)
    if (s.phase === "signin" || /^(google|github|microsoft)$/i.test((s.text ?? "").trim())) continue;
    // a control with no words (a terms checkbox) is found by its selector or not at all
    const e = s.el ?? {};
    const sel = s.text
      ? null
      : s.selectorOk === "ok" && s.selector
      ? s.selector
      : stableId(e.id)
      ? `#${e.id}`
      : e.testid
      ? attr("data-testid", e.testid)
      : e.name
      ? attr("name", e.name)
      : null;
    if (!s.text && !sel) {
      out.notes.push(`a click on ${s.page} has no text and no selector: left out`);
      continue;
    }
    const v: V1 = {
      action: "click",
      selector: sel,
      ...(s.text ? { text: s.text } : {}),
      note: `recorded on ${host(s.page)}`,
    };
    if (
      ONBOARD.test(`${s.text} ${s.page}`) || s.role === "checkbox" || s.first_time ||
      s.phase === "signin" || s.phase === "onboarding" || WAY_IN.test(s.page ?? "") || COOKIES.test(s.text ?? "")
    ) {
      out.onboarding.push({ ...v, note: `${v.note}. Skipped when this screen is not there.` });
    } else {out.create.push({
        ...v,
        note: `navigation as recorded (${host(s.page)}); the start URL may already be the keys page`,
      });}
  }
  // the create steps: opener, name, the mint, tidy-up clicks until the delete
  if (fillAt >= 0) {
    if (openerAt >= 0) {
      out.create.push({
        action: "click",
        selector: null,
        text: steps[openerAt].text,
        note: `opens the create form (${host(steps[openerAt].page)})`,
      });
    }
    if (openerAt >= 0) {
      for (let i = openerAt + 1; i < fillAt; i++) {
        const s = steps[i];
        if (s.do !== "click" || s.role === "textbox" || /^(input|textarea)$/.test(s.el?.tag ?? "") && !s.text) continue;
        if (isGoogle(s.page) || /^(cancel|close|back)\b/i.test(s.text ?? "") || !s.text) continue;
        out.create.push({
          action: "click",
          selector: null,
          text: undated(s.text),
          note: `a choice on the create form, as recorded (${host(s.page)})`,
        });
      }
    }
    const f = steps[fillAt];
    const e = f.el ?? {};
    const sel = stableId(e.id)
      ? `#${e.id}`
      : e.name
      ? attr("name", e.name)
      : e.testid
      ? attr("data-testid", e.testid)
      : e.placeholder
      ? attr("placeholder", e.placeholder)
      : e.aria
      ? attr("aria-label", e.aria)
      : attr("placeholder", f.text ?? "");
    const exact = !!(stableId(e.id) || e.name || e.testid || e.placeholder || e.aria);
    out.create.push({
      action: "fill",
      selector: sel,
      value: "{label}",
      note: exact
        ? `the key name field, from the page's own attributes (${e.tag}) as Playwright pressed it`
        : `the key name field. SELECTOR GUESSED from the textbox's name "${f.text}": check it on a replay`,
    });
    const end = delAt < 0 ? steps.length : delAt;
    let mintAt = steps.findIndex((s, i) => i > fillAt && i < end && s.do === "click" && !!s.creates_key);
    for (let i = fillAt + 1; mintAt < 0 && i < end; i++) {
      if (steps[i].do === "click" && MINT.test(steps[i].text ?? "")) mintAt = i;
    }
    // what was chosen on the form (a key type, an expiry, a project, a permission) is pressed again
    const choice = (s: RecRow) => {
      if (s.do !== "click" || isGoogle(s.page) || /^(cancel|close|back)\b/i.test(s.text ?? "")) return;
      const sel = s.text
        ? null
        : s.selectorOk === "ok" && s.selector
        ? s.selector
        : s.el?.testid
        ? attr("data-testid", s.el.testid)
        : s.el?.name
        ? attr("name", s.el.name)
        : null;
      if (!s.text && !sel) {
        return void out.notes.push(`a click on the create form has no text and no selector: left out`);
      }
      out.create.push({
        action: "click",
        selector: sel,
        ...(s.text ? { text: undated(s.text) } : {}),
        note: `a choice on the create form, as recorded (${host(s.page)})`,
      });
    };
    for (let i = fillAt + 1; i < mintAt; i++) choice(steps[i]);
    if (mintAt < 0) out.notes.push("no create click found after the key name");
    else {
      out.create.push({
        action: "click",
        selector: null,
        text: steps[mintAt].text,
        mints: true,
        note: `the create click (${host(steps[mintAt].page)})`,
      });
      const show = steps.slice(mintAt + 1, end).find((s) =>
        s.do === "click" && /^(show|reveal|view)\b/i.test(s.text ?? "")
      );
      out.create.push({
        action: "readKey",
        selector: null,
        ...(show ? { reveal: { text: show.text! } } : {}),
        note:
          "the key is read from the page after the create click; add the prefix and a reveal step if the recording shows a Show or Copy button",
      });
      for (let i = mintAt + 1; i < (delAt < 0 ? steps.length : delAt); i++) {
        const s = steps[i];
        if (s.do === "click" && /^(done|close|ok|got it)$/i.test(s.text ?? "")) {
          out.create.push({
            action: "click",
            selector: null,
            text: s.text,
            note: "closes the created-key dialog after the key is read",
          });
        }
      }
    }
  }
  // revoke: the delete in the key's row, then its confirm
  if (delAt >= 0) {
    // "Delete" found as a menu item: the row's own control is the trigger pressed just before it, whatever it is called
    const before = steps[delAt - 1];
    const trigger = steps[delAt].role === "menuitem" && before?.do === "click" && !!before.el?.inRow &&
        !before.el.inDialog && before.page === steps[delAt].page && !!(before.text || iconSelector(before))
      ? delAt - 1
      : delAt;
    const d = steps[trigger];
    let at = trigger + 1;
    const isDelete = (s?: RecRow) =>
      !!s && s.do === "click" && s.page === d.page && /^(delete|revoke|remove|confirm|yes|ok)\b/i.test(s.text ?? "") &&
      !/account/i.test(s.text ?? "");
    // the row's control may only open a menu; the delete is an item in it
    const item = steps[at]?.role === "menuitem" && isDelete(steps[at]) ? steps[at++] : undefined;
    // and the confirm dialog may want the key's name, or a word, typed first
    let confirmType: string | undefined;
    for (; steps[at] && steps[at].page === d.page; at++) {
      const s = steps[at], v = (s.value ?? "").trim();
      if (s.do === "fill" && label && v === label) confirmType = "{label}";
      else if (s.do === "fill" && /^[A-Za-z]{1,20}$/.test(v)) confirmType = v;
      else if (!(s.do === "click" && s.el?.type === "checkbox")) break;
    }
    const confirm = isDelete(steps[at]) ? steps[at] : undefined;
    out.revoke = {
      rowText: "{label}",
      ...(delAt === icon || trigger && !d.text && iconSelector(d) && !d.el?.aria?.includes(label)
        ? { rowButtonSelector: iconSelector(d) }
        : trigger && d.el?.testid
        ? { rowButtonSelector: attr("data-testid", d.el.testid) }
        : { rowButton: unnamed(d.text || "Delete") }),
      ...(item ? { menuItem: unnamed(item.text!) } : {}),
      ...(confirm && confirmType ? { confirmType } : {}),
      ...(confirm ? { confirmButton: unnamed(confirm.text!) } : {}),
      ...nativeOf([d, item, confirm]),
      note: `from the recording: ${wordsOf(d)}${
        confirm ? `, then ${wordsOf(confirm)}` : ""
      }. Found by the key's name alone; check it on a replay (a list that is not a table is not read by the runners yet).`,
    };
    // account deletion: everything after the confirm that is about the account
    const rest = steps.slice(confirm ? at + 1 : delAt + 1).filter((s) => !isGoogle(s.page));
    const acct = rest.findIndex((s) => /(account|profile|settings|user menu)/i.test(`${s.text} ${s.page}`));
    const words = (acct < 0 ? [] : rest.slice(acct)).map((s) =>
      (s.do === "fill" ? `type the words the box asks for ("${s.text}") ` : "") +
      `${s.do === "fill" ? "" : "click "}${wordsOf(s)}`.trim()
    );
    if (words.length) {
      const last = rest[rest.length - 1];
      out.deleteAccount = {
        status: "mapped",
        url: `https://${rest[acct].page}`,
        steps: [
          ...words.map((w, i) => `${i + 1}. ${w}`),
          `Recorded end state: ${host(rows.find((r) => r.kind === "done")?.page ?? last.page)}.`,
        ],
        // steps a machine can press are words to click or type into; a goto or a wordless icon leaves the prose only
        ...(rest.slice(acct).every((s) => (s.do === "click" || (s.do === "fill" && s.value)) && s.text)
          ? {
            run: rest.slice(acct).map((s) => ({
              do: s.do === "fill" ? "fill" as const : "click" as const,
              ...(s.role ? { role: s.role } : {}),
              text: s.text ?? "",
              ...(s.do === "fill" ? { value: s.value ?? "" } : {}),
            })),
          }
          : {}),
      };
    }
  }
  if (!rows.some((r) => r.kind === "done")) {
    out.notes.push("the recording has no 'done' line: it may have stopped early");
  }
  return out;
}
