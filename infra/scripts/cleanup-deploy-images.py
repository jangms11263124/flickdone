"""Remove obsolete D110 image tags before Dev deployment, under its deployment lock."""
import json
import pathlib
import re
import subprocess
import sys


REPOSITORIES = {
    'web': {'d110-frontend', 'd110-backend', 'd110-backend-migration'},
    'worker': {'d110-cpu-worker'},
}


def docker(*arguments):
    return subprocess.check_output(['docker', *arguments], text=True, timeout=120).strip()


def cleanup(root, role, image_tag, pipeline):
    if role not in REPOSITORIES or not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}', image_tag):
        raise ValueError('INVALID_IMAGE_RETENTION_ARGUMENTS')
    if not re.fullmatch(r'[0-9]{1,18}', pipeline):
        raise ValueError('INVALID_IMAGE_RETENTION_ARGUMENTS')
    marker = root / '.deployed-pipeline'
    if marker.exists():
        previous = marker.read_text().strip()
        if not re.fullmatch(r'[0-9]{1,18}', previous) or int(pipeline) < int(previous):
            raise ValueError('OLDER_OR_INVALID_DEPLOYMENT')

    repositories = REPOSITORIES[role]
    preserved = {f'{name}:{image_tag}' for name in repositories}
    env_file = root / ('dev.compose.env' if role == 'web' else 'worker.compose.env')
    keys = {'FRONTEND_IMAGE', 'BACKEND_IMAGE'} if role == 'web' else {'CPU_WORKER_IMAGE'}
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            key, separator, value = line.partition('=')
            if separator and key.strip() in keys:
                reference = value.strip().strip("\"'")
                if not re.fullmatch(r'd110-(frontend|backend|backend-migration|cpu-worker):[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}', reference):
                    raise ValueError('INVALID_CURRENT_IMAGE')
                preserved.add(reference)

    container_ids = docker('ps', '-aq', '--no-trunc').split()
    containers = json.loads(docker('inspect', *container_ids)) if container_ids else []
    used_ids = {item['Image'] for item in containers}
    preserved.update(item['Config']['Image'] for item in containers)
    # The current backend's migration image is needed even without a migration container.
    if role == 'web':
        preserved.update('d110-backend-migration:' + ref.partition(':')[2]
                         for ref in list(preserved) if ref.startswith('d110-backend:'))
    rows = [json.loads(line) for line in docker('image', 'ls', '--no-trunc', '--format=json').splitlines()]
    preserved_ids = {row['ID'] for row in rows if row['Repository'] + ':' + row['Tag'] in preserved}
    preserved_ids.update(used_ids)
    removed = 0
    for row in rows:
        reference = row['Repository'] + ':' + row['Tag']
        if (row['Repository'] not in repositories or row['Tag'] == '<none>'
                or reference in preserved or row['ID'] in preserved_ids):
            continue
        docker('image', 'rm', reference)
        print(f'REMOVED_DEPLOY_IMAGE: {reference}', flush=True)
        removed += 1
    print(f'IMAGE_RETENTION_OK: {role}; removed={removed}', flush=True)


def main():
    import fcntl
    if len(sys.argv) != 4 or sys.argv[1] not in REPOSITORIES:
        raise ValueError('INVALID_IMAGE_RETENTION_ARGUMENTS')
    role, image_tag, pipeline = sys.argv[1:]
    root = pathlib.Path.home() / ('d110-deploy' if role == 'web' else 'd110-worker-deploy')
    with (root / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        cleanup(root, role, image_tag, pipeline)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        print('IMAGE_RETENTION_FAILED: inspect the deployment target before retrying', file=sys.stderr)
        sys.exit(1)
