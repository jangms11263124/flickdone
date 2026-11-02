"""Reference comparison for ENCLOSED_CAVITY only; no overall quote approval."""


def preview_cavity_rule(result, policy):
    if (
        result.get("state") != "MEASURED"
        or type(result.get("hasEnclosedCavity")) is not bool
    ):
        return "INCOMPLETE"
    if not result["hasEnclosedCavity"]:
        return "PASS_RULE_ONLY"
    verdict = policy["dfm_rules"]["enclosed_cavity"]["result"]
    if verdict not in {"WARN", "FAIL"}:
        raise ValueError("Unsupported cavity warning policy")
    return verdict
