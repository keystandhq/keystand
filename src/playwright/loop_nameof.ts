// STUB of nameOf() until the step 1 branch (engine-step1) lands: one function names any control from the words the
// page gives it. Same name and the same order as the design (docs: rethink brief item 2). On rebase, delete this file and
// import nameOf from step 1; loop.ts only needs `nameOf(parts) -> string`.
//
// Order: visible text, aria-label, the label of an input, <img alt>, svg <title>, an inner aria-label/title, the title
// attribute, the placeholder, the link's host/path words, data-testid, the name attribute, a class word (last).

export interface NameParts {
  text?: string;
  ariaLabel?: string;
  labelText?: string;
  alt?: string;
  svgTitle?: string;
  innerLabel?: string;
  title?: string;
  placeholder?: string;
  href?: string;
  testid?: string;
  nameAttr?: string;
  cls?: string;
}

const tidy = (s: unknown): string => typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 80) : "";

/** The words in an address: host without www and its path segments ("accounts.google.com/o/oauth2" -> "google oauth2"). */
function hrefWords(href: string): string {
  try {
    // an address with a host is parsed; a relative one has no host of its own, so only its path is read
    const abs = /^([a-z][a-z0-9+.-]*:)?\/\//i.test(href);
    const u = abs ? new URL(href.startsWith("//") ? "https:" + href : href) : null;
    const host = u ? u.hostname.replace(/^www\./, "").split(".").slice(-2, -1) : [];
    const path = u ? u.pathname : href.split(/[?#]/)[0];
    return [...host, ...path.split("/").filter((p) => p && !/^[0-9a-f-]{8,}$/i.test(p))].join(" ").slice(0, 80);
  } catch {
    return "";
  }
}

/** A class word that says what the control is (btn-google, icon-trash): the last word of a short class that names one. */
function classWord(cls: string): string {
  const hit = cls.split(/\s+/).find((c) =>
    /(google|github|microsoft|gitlab|apple|trash|delete|close|dismiss|menu|copy)/i.test(c)
  );
  return hit ? hit.replace(/^(btn|button|icon|ic)[-_]/i, "").replace(/[-_]+/g, " ") : "";
}

export function nameOf(p: NameParts): string {
  for (
    const s of [
      p.text,
      p.ariaLabel,
      p.labelText,
      p.alt,
      p.svgTitle,
      p.innerLabel,
      p.title,
      p.placeholder,
      p.href ? hrefWords(p.href) : "",
      p.testid,
      p.nameAttr,
      p.cls ? classWord(p.cls) : "",
    ]
  ) {
    const t = tidy(s);
    if (t) return t;
  }
  return "";
}
