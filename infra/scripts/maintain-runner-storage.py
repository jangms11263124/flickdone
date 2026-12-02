"""Retain recent deployment archives; reclaim unused build cache under disk pressure, before and after builds."""
import argparse
import os
import pathlib
import re
import shutil
import subprocess


def obsolete_releases(root):
    if root.is_symlink():
        raise ValueError('Archive root must not be a symlink')
    releases = []
    for commit in root.iterdir():
        if commit.is_symlink() or not commit.is_dir() or not re.fullmatch(r'[0-9a-f]{40}', commit.name):
            continue
        for release in commit.iterdir():
            if release.is_symlink() or not release.is_dir() or not re.fullmatch(r'\d{1,18}', release.name, re.ASCII):
                continue
            if managed_release(release):
                releases.append((int(release.name), release))
    newest = {entry[1] for entry in sorted(releases, key=lambda entry: entry[0], reverse=True)[:3]}
    return [path for _, path in releases if path not in newest]


def managed_release(release):
    """정리 대상 모양인지 본다. 심볼릭 링크나 모르는 이미지 태그가 있으면 건드리지 않는다."""
    entries = list(release.rglob('*'))
    if any(entry.is_symlink() for entry in entries):
        return False
    metadata = [entry for entry in entries if entry.name.endswith('-image.txt')]
    tags = [entry.read_text().strip() for entry in metadata]
    if not tags or any(not re.fullmatch(r'd110-(backend|frontend|backend-migration|cpu-worker):[a-zA-Z0-9_.-]+', tag) for tag in tags):
        return False
    return True


def main(require_free=False, prune_archives=False, reclaim=False):
    if os.environ.get('CI') != 'true':
        raise ValueError('This maintenance command runs only in CI')
    root = pathlib.Path.home() / 'd110-images'
    root.mkdir(exist_ok=True)
    # reclaim: after a build, clean the same way as --require-free but never fail the job for low space
    clean = require_free or reclaim
    if not clean and not prune_archives:
        print(f'Runner free disk: {shutil.disk_usage(root).free // 1024**2} MiB')
        return
    for release in obsolete_releases(root):
        if not release.resolve().is_relative_to(root.resolve()):
            raise ValueError('Archive path escaped its root')
        shutil.rmtree(release)
        print(f'Removed old release: {release.parent.name}/{release.name}')
    if not clean:
        print(f'Runner free disk: {shutil.disk_usage(root).free // 1024**2} MiB')
        return
    free = shutil.disk_usage(root).free
    minimum_free = 7 * 1024**3
    target_free = 12 * 1024**3
    if free < target_free:
        print(f'Runner free disk before cleanup: {free // 1024**2} MiB; target: 12288 MiB', flush=True)
        print('Preserving pnpm/pip download caches during normal cleanup.', flush=True)
        # Preserve pnpm/pip cache mounts until disk pressure would prevent a build.
        subprocess.run(['docker', 'buildx', 'prune', '--all', '--force', '--filter', 'type!=exec.cachemount', '--max-used-space', '3GB', '--min-free-space', str(target_free)], check=True)
    free = shutil.disk_usage(root).free
    if free < minimum_free:
        print('Runner below 7 GiB after selective cleanup; pruning all unused cache.', flush=True)
        subprocess.run(['docker', 'buildx', 'prune', '--all', '--force', '--max-used-space', '3GB', '--min-free-space', str(target_free)], check=True)
        free = shutil.disk_usage(root).free
    print(f'Runner free disk: {free // 1024**2} MiB')
    if free < minimum_free:
        if reclaim:
            print('Runner remains below 7 GiB after cleanup; the next build checks again before it starts.')
            return
        raise RuntimeError('Runner requires 7 GiB free before building; remove obsolete images or increase the disk.')
    if free < target_free:
        print('Runner cleanup target of 12 GiB was not reached; the 7 GiB build minimum is satisfied.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--require-free', action='store_true', help='Clean storage and require 7 GiB before building')
    parser.add_argument('--prune-archives', action='store_true', help='Retain only the latest three archive pipelines without requiring build space')
    parser.add_argument('--reclaim', action='store_true', help='After a build, prune archives and cache like --require-free without failing for low space')
    args = parser.parse_args()
    main(args.require_free, args.prune_archives, args.reclaim)
