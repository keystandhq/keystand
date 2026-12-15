// The fixed set of built-in stores (kgstores/registry.py), in the same order. Nothing is loaded from outside this
// folder. Importing this module also loads runner.ts, which registers the default CLI runner with base.ts.
import "./runner.ts";
import type { Store, StoreInit } from "./base.ts";
import * as authsome from "./authsome.ts";
import * as aws_sm from "./aws_sm.ts";
import * as azure_kv from "./azure_kv.ts";
import * as bw from "./bw.ts";
import * as doppler from "./doppler.ts";
import * as env_file from "./env_file.ts";
import * as firebase from "./firebase.ts";
import * as fly from "./fly.ts";
import * as gcp_sm from "./gcp_sm.ts";
import * as gh_secret from "./gh_secret.ts";
import * as infisical from "./infisical.ts";
import * as keychain from "./keychain.ts";
import * as latchkey from "./latchkey.ts";
import * as netlify from "./netlify.ts";
import * as onecli from "./onecli.ts";
import * as op from "./op.ts";
import * as pass_ from "./pass_.ts";
import * as railway from "./railway.ts";
import * as render from "./render.ts";
import * as secret_tool from "./secret_tool.ts";
import * as supabase from "./supabase.ts";
import * as vault from "./vault.ts";
import * as vercel from "./vercel.ts";
import * as wincred from "./wincred.ts";
import * as wrangler from "./wrangler.ts";

export type StoreClass = typeof Store & (new (opts?: Record<string, any> | null, init?: StoreInit) => Store);

export const STORES: Record<string, StoreClass> = {};
for (
  const mod of [
    env_file,
    keychain,
    secret_tool,
    wincred,
    op,
    bw,
    doppler,
    vault,
    infisical,
    aws_sm,
    gcp_sm,
    azure_kv,
    pass_,
    gh_secret,
    vercel,
    wrangler,
    fly,
    supabase,
    firebase,
    railway,
    render,
    netlify,
    latchkey,
    authsome,
    onecli,
  ]
) {
  for (const cls of mod.STORES as StoreClass[]) STORES[cls.storeName] = cls;
}

export const ORDER: string[] = Object.keys(STORES);

export function make(name: string, opts: Record<string, any> | null = null, init: StoreInit = {}): Store {
  const cls = Object.hasOwn(STORES, name) ? STORES[name] : undefined;
  if (!cls) throw new Error(`unknown store ${name}`); // Python: KeyError
  return new cls(opts, init);
}
