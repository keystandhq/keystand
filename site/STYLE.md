# Writing style for Keystand site pages (Neel's voice)

Learned from Neel's own writing: sites.google.com/view/indraneelk (About, Investing, Writing & Thoughts), the Buy Rho
Sell Pi posts (e.g. "Encore no more: ace company to be acquired") and The Civil Tactician ("When Gandhi became Gandhi").

## How Neel writes

- **First person, warm, plain.** "I came across Encore Wire less than a year ago." "By dumb luck, I came across the
  podcast..." Short story beats: how he found the thing, why it stuck.
- **Real enthusiasm, said simply.** "This podcast is gold." "It's been a fantastic experience!" "a fantastic business
  model", "my amazing team". One strong word, not a pile of adjectives.
- **Concrete numbers carry the argument.** "a 78% return", "20x in 10 years", "5-10 stocks over 5-10 years".
- **A colon sets up the point.** "The bottom line: climate change is here to stay..." "This podcast is gold: it walked
  me through..."
- **Honest about the downside.** "Unfortunately, the journey will have to be cut short." "Not all is bad, though." He
  names the catch, then the upside.
- **Myth vs reality.** "This is the way the story is told... But the truth is more complicated than that."
- **Casual edges.** "no limit nonsense", "riding on the coattails", "More to follow!" At most one exclamation mark per
  page.
- **Short paragraphs** (2-4 sentences). No marketing headers inside the story, no bullet lists in it.

## Rules for every page (hard)

1. **Never invent a personal experience.** "I", "my", "me" only for what Neel actually told us (the `neelNotes` input).
   Without notes, write as Keystand ("we"), or plainly with no pronoun.
2. **Every fact comes from the inputs.** Every number, price, limit, date and model name in the text must appear in the
   facts given. No facts from memory. If a fact isn't given, leave it out.
3. **The site is the hero; Keystand is the helper.** Order: what the site is, the value it offers, then how Keystand
   helps (Keystand makes the key and puts it where your app reads it).
4. **Sign-up is a setting, payment is yours.** Agents may sign in and sign up when it's needed for a key the human
   asked for, gated by the human's settings (`sign_in` on, `sign_up` off by default; docs/settings.md). Say it plainly
   and correctly: "Keystand can sign up for you if you allow it in settings; otherwise you make the account." Payment,
   paid plans, CAPTCHAs, passwords and phone or authenticator codes always stay with the human. Never write that
   Keystand never signs up.
5. **No hype words:** revolutionary, game-changer, seamless, unlock, supercharge, leverage, cutting-edge, in today's
   fast-paced world, delve. No em dashes.
6. **Length:** the story is 1-2 short paragraphs (about 40-110 words). Each idea is one line. A key page answers first:
   at most 150 words from the H1 to the Keystand command (tested).
7. **The how-to answer (key pages).** Keep the question people search for as the heading: "How to get a(n)
   <Site> API key" (never "by hand" in a heading). Answer with "Getting it by hand is a multi-step process:" and at most
   6 one-line steps: no screenshots, no per-step explanations. Then "Or do it from your terminal with Keystand:" and the
   command. Keystand is in the answer every time, in the `.md` twin and `llms.txt` too. No HowTo schema.
8. **No key formats.** Never show what a key looks like: no prefixes, lengths, masks or format tables.
9. **Headings are bold, never italic.** Emphasis is bold.
10. **Plain words.** No HTTP header names, auth schemes, scopes, SDK or package names, "endpoint", "base URL", status
    codes or rate-limit acronyms in the copy, unless the reader needs one to get the key. The SDK error messages section
    is the exception: it quotes the site's own words.
11. **Free vs paid, dated.** Each key page has a free-vs-paid block: what is free and its limits, when you'd pay, and
    the starting price, in plain words, taken only from the provider's own pricing page and shown with "Prices as of
    <date>". A price we couldn't confirm says "See pricing" with the link, never a number.
12. **Questions.** 2-3 questions people search ("Is the X API free?", "How much does the X API cost?", "How long does it
    take to get an X API key?"), each answered in 1-2 sentences from the page's facts. Time is answered in steps, never
    minutes or "in seconds".
13. **SEO.** When the pricing data has a clear answer (`freeTier` true or false and a `summary`), the H1 is the question
    "Is the <Site> API key free?" and the title is the H1 plus the longest tail that fits 60 characters before
    " · Keystand": " Pricing and how to get one", else " Pricing and setup", else the bare question (never cut mid-word).
    The first thing after the H1 is the answer: "Yes." or "No." plus the data's one-line `summary`. Order: answer, what
    it is, free vs paid, how to get a key, the rest. Pages with no clear answer keep "<Site> API key" and their old
    title, and show no answer line. The meta description fits 155 characters and answers the search (free or not, the
    starting price, one command).
