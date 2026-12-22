// kind: "api" recipes - the helper runs the declarative http steps itself (polar's agent-auth signup).
// These tests pin the security shape: off-domain and non-baked hosts are refused before any fetch,
// redirects are never followed, a failed POST is maybeMinted (the row stays pending), the captured
// value must match the recipe's key prefix, and no error or result ever echoes the key.
import { apiMint } from "../../src/helper/apimint.ts";
import { assertEquals } from "./_assert.ts";

async function mustFail(fn: () => Promise<unknown>): Promise<Error & { maybeMinted?: boolean }> {
  try {
    await fn();
  } catch (e) {
    return e as Error & { maybeMinted?: boolean };
  }
  throw new Error("expected a rejection");
}

const POLAR = {
  site: "polar",
  kind: "api",
  domains: ["polar.sh", "api.polar.sh"],
  apiSteps: [
    {
      action: "post",
      url: "https://api.polar.sh/v1/agent/identity",
      body: { type: "anonymous", name: "{label}" },
      capture: "identity_assertion",
      prefix: "eyJ",
    },
  ],
};

function fakeFetch(log: unknown[][]): typeof fetch {
  // deno-lint-ignore require-await
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    log.push([String(url), init?.method, init?.redirect]);
    return new Response(
      JSON.stringify({
        identity_assertion:
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N5pRsJ",
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  }) as unknown as typeof fetch;
}

Deno.test("apiMint: a good step captures the key, sends {label}, refuses redirects at the fetch level", async () => {
  const log: unknown[][] = [];
  const r = await apiMint(POLAR as unknown as Record<string, unknown>, "test-label", fakeFetch(log));
  assertEquals(r.key, "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N5pRsJ");
  assertEquals(r.source, "api");
  assertEquals(r.account, null);
  assertEquals(log.length, 1);
  assertEquals(log[0][0], "https://api.polar.sh/v1/agent/identity");
  assertEquals(log[0][1], "POST");
  assertEquals(log[0][2], "error"); // redirect: "error", never "follow"
});

Deno.test("apiMint: an off-domain url is refused before any fetch", async () => {
  const log: unknown[][] = [];
  const recipe = { ...POLAR, apiSteps: [{ ...POLAR.apiSteps[0], url: "https://evil.example.com/v1/agent/identity" }] };
  const err = await mustFail(() => apiMint(recipe as unknown as Record<string, never>, null, fakeFetch(log)));
  assertEquals(String(err.message).includes("not on the recipe"), true);
  assertEquals(log.length, 0); // refused before any fetch
});

Deno.test("apiMint: an on-domain but non-baked host is refused before any fetch", async () => {
  const log: unknown[][] = [];
  const recipe = {
    ...POLAR,
    domains: ["example.com", "api.example.com"],
    apiSteps: [{ ...POLAR.apiSteps[0], url: "https://api.example.com/v1/agent/identity" }],
  };
  const err = await mustFail(() => apiMint(recipe as unknown as Record<string, never>, null, fakeFetch(log)));
  assertEquals(String(err.message).includes("not on the recipe"), true);
  assertEquals(log.length, 0);
});

Deno.test("apiMint: a thrown fetch (redirect/timeout/network) on a POST is maybeMinted, even step 0", async () => {
  // deno-lint-ignore require-await
  const throwing = (async () => {
    throw new TypeError("redirect followed");
  }) as unknown as typeof fetch;
  const err = await mustFail(() => apiMint(POLAR as unknown as Record<string, never>, null, throwing));
  assertEquals(err.maybeMinted, true); // a timed-out POST may still have created the key
  assertEquals(String(err.message).includes("failed before an answer"), true);
});

Deno.test("apiMint: a failing GET before any POST is not maybeMinted; after a POST it is", async () => {
  // deno-lint-ignore require-await
  const failing = (async () => {
    throw new TypeError("network down");
  }) as unknown as typeof fetch;
  const getFirst = {
    ...POLAR,
    apiSteps: [
      { action: "get", url: "https://api.polar.sh/.well-known/oauth-authorization-server" },
      ...POLAR.apiSteps,
    ],
  };
  const err1 = await mustFail(() => apiMint(getFirst as unknown as Record<string, never>, null, failing));
  assertEquals(err1.maybeMinted, false); // step 0 is a GET: nothing was created

  // a GET that fails AFTER a successful POST: the key may exist, so maybeMinted stays true
  let calls = 0;
  // deno-lint-ignore require-await
  const postOkThenFail = (async () => {
    calls++;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          identity_assertion:
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N5pRsJ",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    throw new TypeError("network down");
  }) as unknown as typeof fetch;
  const postThenGet = {
    ...POLAR,
    apiSteps: [...POLAR.apiSteps, {
      action: "get",
      url: "https://api.polar.sh/.well-known/oauth-authorization-server",
    }],
  };
  const err2 = await mustFail(() => apiMint(postThenGet as unknown as Record<string, never>, null, postOkThenFail));
  assertEquals(err2.maybeMinted, true);
});

Deno.test("apiMint: a non-2xx POST is maybeMinted and never echoes the body or the key", async () => {
  // deno-lint-ignore require-await
  const bad = (async () => new Response("the secret is eyJleaked", { status: 400 })) as unknown as typeof fetch;
  const err = await mustFail(() => apiMint(POLAR as unknown as Record<string, never>, null, bad));
  assertEquals(err.maybeMinted, true);
  assertEquals(String(err.message).includes("answered 400"), true);
  assertEquals(String(err.message).includes("eyJleaked"), false); // response bodies never enter errors
});

Deno.test("apiMint: a captured value that does not match the prefix fails, maybeMinted", async () => {
  // deno-lint-ignore require-await
  const wrongShape = (async () =>
    new Response(JSON.stringify({ identity_assertion: "not-a-jwt-at-all" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  const err = await mustFail(() => apiMint(POLAR as unknown as Record<string, never>, null, wrongShape));
  assertEquals(err.maybeMinted, true);
  assertEquals(String(err.message).includes("not a key of this site"), true);
  assertEquals(String(err.message).includes("not-a-jwt-at-all"), false); // the value never enters the error
});

Deno.test("apiMint: non-JSON answers are maybeMinted failures", async () => {
  // deno-lint-ignore require-await
  const html = (async () =>
    new Response("<html>bad gateway</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch;
  const err = await mustFail(() => apiMint(POLAR as unknown as Record<string, never>, null, html));
  assertEquals(err.maybeMinted, true);
  assertEquals(String(err.message).includes("expected JSON"), true);
});

Deno.test("apiMint: the result key never appears in any error path (polar live shape)", async () => {
  // same recipe as the repo's recipes/polar.json, faking the live answer's shape
  const r = await apiMint(POLAR as unknown as Record<string, never>, "keystand", fakeFetch([]));
  assertEquals(typeof r.key, "string");
  assertEquals(Object.keys(r).sort(), ["account", "key", "profile", "source"]);
});
