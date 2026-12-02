"""Contract 5.4: the plan the customer confirmed is checked again before any geometry runs."""

import unittest

import _paths  # noqa: F401
from nl3d_cpu.plan import validate_plan

GENERATE = {
    "generative": {"mode": "GENERATE", "promptEn": "A cute baby dragon figurine."},
    "operations": [
        {"op": "RESIZE", "axis": "LONGEST", "targetMm": 40.0, "keepProportions": True},
        {"op": "KEYRING_LOOP", "holeDiameterMm": 4.0, "bandThicknessMm": 2.0},
    ],
}


def paths(plan):
    return [error["path"] for error in validate_plan(plan)]


class PlanTests(unittest.TestCase):
    def test_malformed_faces_and_null_optional_numbers_are_rejected(self):
        for face in ([], {}, None, True):
            hole = {"op": "HOLE", "face": face, "diameterMm": 3, "through": True}
            self.assertEqual(
                paths({"generative": None, "operations": [hole]}),
                ["plan.operations.0.face"],
            )
        for field in ("holeDiameterMm", "bandThicknessMm"):
            self.assertEqual(
                paths(
                    {
                        "generative": None,
                        "operations": [{"op": "KEYRING_LOOP", field: None}],
                    }
                ),
                [f"plan.operations.0.{field}"],
            )

    def test_keyring_hole_has_nothing_to_set(self):
        # the CPU stage picks the place and the kind (eye pin or through hole)
        hole = {"op": "KEYRING_HOLE"}
        self.assertEqual(paths({"generative": None, "operations": [hole]}), [])
        for extra in ("face", "diameterMm", "holeDiameterMm"):
            self.assertEqual(
                paths({"generative": None, "operations": [{**hole, extra: "TOP"}]}),
                [f"plan.operations.0.{extra}"],
            )

    def test_nonfinite_and_unrepresentable_offsets_are_rejected(self):
        for value in (float("inf"), float("nan"), 10**400):
            hole = {
                "op": "HOLE",
                "diameterMm": 3,
                "through": True,
                "offsetMm": {"u": value},
            }
            self.assertEqual(
                paths({"generative": None, "operations": [hole]}),
                ["plan.operations.0.offsetMm"],
            )

    def test_openings_are_distinct_known_faces(self):
        def plan(openings):
            generative = {**GENERATE["generative"], "openings": openings}
            return {"generative": generative, "operations": []}

        for good in ([], ["BOTTOM"], ["TOP", "BOTTOM"], ["SIDE"]):
            self.assertEqual(paths(plan(good)), [], good)
        for bad in (["FRONT"], ["TOP", "TOP"], "TOP", [None], {}):
            self.assertEqual(paths(plan(bad)), ["plan.generative.openings"], bad)

    def test_contract_examples_are_valid(self):
        self.assertEqual(validate_plan(GENERATE), [])
        hole = {"op": "HOLE", "face": "TOP", "diameterMm": 5.0, "through": True}
        self.assertEqual(validate_plan({"generative": None, "operations": [hole]}), [])

    def test_field_errors_point_at_the_value(self):
        hole = {"op": "HOLE", "face": "TOP", "diameterMm": 60.0, "depthMm": 3.0}
        plan = {"generative": None, "operations": [GENERATE["operations"][0], hole]}
        self.assertEqual(paths(plan), ["plan.operations.1.diameterMm"])

    def test_hole_needs_exactly_one_of_depth_and_through(self):
        for extra in ({}, {"depthMm": 3.0, "through": True}):
            hole = {"op": "HOLE", "diameterMm": 3.0, **extra}
            plan = {"generative": None, "operations": [hole]}
            self.assertEqual(paths(plan), ["plan.operations.0.depthMm"])

    def test_rejects_unknown_ops_fields_and_empty_plans(self):
        self.assertEqual(
            paths({"generative": None, "operations": [{"op": "PAINT"}]}),
            ["plan.operations.0.op"],
        )
        resize = {"op": "RESIZE", "axis": "Z", "targetMm": 10, "color": "red"}
        self.assertEqual(
            paths({"generative": None, "operations": [resize]}),
            ["plan.operations.0.color"],
        )
        self.assertEqual(
            paths({"generative": None, "operations": []}), ["plan.operations"]
        )
        too_many = [GENERATE["operations"][0]] * 6
        self.assertEqual(
            paths({"generative": None, "operations": too_many}), ["plan.operations"]
        )

    def test_booleans_are_not_numbers_and_prompt_has_a_length(self):
        resize = {"op": "RESIZE", "axis": "X", "targetMm": True}
        self.assertEqual(
            paths({"generative": None, "operations": [resize]}),
            ["plan.operations.0.targetMm"],
        )
        short = {
            "generative": {"mode": "GENERATE", "promptEn": "dragon"},
            "operations": [],
        }
        self.assertEqual(paths(short), ["plan.generative.promptEn"])


if __name__ == "__main__":
    unittest.main()
