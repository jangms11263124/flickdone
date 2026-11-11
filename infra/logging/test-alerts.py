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
        self.assertEqual(len(self.rules), 14)
        self.assertEqual(len({r["uid"] for r in self.rules}), 14)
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
    ]}


if __name__ == "__main__":
    if sys.argv[1:] == ["--promql"]:
        print(json.dumps(promql_fixture()))
    else:
        unittest.main()
