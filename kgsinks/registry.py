"""The fixed set of built-in sinks. Nothing is loaded from outside this package."""
from . import (aws_sm, azure_kv, bw, detect, doppler, env_file, fly, gcp_sm, gh_secret, infisical, keychain,
               latchkey, op, pass_, secret_tool, vault, vercel, wrangler)

SINKS = {}
for _mod in (env_file, keychain, secret_tool, op, bw, doppler, vault, infisical, aws_sm, gcp_sm, azure_kv,
             pass_, gh_secret, vercel, wrangler, fly, latchkey, detect):
    for _cls in _mod.SINKS:
        SINKS[_cls.name] = _cls

ORDER = list(SINKS)


def make(name, opts=None, *, env=None, runner=None, home=None):
    return SINKS[name](opts, env=env, runner=runner, home=home)
