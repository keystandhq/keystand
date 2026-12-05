"""Compatibility shim: the package is now `kgstores` ("sink" became "store").

`import kgsinks`, `from kgsinks import flow` and `import kgsinks.base` keep working for one release and
give the very same module objects as `kgstores` (so classes and isinstance checks match). Old class
names (`Sink`, `SinkError`, `SinkStatus`, `SINKS`) are aliases. New code imports `kgstores`.
"""
import importlib as _importlib
import pkgutil as _pkgutil
import sys as _sys

import kgstores as _new
from kgstores import *  # noqa: F401,F403
from kgstores import base as _base, registry as _registry

for _m in _pkgutil.iter_modules(_new.__path__):
    _mod = _importlib.import_module(f"kgstores.{_m.name}")
    _sys.modules[f"{__name__}.{_m.name}"] = _mod
    globals()[_m.name] = _mod

Sink, SinkError, SinkStatus = _base.Store, _base.StoreError, _base.StoreStatus
_base.Sink, _base.SinkError, _base.SinkStatus = Sink, SinkError, SinkStatus
SINKS = _registry.STORES
_registry.SINKS = SINKS
