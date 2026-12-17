---
title: Free alternative to Google AI Studio image models: FLUX on Cloudflare
date: 2026-12-17
desc: I gave the same coffee shop to three Google image models and three FLUX models you can run for free on Cloudflare. Drag to compare.
---
Ok so Google makes awesome image models. They are called Nano Banana. I will never get over this.

You get your Google AI Studio API key, you feel great, you try to make one (1) picture and you find out that none of the image models are on the free tier. Betrayal.

BUT. Cloudflare will let you run FLUX for free. And some of it is so good I think I like it better.

Drag the slider. Left one costs money. Right one does not.

{{compare}}

## So can you tell?

I feel like everyone says they can tell. Ok then. One of these cost me actual money.

{{guess}}

## The contestants

I gave all six the same four prompts. A coffee shop in Lisbon called Keystand Coffee (humble), a gorgeous waitress, a bouquet of flowers that says Happy Valentines Day, and then all of it at once to stress them out.

| Model | Price per image | My review |
|---|---|---|
| Nano Banana Pro | $0.134 | Annoyingly perfect |
| Nano Banana 2 | $0.067 | Embroidered Keystand on her apron without being asked. Employee of the month |
| Nano Banana 3 | $0.034 | Got everything right for 3 cents. Show off |
| **FLUX 2 Dev** | **Free** on Cloudflare | My favourite. Look at that shopfront. LOOK AT IT |
| **FLUX 2 Klein** | **Free**, about 7 a day | 4 seconds. Gorgeous. Cannot spell |
| **FLUX 1 Schnell** | **Free**, a few hundred a day | 2 seconds. A menace |

## A moment of silence for spelling

The Google ones spelled everything right. I would like to show you what the free ones did.

{{spelling}}

## Ok how free is free

Cloudflare gives you 10,000 "neurons" a day for free. I do not know what a neuron is. It resets every day at midnight UTC.

How many pictures that is depends on the model. Schnell sips them, so you get a few hundred. Klein drinks them, so you get about 7. I made 12 images for this post across the three, went to make a 13th, and Cloudflare told me I had used up my free allocation for the day. So, respect the neurons.

These are [their numbers](https://developers.cloudflare.com/workers-ai/platform/pricing/) as of December 2026.

## Do it yourself

You need a Cloudflare token with Workers AI on it. Normally this is where you lose 10 minutes in a dashboard clicking permission checkboxes. I built a thing so I never have to do that again:

```sh
keystand get cloudflare --perm workers-ai:read,workers-ai:edit,account:read
```

That signs in with your Chrome, makes the token and puts it in your `.env` with your account id. It took 16 seconds for me and I never saw the key. ([Install Keystand](/setup/), it is free too.)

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

If you make something with this please send it to me. Especially if it is misspelled.

Neel
