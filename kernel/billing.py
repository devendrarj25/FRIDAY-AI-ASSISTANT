"""FRIDAY · billing authority inside the kernel.

The desktop already owns the billing decision (``electron/billing-policy.cjs``
and ``electron/billing-firewall.cjs``). This module is NOT a second authority:
it is the same rule set, mirrored in Python, so that every request that leaves
the kernel — chat, planner, agent, companion/phone, background work — passes
the identical final check before any HTTP call is made.

The kernel never invents its own state: the desktop pushes the authoritative
billing record with the ``billing.set`` RPC. Until it does, paid and
unknown-cost models remain blocked. Local models and official free evidence
stay allowed. A stale price stays unverified.

Pure logic only (no I/O, no httpx) so it can be unit tested on its own.
"""

from __future__ import annotations

import time
from typing import Any

import local_engines
import privacy

GRANT_SCOPES = ("off", "request", "session", "always")

# Same list as electron/model-access.cjs officialFreeUsable().
OFFICIAL_FREE_SOURCES = frozenset(
    {
        "provider_pricing",
        "provider_free_plan",
        "provider_model_catalog",
        "provider_trial",
        "provider_router",
        "owner_declared",
        "live_probe",
        "local_runtime",
    }
)
FREE_MODES = frozenset({"ZERO_COST", "FREE_QUOTA", "FREE_CREDIT"})
FREE_ELIGIBILITY = frozenset({"ELIGIBLE", "RATE_LIMITED"})

DEFAULT_BILLING: dict[str, Any] = {
    "paidAccess": False,
    "autoPaidUsage": False,
    "killSwitch": False,
    "grantScope": "off",
    "grantUntil": 0,
    "grantedAt": 0,
}


class BillingBlocked(RuntimeError):
    """Raised at the provider boundary when a request would cost money."""


def _now_ms() -> int:
    return int(time.time() * 1000)


def _bool(value: Any, fallback: bool = False) -> bool:
    return value if isinstance(value, bool) else fallback


def _num(value: Any) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def normalise(raw: Any) -> dict[str, Any]:
    """Any stored/received shape becomes a complete, safe billing record."""
    source = raw if isinstance(raw, dict) else {}
    scope = source.get("grantScope")
    return {
        "paidAccess": _bool(source.get("paidAccess")),
        "autoPaidUsage": _bool(source.get("autoPaidUsage")),
        "killSwitch": _bool(source.get("killSwitch")),
        "grantScope": scope if scope in GRANT_SCOPES else "off",
        "grantUntil": _num(source.get("grantUntil")),
        "grantedAt": _num(source.get("grantedAt")),
    }


def grant_active(billing: Any, now: int | None = None) -> bool:
    state = normalise(billing)
    now = _now_ms() if now is None else now
    if state["grantScope"] in ("always", "request"):
        return True
    if state["grantScope"] == "session":
        return state["grantUntil"] > now
    return False


def paid_unlocked(billing: Any, now: int | None = None) -> tuple[bool, str]:
    state = normalise(billing)
    if state["killSwitch"]:
        return False, "emergency kill switch is on — paid models are blocked"
    if state["paidAccess"]:
        return True, "paid AI access is enabled by the owner"
    if grant_active(state, now):
        return True, f"paid usage granted for this {state['grantScope']}"
    return False, "paid AI access is off — free and local models only"


def _as_record(model: Any) -> tuple[dict[str, Any], dict[str, Any] | None]:
    options = getattr(model, "options", None)
    if not isinstance(options, dict):
        options = model if isinstance(model, dict) else {}
    record = options.get("accessRecord")
    if not isinstance(record, dict):
        nested = options.get("meta")
        if isinstance(nested, dict) and isinstance(nested.get("accessRecord"), dict):
            record = nested["accessRecord"]
        else:
            record = None
    return options, record


def record_stale(record: dict[str, Any] | None) -> bool:
    """14-day pricing failure, or an evidence flag the desktop already set."""
    if not isinstance(record, dict):
        return False
    if record.get("failureReason") == "pricing_stale":
        return True
    evidence = record.get("evidence")
    return isinstance(evidence, dict) and evidence.get("stale") is True


def official_free_usable(record: dict[str, Any] | None) -> bool:
    """Mirror ``officialFreeUsable`` in electron/model-access.cjs.

    A stale price is not usable, even when the source is on this list.
    """
    if not isinstance(record, dict) or record_stale(record):
        return False
    mode = str(record.get("billingMode") or "").upper()
    elig = str(record.get("eligibility") or "").upper()
    if mode not in FREE_MODES or elig not in FREE_ELIGIBILITY:
        return False
    evidence = record.get("evidence")
    source = str(evidence.get("source") or "") if isinstance(evidence, dict) else ""
    return source in OFFICIAL_FREE_SOURCES


def billing_class(model: Any) -> str:
    """ "free" | "paid" | "unknown". Unknown remains distinct from paid."""
    if model is None:
        return "unknown"
    options, record = _as_record(model)
    kind = str(options.get("type") or getattr(model, "kind", "") or "").lower()
    provider = str(options.get("provider") or getattr(model, "provider", "") or "").lower()
    # A name never makes a remote host free: the endpoint must also be local (privacy.endpoint_allows_local).
    if (
        kind == "local" or local_engines.is_local_kind(kind) or local_engines.is_local_kind(provider)
    ) and privacy.endpoint_allows_local(model):
        return "free"
    if isinstance(record, dict):
        mode = str(record.get("billingMode") or "").upper()
        elig = str(record.get("eligibility") or "").upper()
        ver = str(record.get("verification") or "").upper()
        if elig in ("EXHAUSTED", "NOT_ELIGIBLE"):
            return "paid" if mode == "PAID" else "unknown"
        # Stale wins over a verified or official free stamp.
        if record_stale(record):
            return "unknown"
        if ver == "VERIFIED" and mode in FREE_MODES and elig in FREE_ELIGIBILITY:
            return "free"
        if official_free_usable(record):
            return "free"
        if mode == "PAID":
            return "paid"
        return "unknown"
    access = str(options.get("access") or options.get("billingClass") or "").lower()
    if access in ("free", "paid"):
        return access
    return "unknown"


def is_billable(model: Any) -> bool:
    return billing_class(model) != "free"


def _record(model: Any) -> dict[str, Any] | None:
    options = getattr(model, "options", None)
    if not isinstance(options, dict):
        options = model if isinstance(model, dict) else {}
    record = options.get("accessRecord")
    return record if isinstance(record, dict) else None


def block_copy(klass: str, record: dict[str, Any] | None, paid_reason: str) -> dict[str, str]:
    """Same four labels as electron/billing-firewall.cjs blockCopy."""
    stale = bool(record) and (
        record.get("failureReason") == "pricing_stale"
        or (isinstance(record.get("evidence"), dict) and record["evidence"].get("stale") is True)
    )
    mode = str((record or {}).get("billingMode") or "").upper()
    elig = str((record or {}).get("eligibility") or "").upper()
    if stale:
        return {
            "blockKind": "unverified",
            "reason": "pricing info is stale, refresh now. Blocked: unverified, tap to mark free or refresh.",
        }
    if elig == "EXHAUSTED" and mode != "PAID":
        return {
            "blockKind": "quota",
            "reason": "free quota ended. Wait, or switch to another free model.",
        }
    if elig == "RATE_LIMITED" and mode in ("ZERO_COST", "FREE_QUOTA", "FREE_CREDIT"):
        return {
            "blockKind": "quota",
            "reason": "Wait, or switch to another free model. This is a rate limit, not a billing error.",
        }
    if klass == "unknown":
        return {
            "blockKind": "unverified",
            "reason": "blocked: unverified, tap to mark free or refresh",
        }
    return {"blockKind": "paid", "reason": f"blocked: paid. {paid_reason}"}


def guard(
    model: Any,
    billing: Any,
    *,
    explicit_paid: bool = False,
    policy: str | None = None,
    budget: Any = None,
    now: int | None = None,
) -> dict[str, Any]:
    """The final check. Mirrors ``guardProviderRequest`` in the main process."""
    klass = billing_class(model)
    if policy == "paid-only" and klass != "paid":
        return {
            "allowed": False,
            "billingClass": klass,
            "requiresApproval": False,
            "reason": "the current cost mode is paid-only — free and unverified models are excluded",
        }
    if klass == "free":
        return {"allowed": True, "billingClass": klass, "reason": "free or local model"}

    if policy == "free-only":
        return {
            "allowed": False,
            "billingClass": klass,
            "requiresApproval": True,
            "reason": "usage policy is free only",
        }

    record = _record(model)
    unlocked, reason = paid_unlocked(billing, now)
    if not unlocked:
        copy = block_copy(klass, record, reason)
        return {
            "allowed": False,
            "billingClass": klass,
            "requiresApproval": True,
            "blockKind": copy["blockKind"],
            "reason": copy["reason"],
        }

    state = normalise(billing)
    authorised = explicit_paid or grant_active(state, now) or state["autoPaidUsage"]
    capped = budget_block(budget, usd_per_million(model)) if authorised else None
    if capped:
        return {
            "allowed": False,
            "billingClass": klass,
            "requiresApproval": True,
            "blockKind": "budget",
            "reason": capped,
        }
    if explicit_paid or grant_active(state, now):
        return {"allowed": True, "billingClass": klass, "reason": "owner authorised this request"}
    if state["autoPaidUsage"]:
        return {
            "allowed": True,
            "billingClass": klass,
            "reason": "automatic paid usage is enabled by the owner",
        }
    return {
        "allowed": False,
        "billingClass": klass,
        "requiresApproval": True,
        "reason": "automatic routing may not spend — pick this model explicitly",
    }


NO_PRICE_UNDER_CAP = (
    "a spending cap is set and FRIDAY cannot read what this costs, so it could not be counted. "
    "Pick a model with a published price, or take the cap off in Models > Limits"
)


def normalise_budget(raw: Any) -> dict[str, Any]:
    """The desktop's verdict on the owner's spending cap. ``leftUsd`` is what may still be spent, or None."""
    source = raw if isinstance(raw, dict) else {}
    left = source.get("leftUsd")
    return {
        "configured": source.get("configured") is True,
        "allows": source.get("allows") is not False,
        "reason": str(source.get("reason") or "")[:200],
        "leftUsd": float(left) if isinstance(left, (int, float)) and not isinstance(left, bool) else None,
    }


def usd_per_million(model: Any) -> tuple[float, float] | None:
    """Dollars per million input and output tokens as the desktop read them, or None: unknown is never 0."""
    price = (getattr(model, "options", None) or {}).get("usdPerMillion")
    if not isinstance(price, dict):
        return None
    pair = [
        float(value)
        for value in (price.get("input"), price.get("output"))
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0
    ]
    return (pair[0], pair[1]) if len(pair) == 2 else None


def budget_block(budget: Any, price: tuple[float, float] | None) -> str | None:
    """Why the owner's spending cap stops a paid call, or None. Mirrors ``budgetBlock`` in the main process."""
    state = normalise_budget(budget)
    if not state["configured"]:
        return None
    if not state["allows"]:
        return f"{state['reason']}. Free and local models still answer; the cap is in Models > Limits"
    return None if price else NO_PRICE_UNDER_CAP


class UseMeter:
    """What one billable call really used: the counts the provider reported, and an estimate for a request it reported
    nothing for (an answer stopped half way is billed too)."""

    def __init__(self, model_id: str) -> None:
        self.model_id = model_id
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.reports = 0
        self.loose_text = 0.0
        self.estimated = False

    def reported(self, prompt_tokens: int, completion_tokens: int) -> None:
        self.prompt_tokens += prompt_tokens
        self.completion_tokens += completion_tokens
        self.reports += 1
        self.loose_text = 0.0

    def text(self, tokens: float) -> None:
        self.loose_text += tokens

    def close(self, prompt_estimate: float, requests: int, *, failed: bool, before_work: bool) -> dict[str, Any] | None:
        """The row to count, or None when nothing was billed. ``requests`` is how many the wire really sent."""
        open_request = self.loose_text > 0 or (failed and not before_work)
        rounds = 1 if open_request else 0
        if not self.reports and not (failed and before_work):
            rounds = max(rounds, requests)
        if requests <= 0:
            rounds = 0
        if rounds:
            self.prompt_tokens += round(max(0.0, prompt_estimate) * rounds)
            self.completion_tokens += round(self.loose_text)
            self.estimated = True
        if not (self.prompt_tokens or self.completion_tokens):
            return None
        return {
            "modelId": self.model_id,
            "promptTokens": self.prompt_tokens,
            "completionTokens": self.completion_tokens,
            "estimated": self.estimated,
        }


def consume_grant(billing: Any) -> dict[str, Any]:
    """Spend a one-shot ("this request") unlock.

    Mirrors ``consumeGrant`` in ``electron/billing-policy.cjs``. The kernel is
    the process that actually opens the provider connection, so it must spend
    the grant itself the moment it authorises a billable request — otherwise a
    second kernel-side request (planner, companion, agent) could ride the same
    one-shot unlock before the desktop's own record reaches us again.
    """
    state = normalise(billing)
    if state["grantScope"] != "request":
        return state
    return {**state, "grantScope": "off", "grantUntil": 0}


def describe_block(verdict: dict[str, Any], model: Any) -> str:
    label = getattr(model, "label", None) or getattr(model, "id", None) or "this model"
    kind = verdict.get("billingClass")
    prefix = "paid model" if kind == "paid" else "model with unverified billing"
    return f"{label} is a {prefix} — blocked: {verdict.get('reason', 'not authorised')}"
