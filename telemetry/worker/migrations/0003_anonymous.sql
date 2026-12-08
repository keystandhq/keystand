-- Anonymous in fact (docs/telemetry.md, 2026-12-08):
-- - `run` (a random id per command) is gone: it served nothing, and no row needs an id another row could share.
-- - `ts` is the day (2026-12-07), no longer the hour: hours from one install showed its working hours (a time zone).
-- - versions are the release only (2.0.0, never a pre-release or build tag such as 2.0.0-phase4).
-- - row ids are random (the Worker picks them), so the order of rows says nothing about when within a day they
--   arrived or which came together; the rows already here are given random ids too.
-- - a browser value of brave or arc (never sent: they report Chrome's user agent) would read as chrome.
ALTER TABLE events DROP COLUMN run;
UPDATE events SET ts = substr(ts, 1, 10) WHERE length(ts) > 10;
UPDATE events SET version = substr(version, 1, instr(version, '-') - 1) WHERE instr(version, '-') > 0;
UPDATE batches SET version = substr(version, 1, instr(version, '-') - 1) WHERE instr(version, '-') > 0;
UPDATE events SET browser = 'chrome' WHERE browser IN ('brave', 'arc');
-- a site that isn't in the official library (sites/registry.json today) is "other": a privately taught recipe's
-- name could name a company.
UPDATE events SET site = 'other' WHERE site IS NOT NULL AND site NOT IN (
  'airtable', 'algolia', 'anthropic', 'apify', 'appwrite', 'assemblyai', 'atlassian', 'bfl', 'braintrust',
  'brave-search', 'cartesia', 'cerebras', 'clerk', 'cloudflare', 'cohere', 'composio', 'contentful', 'cursor',
  'deepgram', 'deepinfra', 'deepl', 'deepseek', 'doppler', 'e2b', 'elevenlabs', 'exa', 'fal', 'firecrawl',
  'fireworks', 'flyio', 'gitlab', 'godaddy', 'google-ai-studio', 'groq', 'huggingface', 'hyperbolic', 'kimi',
  'langfuse', 'linear', 'logfire', 'lumalabs', 'mistral', 'modal', 'neon', 'netlify', 'novita', 'openai',
  'openrouter', 'parallel', 'pinecone', 'polar', 'posthog', 'railway', 'render', 'replicate', 'resend', 'runway',
  'sanity', 'sentry', 'speechmatics', 'spider', 'stability', 'supabase', 'tavily', 'together', 'trigger-dev',
  'upstash', 'vercel', 'virlo', 'voyage', 'webshare', 'zai'
);
UPDATE events SET id = abs(random() % 9007199254740991) + 1;
UPDATE batches SET id = abs(random() % 9007199254740991) + 1;
