"""Generate a small dynamic GitLab child pipeline from the inspected DB history."""
import json
import pathlib
import re
import shlex
import sys


def rollout(environment, plan, pipeline_id):
    if environment not in {'dev', 'qa'} or not re.fullmatch(r'\d{1,18}', pipeline_id, re.ASCII):
        raise ValueError('INVALID_RELEASE')
    if (plan.get('version') != 1 or not re.fullmatch(r'[0-9a-f]{64}', plan.get('approvalHash', ''))
            or not isinstance(plan.get('pending'), list)
            or type(plan.get('applied')) is not int or plan['applied'] < 0
            or plan.get('total') != plan['applied'] + len(plan['pending'])):
        raise ValueError('INVALID_MIGRATION_PLAN')
    pending = bool(plan['pending'])
    command = shlex.join(['bash', 'infra/scripts/deploy-from-runner.sh', environment,
                          'apply', pipeline_id, plan['approvalHash'] if pending else ''])
    name = 'approve-migrations-and-deploy' if pending else 'deploy-app'
    return {
        'workflow': {'rules': [{'if': '$CI_PIPELINE_SOURCE == "parent_pipeline"'}]},
        'stages': ['deploy', 'worker'],
        name: {
            'stage': 'deploy', 'tags': ['d110'],
            'when': 'manual' if pending else 'on_success', 'allow_failure': False,
            'resource_group': f'{environment}-deployment',
            'environment': {'name': environment},
            'variables': {'DEPLOY_HOST': f'${environment.upper()}_DEPLOY_HOST',
                          'DEPLOY_SSH_KEY': f'${environment.upper()}_DEPLOY_SSH_KEY'},
            'script': [command],
        },
        'deploy-cpu-workers': {
            'stage': 'worker', 'tags': ['d110'], 'needs': [name],
            'when': 'manual', 'allow_failure': True,
            'resource_group': f'{environment}-deployment',
            'environment': {'name': f'{environment}/cpu-workers'},
            'variables': {
                'DEPLOY_HOST': f'${environment.upper()}_DEPLOY_HOST',
                'DEPLOY_SSH_KEY': f'${environment.upper()}_DEPLOY_SSH_KEY',
                'WORKER_DEPLOY_HOST': f'${environment.upper()}_WORKER_DEPLOY_HOST',
                'WORKER_DEPLOY_USER': f'${environment.upper()}_WORKER_DEPLOY_USER',
                'WORKER_DEPLOY_SSH_KEY': f'${environment.upper()}_WORKER_DEPLOY_SSH_KEY',
            },
            'script': [shlex.join(['bash', 'infra/scripts/deploy-worker-from-runner.sh', environment, pipeline_id])],
        },
    }


def main():
    if len(sys.argv) != 4:
        raise ValueError('INVALID_ARGUMENTS')
    plan = json.loads(pathlib.Path(sys.argv[2]).read_text())
    child = rollout(sys.argv[1], plan, sys.argv[3])
    pathlib.Path('deployment-child.yml').write_text(json.dumps(child, indent=2) + '\n')
    review = ['# Migration review', '', f'Approval hash: `{plan["approvalHash"]}`',
              f'Applied: {plan["applied"]}; pending: {len(plan["pending"])}', '']
    for entry in plan['pending']:
        if not re.fullmatch(r'\d{4}_[a-z0-9_]+', entry.get('tag', '')) or not isinstance(entry.get('sql'), str):
            raise ValueError('INVALID_MIGRATION_PLAN')
        review.extend([f'## {entry["tag"]}', '', '````sql', entry['sql'], '````', ''])
    review.extend(['Review SQL compatibility and backup needs before approving.',
                   'Application rollback does not revert database changes.', ''])
    pathlib.Path('migration-review.md').write_text('\n'.join(review))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError):
        print('ROLLOUT_PLAN_GENERATION_FAILED', file=sys.stderr)
        sys.exit(1)
