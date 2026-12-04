"""KeyGal sinks: built-in adapters that store, find, read and delete a minted key.

Built-in adapters only: no webhook/http/exec/script sink and no dynamic plugin loading.
"""
from .base import Secret, SinkError, KeyCtx, Query  # noqa: F401
from .registry import SINKS, make  # noqa: F401
