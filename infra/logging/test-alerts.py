import copy
import importlib.util
import json
from pathlib import Path
import sys
import unittest

spec = importlib.util.spec_from_file_location("alerts", Path(__file__).with_name("configure-alerts.py"))
alerts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alerts)


class AlertTests(unittest.TestCase):
    def setUp(self):
        self.rules = alerts.rules()
        self.calls = []
        self.contact = {"uid": "mattermost", "name": alerts.CONTACT, "type": "slack",
                        "disableResolveMessage": False, "settings": {"url": "[REDACTED]"}}
        self.existing = []

    def request(self, method, path, body=None):
        self.calls.append((method, path, body))
        if path.endswith("contact-points"):
            return [self.contact]
        if path.endswith("alert-rules"):
            return self.existing
        if path == "/api/folders":
            return [{"uid": alerts.FOLDER}]
        return {"rules": self.rules}

    def test_rules_preserve_environment_and_missing_telemetry(self):
        self.assertEqual(len(self.rules), 16)
        self.assertEqual(len({r["uid"] for r in self.rules}), 16)
        for rule in self.rules:
            expr = rule["data"][0]["model"]["expr"]
            self.assertIn('environment="' + rule["labels"]["environment"] + '"', expr)
            self.assertNotIn("$", expr)
            self.assertEqual(rule["noDataState"], "Alerting")
            self.assertEqual(rule["execErrState"], "Alerting")
            if "수집 중단" in rule["title"]:
                self.assertIn("timestamp(", expr)
                self.assertIn("absent(", expr)

    def test_missing_contact_prevents_mutation(self):
        self.contact["name"] = "another-channel"
        with self.assertRaisesRegex(ValueError, "CONTACT_REQUIRED"):
            alerts.apply(self.request, self.rules)
        self.assertTrue(all(c[0] == "GET" for c in self.calls))

    def test_conflicting_rule_prevents_mutation(self):
        foreign = copy.deepcopy(self.rules[0])
        foreign["labels"] = {}
        self.existing = [foreign]
        with self.assertRaisesRegex(ValueError, "GROUP_CONFLICT"):
            alerts.apply(self.request, self.rules)
        self.assertTrue(all(c[0] == "GET" for c in self.calls))

    def test_resolved_message_required(self):
        self.contact["disableResolveMessage"] = True
        with self.assertRaisesRegex(ValueError, "CONTACT_REQUIRED"):
            alerts.apply(self.request, self.rules)
        self.assertTrue(all(c[0] == "GET" for c in self.calls))

    def test_retired_owned_warning_is_removed_by_group_replacement(self):
        old = copy.deepcopy(self.rules[-1])
        old["uid"] = "fd-runner-disk-warning"
        self.existing = [*self.rules, old]
        alerts.apply(self.request, self.rules)
        replacement = next(body for method, path, body in self.calls
                           if method == "PUT" and "/rule-groups/" in path)
        self.assertNotIn(old["uid"], {rule["uid"] for rule in replacement["rules"]})

    def test_retired_warning_in_another_group_or_with_foreign_owner_is_protected(self):
        for field, value in [("ruleGroup", "other"), ("labels", {})]:
            old = copy.deepcopy(self.rules[-1])
            old.update(uid="fd-runner-disk-warning", **{field: value})
            self.existing = [old]
            self.calls = []
            with self.assertRaisesRegex(ValueError, "GROUP_CONFLICT"):
                alerts.apply(self.request, self.rules)
            self.assertTrue(all(call[0] == "GET" for call in self.calls))

    def test_repeat_apply_only_updates_own_group(self):
        self.existing = self.rules
        alerts.apply(self.request, self.rules)
        mutations = [c for c in self.calls if c[0] != "GET"]
        self.assertEqual(len(mutations), 3)
        self.assertTrue(all(c[0] == "PUT" for c in mutations))
        self.assertTrue(mutations[-1][1].endswith("/rule-groups/infrastructure"))
        self.assertEqual(mutations[-1][2]["interval"], 60)
        self.assertEqual(mutations[1][2]["settings"]["url"], "[REDACTED]")
        self.assertIn("flickdone.mattermost.message", mutations[1][2]["settings"]["text"])

    def test_notification_annotations_are_readable(self):
        for rule in self.rules:
            self.assertTrue(rule["annotations"]["condition"])
            self.assertTrue(rule["annotations"]["description"])
        memory = next(r for r in self.rules if r["uid"] == "fd-dev-memory")
        self.assertEqual(memory["annotations"]["summary"], "메모리 사용량 높음")
        self.assertIn("%.1f%%", memory["annotations"]["current_value"])

    def test_runner_thresholds_and_dashboard_link(self):
        runner = {r["uid"]: r for r in self.rules if r["labels"].get("server") == "runner"}
        self.assertEqual(len(runner), 2)
        for severity, limit, duration in (("critical", 7, "2m"),):
            rule = runner["fd-runner-disk-" + severity]
            self.assertEqual(rule["for"], duration)
            self.assertEqual(rule["data"][1]["model"]["conditions"][0]["evaluator"],
                             {"type": "lt", "params": [limit]})
            self.assertEqual(rule["annotations"]["__dashboardUid__"], "flickdone-runner")
            self.assertEqual(rule["annotations"]["__panelId__"], "9")
            self.assertIn("GiB", rule["annotations"]["current_value"])

    def test_all_disk_rules_match_deployment_minimum(self):
        disks = [rule for rule in self.rules if "disk" in rule["uid"]]
        self.assertEqual({rule["uid"] for rule in disks}, {"fd-dev-disk", "fd-qa-disk", "fd-runner-disk-critical"})
        for rule in disks:
            self.assertEqual(rule["for"], "2m")
            self.assertEqual(rule["labels"]["severity"], "critical")
            self.assertEqual(rule["data"][1]["model"]["conditions"][0]["evaluator"], {"type": "lt", "params": [7]})
            self.assertIn("%.2f GiB", rule["annotations"]["current_value"])

    def test_numeric_annotations_guard_missing_query_values(self):
        numeric = [rule for rule in self.rules if "current_value" in rule["annotations"]]
        self.assertEqual(len(numeric), 5)
        for rule in numeric:
            value = rule["annotations"]["current_value"]
            self.assertTrue(value.startswith("{{ with $values.A }}"))
            self.assertTrue(value.endswith("{{ else }}수집 없음{{ end }}"))
            self.assertNotIn("$values.A.Value", value)


def promql_fixture():
    rules = {r["uid"]: r for r in alerts.rules()}

    def case(uid, series, values, expected):
        return {
            "interval": "30s",
            "input_series": [] if series is None else [{"series": series, "values": values}],
            "promql_expr_test": [{
                "expr": rules[uid]["data"][0]["model"]["expr"], "eval_time": "3m",
                "exp_samples": [{"labels": "{}", "value": expected}],
            }],
        }

    node = 'up{job="node",environment="dev",server="dev-web"}'
    runner = 'up{job="node",environment="monitoring",server="runner"}'
    site = 'probe_success{job="blackbox",environment="dev"}'
    return {"rule_files": [], "evaluation_interval": "1m", "tests": [
        case("fd-dev-web-node", node, "1+0x6", 0),
        case("fd-dev-web-node", node, "0+0x6", 1),
        case("fd-dev-web-node", node, "1", 1),
        case("fd-dev-web-node", node, "1 stale", 1),
        case("fd-dev-web-node", None, "", 1),
        case("fd-dev-site", site, "1+0x6", 0),
        case("fd-dev-site", site, "0+0x6", 1),
        case("fd-dev-site", None, "", 1),
        case("fd-runner-node", runner, "1+0x6", 0),
        case("fd-runner-node", runner, "0+0x6", 1),
        case("fd-runner-node", runner, "1", 1),
        case("fd-runner-node", runner, "1 stale", 1),
        case("fd-runner-node", None, "", 1),
    ] + [
        {"interval": "30s", "input_series": [{
            "series": 'node_filesystem_avail_bytes{job="node",environment="monitoring",server="runner",mountpoint="/",fstype="ext4"}',
            "values": f"{gib * 1024**3}+0x6",
        }], "promql_expr_test": [{
            "expr": f'({rules["fd-runner-disk-" + severity]["data"][0]["model"]["expr"]}) < bool {limit}',
            "eval_time": "3m", "exp_samples": [{"labels": "{}", "value": expected}],
        }]}
        for severity, limit, gib, expected in [
            ("critical", 7, 7.86, 0), ("critical", 7, 7, 0), ("critical", 7, 6.99, 1),
        ]
    ] + [
        {"interval": "30s", "input_series": [{
            "series": f'node_filesystem_avail_bytes{{job="node",environment="{env}",server="{server}",mountpoint="/",fstype="ext4"}}',
            "values": f"{gib * 1024**3}+0x6",
        }], "promql_expr_test": [{
            "expr": f'({rules["fd-" + env + "-disk"]["data"][0]["model"]["expr"]}) < bool 7',
            "eval_time": "3m",
            "exp_samples": [{"labels": f'{{environment="{env}",server="{server}"}}', "value": expected}],
        }]}
        for env in ["dev", "qa"]
        for server in [env + "-web", env + "-worker"]
        for gib, expected in [(7.86, 0), (7, 0), (6.99, 1)]
    ]}


if __name__ == "__main__":
    if sys.argv[1:] == ["--promql"]:
        print(json.dumps(promql_fixture()))
    else:
        unittest.main()
