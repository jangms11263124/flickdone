"""보관 결과표와 새 실행을 대조한다. 지정한 묶음은 전체 개수·반례 ID가 같아야 한다."""

import argparse
import json
from pathlib import Path

RULES = ("OR", "BACK", "CONE", "AND")


def summarize(rows, kind):
    group = [row for row in rows if row["kind"] == kind]
    ids = [row["id"] for row in group]
    if len(ids) != len(set(ids)):
        raise ValueError(f"{kind}: 사례 ID 중복")
    return {
        "cases": len(group),
        "before": sum(row["before"] for row in group),
        "rules": {
            rule: {
                "after": sum(row["after_" + rule] for row in group),
                "violations": sum(row["viol_" + rule] for row in group),
                "violationCases": [row["id"] for row in group if row["viol_" + rule]],
            }
            for rule in RULES
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("actual", type=Path)
    parser.add_argument(
        "--kind", choices=("synthetic", "official"), action="append", required=True
    )
    args = parser.parse_args()
    recorded_path = Path(__file__).with_name("recorded-summary.json")
    recorded = json.loads(recorded_path.read_text(encoding="utf-8"))
    actual = json.loads(args.actual.read_text(encoding="utf-8"))
    # argparse로 선택한 묶음만 검사한다. 고객 파일이 없는 실행을 전체 166건 재현으로 보고하지 않는다.
    for kind in dict.fromkeys(args.kind):
        summary = summarize(actual, kind)
        expected = recorded["groups"][kind]
        if summary != expected:
            raise SystemExit(f"{kind}: 보관 결과표와 불일치\n{summary}")
        print(f"{kind}: {summary['cases']}건, 검토 수·반례 ID까지 보관 결과와 일치")


if __name__ == "__main__":
    main()
