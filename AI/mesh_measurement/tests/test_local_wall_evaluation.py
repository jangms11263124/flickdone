import unittest
from unittest.mock import patch

from tools.evaluate_local_wall import evaluate


class LocalWallEvaluationTests(unittest.TestCase):
    def test_interrupted_run_cannot_claim_full_agreement(self):
        with patch(
            "tools.evaluate_local_wall.evaluate_case",
            side_effect=[{"testPassed": True}, KeyboardInterrupt],
        ):
            result = evaluate(["first", "second"])
        self.assertEqual(result["planned"], 2)
        self.assertEqual(result["executed"], 1)
        self.assertEqual(result["unexecuted"], 1)
        self.assertEqual(result["completion"], "INCOMPLETE")
        self.assertIsNone(result["testAgreementRate"])

    def test_failure_is_not_hidden_and_empty_cases_are_rejected(self):
        with patch(
            "tools.evaluate_local_wall.evaluate_case",
            return_value={"testPassed": False},
        ):
            result = evaluate(["failed"])
        self.assertEqual(result["testAgreementRate"], 0)
        self.assertFalse(result["backendContractImplemented"])
        with self.assertRaises(ValueError):
            evaluate([])
