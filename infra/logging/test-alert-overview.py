import json
from pathlib import Path
import sys
import unittest

dashboard = json.loads((Path(__file__).parent / "dashboards/infra-overview.json").read_text(encoding="utf-8"))
panels = {panel["id"]: panel for panel in dashboard["panels"]}


class OverviewTests(unittest.TestCase):
    def test_layout_has_no_overlaps_or_duplicate_ids(self):
        self.assertEqual(len(panels), len(dashboard["panels"]))
        boxes = [p["gridPos"] for p in dashboard["panels"]]
        for index, box in enumerate(boxes):
            for other in boxes[index + 1:]:
                self.assertFalse(box["x"] < other["x"] + other["w"] and
                                 other["x"] < box["x"] + box["w"] and
                                 box["y"] < other["y"] + other["h"] and
                                 other["y"] < box["y"] + box["h"])

    def test_native_alerts_filter_environment_and_own_folder(self):
        for panel_id in (201, 202, 205):
            options = panels[panel_id]["options"]
            self.assertEqual(options["datasource"], "-- Grafana --")
            self.assertEqual(options["folder"]["uid"], "flickdone-alerts")
            self.assertIn('environment="$environment"', options["alertInstanceLabelFilter"])
            self.assertIn('managed_by="flickdone-infra"', options["alertInstanceLabelFilter"])
            self.assertNotIn("$server", options["alertInstanceLabelFilter"])
            self.assertFalse(options["dashboardAlerts"])
        self.assertTrue(panels[201]["options"]["stateFilter"]["firing"])
        self.assertTrue(panels[202]["options"]["stateFilter"]["pending"])

    def test_central_health_never_fills_missing_data_with_zero(self):
        for panel_id in (203, 204):
            expr = panels[panel_id]["targets"][0]["expr"]
            self.assertNotIn("or vector(0)", expr)
            self.assertNotIn("$environment", expr)
            self.assertEqual(panels[panel_id]["fieldConfig"]["defaults"]["noValue"], "수집 없음")
        self.assertIn("timestamp(up", panels[204]["targets"][0]["expr"])

    def test_disk_color_uses_deployment_free_space_in_gib(self):
        disk = panels[22]
        self.assertIn("min(node_filesystem_avail_bytes", disk["targets"][0]["expr"])
        self.assertIn("/ 1024^3", disk["targets"][0]["expr"])
        self.assertEqual(disk["fieldConfig"]["defaults"]["unit"], "gbytes")
        self.assertEqual(disk["fieldConfig"]["defaults"]["decimals"], 2)
        self.assertEqual(disk["targets"][0]["legendFormat"], "선택 서버 중 최소")
        self.assertNotIn("max", disk["fieldConfig"]["defaults"])
        self.assertEqual(disk["fieldConfig"]["defaults"]["thresholds"]["steps"],
                         [{"value": None, "color": "red"}, {"value": 7, "color": "green"}])


def promql_fixture():
    heartbeat = panels[204]["targets"][0]["expr"]
    def case(up_values, evaluation_values, expected):
        series = [] if up_values is None else [
            {"series": 'up{job="grafana"}', "values": up_values},
            {"series": 'grafana_alerting_rule_evaluations_total{job="grafana"}', "values": evaluation_values},
        ]
        return {"interval": "30s", "input_series": series, "promql_expr_test": [{
            "expr": heartbeat, "eval_time": "3m",
            "exp_samples": [] if expected is None else [{"labels": "{}", "value": expected}],
        }]}
    return {"rule_files": [], "evaluation_interval": "30s", "tests": [
        case("1+0x6", "0+1x6", 1),
        case("0+0x6", "0+1x6", 0),
        case("1+0x6", "0+0x6", 0),
        case("1", "0+1x6", 0),
        case(None, "", None),
    ]}


if __name__ == "__main__":
    if sys.argv[1:] == ["--promql"]:
        print(json.dumps(promql_fixture()))
    else:
        unittest.main()
