import json
from pathlib import Path
import unittest


class RunnerDashboardTests(unittest.TestCase):
    def test_runner_scope_layout_and_missing_data(self):
        dashboard = json.loads((Path(__file__).parent / "dashboards/runner-overview.json").read_text(encoding="utf-8"))
        panels = dashboard["panels"]
        self.assertEqual(len({p["id"] for p in panels}), len(panels))
        cores = next(p for p in panels if p["id"] == 6)
        disk = next(p for p in panels if p["id"] == 4)
        self.assertEqual(disk["fieldConfig"]["defaults"]["decimals"], 2)
        self.assertEqual(disk["fieldConfig"]["defaults"]["thresholds"]["steps"],
                         [{"value": None, "color": "red"}, {"value": 7, "color": "green"}])
        self.assertEqual(cores["fieldConfig"]["defaults"]["decimals"], 0)
        for index, panel in enumerate(panels):
            for target in panel.get("targets", []):
                self.assertIn('environment="monitoring"', target["expr"])
                self.assertIn('server="runner"', target["expr"])
                self.assertNotIn("or vector(0)", target["expr"])
                self.assertNotIn("$", target["expr"])
            box = panel["gridPos"]
            for other in panels[index + 1:]:
                other = other["gridPos"]
                self.assertFalse(box["x"] < other["x"] + other["w"] and other["x"] < box["x"] + box["w"] and
                                 box["y"] < other["y"] + other["h"] and other["y"] < box["y"] + box["h"])
        alert_list = next(p for p in panels if p["type"] == "alertlist")
        self.assertIn('server="runner"', alert_list["options"]["alertInstanceLabelFilter"])
        overview = json.loads((Path(__file__).parent / "dashboards/infra-overview.json").read_text(encoding="utf-8"))
        self.assertTrue(any(link.get("url") == "/d/flickdone-runner" for link in overview["links"]))


if __name__ == "__main__":
    unittest.main()
