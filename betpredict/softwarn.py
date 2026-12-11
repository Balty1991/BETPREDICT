"""Erori „moi”: un pas opțional a eșuat, dar rularea merge mai departe. Până acum unele ajungeau doar în log;
acum se strâng aici și intră în meta.warnings → aplicația arată „date parțiale” (11.12)."""
from typing import Any, Dict, List

_W: List[Dict[str, Any]] = []


def soft(step: str, exc: BaseException) -> None:
    print(f"{step}: {exc}")
    _W.append({"step": step, "error": f"{type(exc).__name__}: {exc}"})


def drain() -> List[Dict[str, Any]]:
    out = list(_W)
    _W.clear()
    return out
