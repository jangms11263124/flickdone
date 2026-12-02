"""Read-only deployment checks, streamed over SSH before building any images."""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys


class PreflightError(Exception):
    pass


def require(condition, code):
    if not condition:
        raise PreflightError(code)


def command(arguments, root, code):
    try:
        result = subprocess.run(arguments, cwd=root, capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        raise PreflightError(code) from None
    require(result.returncode == 0, code)
    return result.stdout


def check(role, environment):
    require(role in {'web', 'worker'} and environment in {'dev', 'qa'}, 'INVALID_ARGUMENTS')
    root = pathlib.Path.home() / ('d110-deploy' if role == 'web' else 'd110-worker-deploy')
    check_directories(root, role)
    check_docker(root)
    if role == 'worker':
        check_worker(root)
    else:
        check_web(root, environment)
    print(f'PREFLIGHT_OK: {environment} {role}; permissions, Docker, Compose and disk checked')


def check_directories(root, role):
    require(root.is_dir() and os.access(root, os.R_OK | os.W_OK | os.X_OK), 'DEPLOY_DIRECTORY_ACCESS_DENIED')
    for directory in [root / 'releases'] + ([root / 'infra', root / 'infra/nginx'] if role == 'web' else []):
        if directory == root / 'releases' and not directory.exists():
            continue
        require(directory.is_dir() and os.access(directory, os.R_OK | os.W_OK | os.X_OK),
                f'DEPLOY_DIRECTORY_ACCESS_DENIED ({directory.relative_to(root)})')
    for name in ['.deploy.lock', '.deployed-pipeline']:
        path = root / name
        require(not path.exists() or os.access(path, os.R_OK | os.W_OK), 'DEPLOY_METADATA_ACCESS_DENIED')


def check_docker(root):
    docker_root = command(['docker', 'info', '--format', '{{.DockerRootDir}}'], root, 'DOCKER_UNAVAILABLE').strip()
    require(pathlib.Path(docker_root).is_absolute(), 'DOCKER_STORAGE_INVALID')
    command(['docker', 'compose', 'version'], root, 'COMPOSE_UNAVAILABLE')
    # shortcut: a 7 GiB floor catches obvious exhaustion; size-based capacity checks are a follow-up.
    for location in [root, pathlib.Path(docker_root)]:
        try:
            free = shutil.disk_usage(location).free
        except OSError:
            raise PreflightError('DISK_CHECK_FAILED') from None
        require(free >= 7 * 1024**3, 'DISK_FREE_BELOW_7_GIB')


def check_worker(root):
    for name in ['analysis.env', 'nl3d.env']:
        require((root / name).is_file() and os.access(root / name, os.R_OK), 'WORKER_ENV_UNREADABLE')
    path = root / 'worker.compose.env'
    require(not path.exists() or os.access(path, os.R_OK | os.W_OK), 'WORKER_COMPOSE_ENV_ACCESS_DENIED')
    marker = root / '.deployed-pipeline'
    if marker.is_file():
        pipeline = marker.read_text().strip()
        require(bool(re.fullmatch(r'\d{1,18}', pipeline, re.ASCII)), 'WORKER_RELEASE_INVALID')
        configs = list(root.glob(f'releases/*/{pipeline}/compose.worker.yml'))
        require(len(configs) == 1 and path.is_file(), 'WORKER_RELEASE_CONFIG_MISSING')
        command(['docker', 'compose', '--project-directory', str(root), '--env-file', str(path),
                 '-f', str(configs[0]), 'config', '--quiet'], root, 'COMPOSE_CONFIG_INVALID')


def check_web(root, environment):
    env = root / f'{environment}.compose.env'
    require(env.is_file() and os.access(env, os.R_OK | os.W_OK), 'COMPOSE_ENV_ACCESS_DENIED')
    files = ['infra/compose.base.yml', 'infra/compose.server.yml', 'infra/nginx/default.conf', 'infra/nginx/https.conf']
    for name in files:
        path = root / name
        require(path.is_file() and os.access(path, os.R_OK | os.W_OK), 'DEPLOY_CONFIG_ACCESS_DENIED')
    compose = ['docker', 'compose', '--project-name', 'd110-web', '--env-file', str(env),
               '-f', str(root / files[0]), '-f', str(root / files[1])]
    try:
        config = json.loads(command(compose + ['config', '--no-env-resolution', '--format', 'json'], root, 'COMPOSE_CONFIG_INVALID'))
        check_backend_env(root, config)
    except (ValueError, KeyError, TypeError):
        raise PreflightError('COMPOSE_CONFIG_INVALID') from None
    command(compose + ['config', '--quiet'], root, 'COMPOSE_CONFIG_INVALID')


def check_backend_env(root, config):
    entries = config['services']['backend'].get('env_file')
    require(isinstance(entries, list) and bool(entries), 'BACKEND_ENV_UNRESOLVED')
    for entry in entries:
        value = entry.get('path') if isinstance(entry, dict) else entry
        require(isinstance(value, str) and bool(value), 'BACKEND_ENV_UNRESOLVED')
        path = pathlib.Path(value)
        if not path.is_absolute():
            path = root / 'infra' / path
        require(path.is_file() and os.access(path, os.R_OK), 'BACKEND_ENV_UNREADABLE')


def main():
    try:
        require(len(sys.argv) == 3, 'INVALID_ARGUMENTS')
        check(sys.argv[1], sys.argv[2])
    except (PreflightError, OSError) as error:
        code = str(error) if isinstance(error, PreflightError) else 'FILESYSTEM_CHECK_FAILED'
        print(f'PREFLIGHT_FAILED: {code}; fix the target server before retrying', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
