"""Incomplete validation runs must not look like all planned cases succeeded."""

import unittest
from unittest.mock import patch

from tools.validate_feature_adversarial import evaluate


class FeatureValidationReportTests(unittest.TestCase):
    def test_interruption_records_unexecuted_cases(self):
        with patch(
            "tools.validate_feature_adversarial.check_case",
            side_effect=[{"case": "one", "passed": True}, KeyboardInterrupt],
        ):
            report = evaluate([{"name": "one"}, {"name": "two"}, {"name": "three"}])
        self.assertEqual(report["planned"], 3)
        self.assertEqual(report["executed"], 1)
        self.assertEqual(report["unexecuted"], 2)
        self.assertEqual(report["completion"], "PARTIAL")
        self.assertIsNone(report["fullDfmAccuracy"])
        self.assertFalse(report["globalFeatureValidationComplete"])

    def test_case_exception_counts_as_failure_without_logging_raw_details(self):
        with patch(
            "tools.validate_feature_adversarial.check_case",
            side_effect=RuntimeError("private execution detail"),
        ):
            report = evaluate([{"name": "bad"}])
        self.assertEqual(report["failed"], 1)
        self.assertEqual(report["passed"], 0)
        self.assertEqual(report["results"][0]["errorType"], "RuntimeError")
        self.assertNotIn("private execution detail", str(report))


if __name__ == "__main__":
    unittest.main()
