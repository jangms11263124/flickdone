"""Child pipeline approval rules, without GitLab or database access."""
import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('rollout', pathlib.Path(__file__).with_name('create-rollout.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RolloutTest(unittest.TestCase):
    def plan(self, pending=False):
        return {'version': 1, 'approvalHash': 'a' * 64, 'applied': 0 if pending else 1,
                'total': 1, 'pending': [{'tag': '0000_init', 'sql': 'SELECT 1;'}] if pending else []}

    def test_pending_sql_is_blocked_until_manual_approval(self):
        job = module.rollout('qa', self.plan(True), '100')['approve-migrations-and-deploy']
        self.assertEqual(job['when'], 'manual')
        self.assertFalse(job['allow_failure'])
        self.assertIn('a' * 64, job['script'][0])
        self.assertEqual(job['resource_group'], 'qa-deployment')

    def test_no_pending_sql_deploys_without_extra_approval(self):
        job = module.rollout('dev', self.plan(), '100')['deploy-app']
        self.assertEqual(job['when'], 'on_success')
        self.assertNotIn('a' * 64, job['script'][0])
        self.assertIn('apply 100', job['script'][0])

    def test_invalid_inputs_cannot_generate_deployment_commands(self):
        for environment, plan, pipeline in [
            ('dev;evil', self.plan(), '100'), ('dev', self.plan(), '1;evil'),
            ('dev', {**self.plan(), 'approvalHash': 'invalid'}, '100'),
            ('dev', {**self.plan(), 'applied': True}, '100'),
            ('dev', {**self.plan(), 'total': 2}, '100'),
        ]:
            with self.assertRaises(ValueError):
                module.rollout(environment, plan, pipeline)

    def test_workers_wait_for_matching_application_deployment(self):
        for pending in [True, False]:
            child = module.rollout('dev', self.plan(pending), '100')
            worker = child['deploy-cpu-workers']
            self.assertEqual(worker['when'], 'manual')
            self.assertEqual(worker['needs'], ['approve-migrations-and-deploy' if pending else 'deploy-app'])
            self.assertEqual(worker['resource_group'], 'dev-deployment')
            self.assertIn('dev 100', worker['script'][0])


if __name__ == '__main__':
    unittest.main()
