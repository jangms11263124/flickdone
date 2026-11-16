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
        self.assertFalse(job['allow_failure'])
        self.assertEqual(job['environment'], {'name': 'dev'})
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
            self.assertTrue(worker['allow_failure'])
            self.assertEqual(worker['environment'], {'name': 'dev/cpu-workers'})
            self.assertEqual(worker['needs'], ['approve-migrations-and-deploy' if pending else 'deploy-app'])
            self.assertEqual(worker['resource_group'], 'dev-deployment')
            self.assertIn('dev 100', worker['script'][0])

    def test_deployment_status_policy(self):
        # Policy simulation from generated jobs, not the GitLab scheduler.
        def status(job, result):
            if result == 'unplayed':
                self.assertEqual(job['when'], 'manual')
                return 'success' if job['allow_failure'] else 'blocked'
            if result == 'failed' and job['allow_failure']:
                return 'success'
            return result

        for environment in ['dev', 'qa']:
            for label, pending, app_result, worker_result, expected in [
                ('web success, worker unplayed', False, 'success', 'unplayed', 'success'),
                ('DB approval waiting', True, 'unplayed', 'unplayed', 'blocked'),
                ('migration failure', True, 'failed', 'unplayed', 'failed'),
                ('app failure', False, 'failed', 'unplayed', 'failed'),
                ('optional worker failure', False, 'success', 'failed', 'success'),
                ('optional worker success', False, 'success', 'success', 'success'),
            ]:
                with self.subTest(environment=environment, scenario=label):
                    child = module.rollout(environment, self.plan(pending), '100')
                    app = child['approve-migrations-and-deploy' if pending else 'deploy-app']
                    result = status(app, app_result)
                    if result == 'success':
                        result = status(child['deploy-cpu-workers'], worker_result)
                    self.assertEqual(result, expected)


if __name__ == '__main__':
    unittest.main()
