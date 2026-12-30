---
title: Is the Gemini API free? What Google AI Studio's free tier covers
date: 2026-12-30
desc: Yes for many Gemini text, live and speech models; no for Nano Banana and every image model. Limits, the data catch, and free alternatives (Dec 2026).
---
**Yes, mostly.** Google AI Studio gives you a free Gemini API key, and many models are free to call. Not all of them, though, and the free ones come with a catch. Everything below is from Google's own [pricing page](https://aistudio.google.com/docs/pricing) and [rate limits page](https://aistudio.google.com/docs/rate-limits), December 2026.

## What is free

Many of the text, live, speech and transcription models are "Free of charge" on the free tier. That includes Gemini 4 Hydrogen, Gemini Helium, Gemini 3.8 Flash, Gemini 3.6 Flash, Gemini 3.5 Flash-Lite, Gemini 3.1 Flash-Lite, Gemini 2.5 Flash-Lite and the Live and TTS models.

## What is not free

Image models. Nano Banana 3, Nano Banana 2.1, Gemini 3.1 Flash Image, Gemini 3.1 Flash Lite Image and Gemini 3 Pro Image are all "Not available" on the free tier. So are Gemini Carbon, Gemini Neon, Gemini 3.1 Pro Preview, Genie 4 and Gemini Omni 1.2 Flash. Some image models can be tried inside Google AI Studio itself, but not through the API for free.

This is the moment most people go looking for an alternative. We compared three free FLUX models on Cloudflare with three Nano Banana models, same prompts: [Free alternative to Google AI Studio image models](/blog/free-alternative-google-ai-studio-image-models/).

## How the limits work

Limits are counted three ways: requests a minute, input tokens a minute and requests a day. Going over any one of them gets you an error, even if the other two are fine. They apply per project, not per API key, so making a second key in the same project gets you nothing extra. Daily quotas reset at midnight Pacific time, and each model's numbers are on the rate limit dashboard in Google AI Studio.

## The catch: your content

On the free tier, Google says your content is used to improve its products. On the paid tier, it is not, and the limits are higher. If you are sending anything private, that is the line to read twice.

## Free alternatives with their own API keys

If you want another free key, [Free Gemini API alternatives](/blog/free-gemini-api-alternatives/) covers four that Keystand has signed up for on a new account and made keys on: Cloudflare Workers AI (10,000 free neurons a day, and it runs image models), OpenRouter, Groq and Cohere. Each one is one command:

```sh
keystand get openrouter
```

## Getting the Gemini key itself

Getting it by hand is a multi-step process: open [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in, click **Create API key**, name it, and copy it before the dialog closes.

Or do it from your terminal with Keystand:

```sh
keystand get google-ai-studio
```

Keystand makes the key in your own Chrome and puts it in your `.env` or your vault, so your agent never sees it. Keystand can sign up for you if you allow it in settings; otherwise you make the account. Payment, passwords and phone codes stay with you. Prices and the full free-vs-paid summary are on the [Google AI Studio page](/get/google-ai-studio/). [Install Keystand](/setup/), it is free.
