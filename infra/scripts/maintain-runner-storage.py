"""Retain recent deployment archives; reclaim unused build cache under disk pressure."""
import argparse
import os
import pathlib
import re
import shutil
import subprocess
import time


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


def main(require_free=False):
    if os.environ.get('CI') != 'true':
        raise ValueError('This maintenance command runs only in CI')
    root = pathlib.Path.home() / 'd110-images'
    root.mkdir(exist_ok=True)
    if not require_free:
        print(f'Runner free disk: {shutil.disk_usage(root).free // 1024**2} MiB')
        return
    for release in expired_releases(root, time.time()):
        if not release.resolve().is_relative_to(root.resolve()):
            raise ValueError('Archive path escaped its root')
        shutil.rmtree(release)
        print(f'Removed expired release: {release.parent.name}/{release.name}')
    free = shutil.disk_usage(root).free
    minimum_free = 8 * 1024**3
    target_free = 12 * 1024**3
    if free < target_free:
        print(f'Runner free disk before cleanup: {free // 1024**2} MiB; target: 12288 MiB', flush=True)
        # Include unused internal/shared cache; excluding it left only a few MiB below the build threshold.
        subprocess.run(['docker', 'buildx', 'prune', '--all', '--force', '--max-used-space', '3GB', '--min-free-space', str(target_free)], check=True)
    free = shutil.disk_usage(root).free
    print(f'Runner free disk: {free // 1024**2} MiB')
    if free < minimum_free:
        raise RuntimeError('Runner requires 8 GiB free before building; remove obsolete images or increase the disk.')
    if free < target_free:
        print('Runner cleanup target of 12 GiB was not reached; the 8 GiB build minimum is satisfied.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--require-free', action='store_true', help='Clean storage and require 8 GiB before building')
    main(parser.parse_args().require_free)
