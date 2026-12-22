// A delete that the site finishes only after an emailed confirmation (`revoke.emailConfirm`; decided 2026-12-19 by the
// maintainer, docs/invariants.md "Revoke: emailed confirmation"). It runs after our one delete press and its confirm, and
// before the proof. The mail is read by the sign-in readers (tools/pw_gmail.ts: the code reader and the link reader), given
// here by the caller and only while the person's settings allow them (email_codes for a code, magic_links for a link):
//   * only mail from the recipe's sender, on the recipe's own domains, dated after our press (and matching subjectRe)
//   * a link is opened only when it is https and on the recipe's domains (the domain ceiling); a code is typed into the
//     one text field of the dialog our press opened
//   * the link or code is used once, in memory: never logged, never returned, never in a reason (reasons are fixed words)
//   * nothing is pressed twice. The one button after it (`button`) is pressed once, and only when exactly one is there
//   * no mail in the reader's bounded wait, a reader the settings keep closed, or anything not exactly as expected:
//     "pending". The delete was pressed and is not proven, the stores are kept, `keystand check` settles it later
// What the page is asked is behind `EmailConfirmUi`, so the rules are tested on plain data with no browser and no mailbox
// (tests/deno/revoke_email_test.ts). revoke.ts builds the real one; `revoke.method: "auto"` can call this the same way.
import { urlOn } from "../core/pyurl.ts";
import {
  cleanEmailConfirm,
  EMAIL_CONFIRM_PENDING,
  EMAIL_CONFIRM_SINCE_MIN,
  type EmailConfirmSpec,
} from "../core/recipe/email_confirm.ts";

export interface MailQuery {
  from: string;
  /** minutes back the message may be dated */
  since: number;
  /** our delete press, epoch ms: nothing older is read */
  after: number;
  subjectRe?: string;
}

/** The sign-in mail readers, each present only while its own setting is on. */
export interface RevokeMail {
  code?: (q: MailQuery) => Promise<string | null>;
  link?: (q: MailQuery) => Promise<{ url?: string; reason?: string }>;
}

/** A set of elements on the page (a Playwright locator, or a test's stand-in). */
export interface Loc {
  count(): Promise<number>;
  click(o?: { timeout?: number }): Promise<void>;
  fill(value: string, o?: { timeout?: number }): Promise<void>;
}

export interface EmailConfirmUi {
  url(): string;
  goto(url: string): Promise<void>;
  wait(ms: number): Promise<void>;
  /** a CAPTCHA the person can see: no mail is waited for behind one */
  captcha(): Promise<boolean>;
  /** the visible text fields of the dialog our press opened */
  codeFields(): Loc;
  /** the buttons with this name in that dialog */
  dialogButtons(name: string): Loc;
  /** the buttons with this name on the page the link opened */
  pageButtons(name: string): Loc;
}

export type EmailEnd =
  /** the confirmation was acted on: the usual proof (the reloaded list, the check) decides */
  | { done: true; how: "link" | "code" }
  /** pressed, not proven. `why` is EMAIL_CONFIRM_PENDING; `reason` is fixed words */
  | { done: false; why: typeof EMAIL_CONFIRM_PENDING; reason: string };

const pending = (reason: string): EmailEnd => ({
  done: false,
  why: EMAIL_CONFIRM_PENDING,
  reason: `${EMAIL_CONFIRM_PENDING}: ${reason}. The delete was pressed once and is not finished; nothing was retried`,
});

/** Exactly one of them within `tries` looks a second apart. */
async function single(ui: EmailConfirmUi, loc: Loc, tries: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await loc.count().catch(() => 0) === 1) return true;
    if (i < tries - 1) await ui.wait(1000);
  }
  return false;
}

/** Reasons of the link reader (tools/pw_signin.ts REASONS) that mean a link was there and was refused. */
const LINK_REFUSED = new Set(["link-off-domain", "link-not-https", "links-several", "link-rejected"]);

export async function finishByEmail(
  ui: EmailConfirmUi,
  spec: unknown,
  ctx: { domains: string[]; pressedAt: number; mail?: RevokeMail | null },
): Promise<EmailEnd> {
  const s: EmailConfirmSpec | null = cleanEmailConfirm(spec, ctx.domains);
  if (!s) return pending("the recipe's emailConfirm is not usable");
  if (!Number.isFinite(ctx.pressedAt) || ctx.pressedAt <= 0) return pending("the time of the press is not known");
  const q: MailQuery = {
    from: s.from,
    since: EMAIL_CONFIRM_SINCE_MIN,
    after: ctx.pressedAt,
    ...(s.subjectRe ? { subjectRe: s.subjectRe } : {}),
  };

  if (s.kind === "code") {
    const read = ctx.mail?.code;
    // no reader = the person's settings keep mail closed (email_codes off): nothing is read, the person confirms
    if (!read) return pending("the site emailed a code and your settings keep mail closed (email_codes)");
    // nothing asks for a code: no mail is read
    const fields = ui.codeFields();
    if (!await single(ui, fields, 10)) return pending("no single field asks for the emailed code");
    if (await ui.captcha().catch(() => true)) return pending("a CAPTCHA is shown");
    const code = await read(q).catch(() => null);
    if (!code || !/^[A-Za-z0-9]{4,10}$/.test(code)) return pending("no confirmation code arrived in time");
    if (!urlOn(ui.url(), ctx.domains)) return pending("the tab left the recipe's domains");
    if (await fields.count().catch(() => 0) !== 1) return pending("the code field is no longer there");
    const btn = ui.dialogButtons(s.button!);
    if (await btn.count().catch(() => 0) !== 1) return pending("the dialog has no single button to send the code with");
    try {
      await fields.fill(code, { timeout: 15000 });
      await btn.click({ timeout: 15000 }); // once
    } catch {
      return pending("the code could not be entered");
    }
    await ui.wait(1500);
    return { done: true, how: "code" };
  }

  const read = ctx.mail?.link;
  if (!read) return pending("the site emailed a confirmation link and your settings keep mail closed (magic_links)");
  const got = await read(q).catch(() => ({ reason: "no-email" } as { url?: string; reason?: string }));
  if (!got?.url) {
    return pending(
      LINK_REFUSED.has(String(got?.reason))
        ? "the emailed link is not one https link on the site's own domains, so it was not opened"
        : "no confirmation email arrived in time",
    );
  }
  // judged again here, before any navigation: https, no user info, no port, on the recipe's domains
  let ok = false;
  try {
    const u = new URL(got.url);
    ok = u.protocol === "https:" && !u.username && !u.password && urlOn(u.href, ctx.domains);
  } catch { /* not a URL */ }
  if (!ok) return pending("the emailed link is not one https link on the site's own domains, so it was not opened");
  try {
    await ui.goto(got.url);
  } catch {
    return pending("the emailed link did not open");
  }
  await ui.wait(1500);
  if (!urlOn(ui.url(), ctx.domains)) {
    return pending("the emailed link led off the recipe's domains; nothing more was pressed");
  }
  if (s.button) {
    const btn = ui.pageButtons(s.button);
    if (!await single(ui, btn, 10)) {
      return pending("the page the link opened has no single button of the recipe's name");
    }
    try {
      await btn.click({ timeout: 15000 }); // once
    } catch {
      return pending("the button on the page the link opened could not be pressed");
    }
    await ui.wait(1500);
    if (!urlOn(ui.url(), ctx.domains)) return pending("the confirm led off the recipe's domains");
  }
  return { done: true, how: "link" };
}
