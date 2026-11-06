"""Retain recent deployment archives; reclaim unused build cache under disk pressure."""
import os
import datetime
import json
import pathlib
import re
import shutil
import subprocess
import time

IMAGE_TAG = r'd110-(backend|frontend|backend-migration|cpu-worker):[a-zA-Z0-9_.-]+'


def expired_releases(root, now):
    if root.is_symlink():
        raise ValueError('Archive root must not be a symlink')
    deployed = set()
    for environment in ['dev', 'qa']:
        marker = root / f'.deployed-{environment}'
        if marker.is_symlink():
            raise ValueError('Deployment marker must not be a symlink')
        if marker.exists():
            value = marker.read_text().strip()
            if not re.fullmatch(r'[0-9a-f]{40}/[0-9]{1,18}', value):
                raise ValueError('Invalid deployment marker')
            deployed.add(root / value)
    # shortcut: retain all archives until the first successful app deployment writes a marker.
    if not deployed:
        return []
    releases = []
    for commit in root.iterdir():
        if commit.is_symlink() or not commit.is_dir() or not re.fullmatch(r'[0-9a-f]{40}', commit.name):
            continue
        for release in commit.iterdir():
            if release.is_symlink() or not release.is_dir() or not re.fullmatch(r'[0-9]{1,18}', release.name):
                continue
            if (release / '.awaiting-rollout').exists():
                continue
            entries = list(release.rglob('*'))
            if any(entry.is_symlink() for entry in entries):
                continue
            metadata = [entry for entry in entries if entry.name.endswith('-image.txt')]
            tags = [entry.read_text().strip() for entry in metadata]
            if not tags or any(not re.fullmatch(r'd110-(backend|frontend|backend-migration|cpu-worker):[a-zA-Z0-9_.-]+', tag) for tag in tags):
                continue
            versioned = any(re.fullmatch(r'\d+\.\d+\.\d+', tag.split(':', 1)[1]) for tag in tags)
            updated = max([release.stat().st_mtime] + [entry.stat().st_mtime for entry in entries])
            releases.append((int(release.name), release, updated, versioned))
    newest = {entry[1] for entry in sorted(releases, key=lambda entry: entry[0], reverse=True)[:3]}
    return [path for _, path, updated, versioned in releases
            if path not in newest and path not in deployed and not versioned and now - updated > 7 * 86400]


def expired_images(images, protected, now):
    candidates = []
    for image in images:
        created = datetime.datetime.fromisoformat(image['Created'].replace('Z', '+00:00')).timestamp()
        for tag in image.get('RepoTags') or []:
            if re.fullmatch(r'd110-(backend|frontend|backend-migration|cpu-worker):(dev-)?[0-9a-f]{8,40}', tag):
                candidates.append((created, tag))
    newest = set()
    for repository in {tag.split(':')[0] for _, tag in candidates}:
        newest.update(tag for _, tag in sorted(
            (entry for entry in candidates if entry[1].split(':')[0] == repository), reverse=True)[:3])
    return sorted({tag for created, tag in candidates
                   if tag not in protected and tag not in newest and now - created > 7 * 86400})


def cleanup_images(root, now):
    # Both environments must be known before removing possible rollback images.
    for environment in ['dev', 'qa']:
        marker = root / f'.deployed-{environment}'
        if not marker.exists():
            print(f'Skipping image cleanup: missing {environment} deployment marker.')
            return
        if marker.is_symlink():
            raise ValueError('Deployment marker must not be a symlink')
        release = marker.read_text().strip()
        if not re.fullmatch(r'[0-9a-f]{40}/[0-9]{1,18}', release):
            raise ValueError('Invalid deployment marker')
        deployed = root / release
        if not deployed.is_dir() or not list(deployed.glob('*-image.txt')):
            raise ValueError('Deployed image metadata is missing; refusing image cleanup')
    protected = set()
    for metadata in root.rglob('*-image.txt'):
        if metadata.is_symlink() or not metadata.resolve().is_relative_to(root.resolve()):
            raise ValueError('Unsafe image metadata')
        tag = metadata.read_text().strip()
        if not re.fullmatch(IMAGE_TAG, tag):
            raise ValueError('Invalid image metadata; refusing image cleanup')
        protected.add(tag)
    current = os.environ.get('CI_COMMIT_SHORT_SHA')
    if current:
        protected.update(f'd110-{name}:{current}' for name in
                         ['backend', 'frontend', 'backend-migration', 'cpu-worker'])
    containers = subprocess.check_output(['docker', 'ps', '-a', '--format', '{{.Image}}'], text=True)
    protected.update(containers.splitlines())
    references = subprocess.check_output(['docker', 'image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'], text=True)
    references = sorted({tag for tag in references.splitlines() if re.fullmatch(IMAGE_TAG, tag)})
    if not references:
        return
    images = json.loads(subprocess.check_output(['docker', 'image', 'inspect', *references], text=True))
    for image in images:
        if image['Id'] in protected or image['Id'].removeprefix('sha256:')[:12] in protected:
            protected.update(image.get('RepoTags') or [])
    for tag in expired_images(images, protected, now):
        # No force: Docker must reject removal when a container still needs the image.
        subprocess.run(['docker', 'image', 'rm', tag], check=True)
        print(f'Removed expired image: {tag}')


def main():
    if os.environ.get('CI') != 'true':
        raise ValueError('This maintenance command runs only in CI')
    root = pathlib.Path.home() / 'd110-images'
    root.mkdir(exist_ok=True)
    for release in expired_releases(root, time.time()):
        if not release.resolve().is_relative_to(root.resolve()):
            raise ValueError('Archive path escaped its root')
        shutil.rmtree(release)
        print(f'Removed expired release: {release.parent.name}/{release.name}')
    cleanup_images(root, time.time())
    free = shutil.disk_usage(root).free
    minimum_free = 8 * 1024**3
    if free < minimum_free:
        subprocess.run(['docker', 'buildx', 'prune', '--force', '--max-used-space', '3GB', '--min-free-space', str(minimum_free)], check=True)
    free = shutil.disk_usage(root).free
    print(f'Runner free disk: {free // 1024**2} MiB')
    if free < minimum_free:
        raise RuntimeError('Runner requires 8 GiB free before building; remove obsolete images or increase the disk.')


if __name__ == '__main__':
    main()
