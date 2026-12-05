"""The fixed set of built-in stores (detection, listing and matching: kgstores/stores.py).
Nothing is loaded from outside this package."""
from . import (aws_sm, azure_kv, bw, detect, doppler, env_file, firebase, fly, gcp_sm, gh_secret, infisical, keychain,
               latchkey, netlify, op, pass_, railway, render, secret_tool, supabase, vault, vercel, wrangler)

STORES = {}
for _mod in (env_file, keychain, secret_tool, op, bw, doppler, vault, infisical, aws_sm, gcp_sm, azure_kv,
             pass_, gh_secret, vercel, wrangler, fly, supabase, firebase, railway, render, netlify, latchkey, detect):
    for _cls in _mod.STORES:
        STORES[_cls.name] = _cls

ORDER = list(STORES)


def make(name, opts=None, *, env=None, runner=None, home=None):
    return STORES[name](opts, env=env, runner=runner, home=home)
