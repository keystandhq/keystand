---
title: Free alternative to Google AI Studio image models: FLUX on Cloudflare
date: 2026-12-17
desc: I gave the same coffee shop to three Google image models and three FLUX models you can run for free on Cloudflare. Drag to compare.
---
**Update, 2026-12-20:** since Keystand 1.1.0, `keystand cloudflare setup` is gone. The first time, run `keystand get cloudflare --creator` instead (add `--account` and the login's name if you have several), then the command below as before. See the [Cloudflare guide](/docs/guides/cloudflare/).

Ok so Google makes awesome image models. They are called Nano Banana. I will never get over this.

You get your Google AI Studio API key, you feel great, you try to make one (1) picture and you find out that none of the image models are on the free tier. Betrayal.

BUT. Cloudflare will let you run FLUX for free. And some of the FLUX pictures are so good I think I like them more than the Google ones.

Drag the slider. The picture on the left cost money. The picture on the right was free.

{{compare}}

## So can you tell?

Everyone says they can tell which pictures come from the expensive models. Ok then. One of these cost me actual money.

{{guess}}

## The contestants

I gave all six models the same four prompts: a coffee shop in Lisbon called Keystand Coffee (humble), a gorgeous waitress, a bouquet of flowers that says Happy Valentines Day, and then all three in one picture to stress them out.

| Model | Price per image | My review |
|---|---|---|
| Nano Banana Pro | $0.134 | Annoyingly perfect |
| Nano Banana 2 | $0.067 | I asked for a green apron. It keeps embroidering a logo on. In one photo she works at Daily Grind Café, in another at Keystand Coffee |
| Nano Banana 3 | $0.034 | Got everything right for 3 cents. Show off |
| **FLUX 2 Dev** | **Free**, a handful a day | My favourite. Look at that shopfront. LOOK AT IT |
| **FLUX 2 Klein** | **Free**, about 7 a day | 4 seconds. Gorgeous. Cannot spell |
| **FLUX 1 Schnell** | **Free**, about 170 a day | 2 seconds. A menace |

## A moment of silence for spelling

The Google models spelled everything right. All three free FLUX models did not. Even my favourite.

{{spelling}}

## Ok how free is free

Cloudflare gives you 10,000 "neurons" a day for free. Neurons are basically credits. Why they are called neurons, I do not know. You get 10,000 new ones every day at midnight UTC.

How many pictures you get depends on the model. Schnell is cheap, so you get about 170 a day at 1024px. Klein is hungry, so you get about 7. Dev is also hungry, so you get a handful, depending on how many steps you run. I made 12 FLUX images for this post, tried to make a 13th, and Cloudflare told me I was out of neurons for the day. So, respect the neurons.

All of this is from [the Cloudflare pricing page](https://developers.cloudflare.com/workers-ai/platform/pricing/), December 2026.

## Do it yourself

You need a Cloudflare API token that is allowed to use Workers AI. Normally this is where you lose 10 minutes in a dashboard clicking permission checkboxes. I built a tool called Keystand so I never have to do that again. You run this:

```sh
keystand get cloudflare --perm workers-ai:read,workers-ai:edit,account:read
```

That one command makes the token and puts it in your `.env` with your account id. It took 16 seconds for me and I never saw the key. ([Install Keystand](/setup/), it is free too.)

The very first time, run `keystand cloudflare setup` once. That connects Keystand to your Cloudflare account. And if you have more than one Cloudflare account, add `--account` and the name of the one you want.

Then save this as `flux.mjs`:

```js
import { writeFileSync } from "node:fs";

const { CLOUDFLARE_ACCOUNT_ID: id, CLOUDFLARE_API_TOKEN: token } = process.env;

const res = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
  {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "a banana in a tiny apron serving espresso" }),
  },
);

const data = await res.json();
if (!data.success) throw new Error(JSON.stringify(data.errors));

writeFileSync("banana.jpg", Buffer.from(data.result.image, "base64"));
console.log("done! open banana.jpg");
```

And run it:

```sh
node --env-file=.env flux.mjs
```

That is the whole thing. You have a banana now.

## Which one should you use

- **You are shipping it to customers and there is text in the image:** Nano Banana 3. 3 cents. Just pay the 3 cents.
- **You want beautiful images for your side project and you are broke:** FLUX 2 Dev.
- **You want to generate 200 cursed thumbnails at 2am:** Schnell. This is what it was born for.

If you make a picture with this please send it to me. Especially if FLUX misspells something.

Neel
