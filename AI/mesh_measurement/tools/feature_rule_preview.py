"""Review-only policy comparison; never authorize a worker result or quote."""

import math


def preview_feature_rule(observed_mm, numerical_guard_mm, policy):
    threshold = policy["dfm_rules"]["min_feature_mm"]["warn_below"]
    values = (threshold, numerical_guard_mm)
    if any(
        type(value) not in (int, float) or not math.isfinite(value) or value <= 0
        for value in values
    ):
        raise ValueError("Policy threshold and numerical guard must be positive")
    if observed_mm is None:
        return "INCOMPLETE"
    if (
        type(observed_mm) not in (int, float)
        or not math.isfinite(observed_mm)
        or observed_mm <= 0
    ):
        raise ValueError("Observed feature must be positive and finite")
    if abs(observed_mm - threshold) <= numerical_guard_mm:
        return "BOUNDARY_REVIEW"
    return "WARN_EVIDENCE" if observed_mm < threshold else "INCOMPLETE"
