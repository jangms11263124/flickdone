"""Dev-only logical backup and a restore drill with no external data transfer."""
import datetime
import hashlib
import json
import os
import pathlib
import select
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import uuid

IMAGE = 'pgvector/pgvector:0.8.4-pg15@sha256:a9954c7191383f40f291c8ca2a81df2e9ce71909a44cc4bd5d9ebf3b3d130192'
EXPORT = r'''
const {Client}=require('pg');
(async()=>{
  const c=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
  const deadline=setTimeout(()=>process.exit(1),120000);
  await c.connect();
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await c.query("SET LOCAL statement_timeout='15s'");
  const q=(v)=>'"'+v.replaceAll('"','""')+'"';
  const v=(await c.query("select current_setting('server_version_num') as version")).rows[0];
  if(Math.floor(Number(v.version)/10000)!==15)throw Error('UNSUPPORTED_DATABASE_VERSION');
  const schemas=(await c.query("select nspname from pg_namespace where nspname=any($1::text[]) order by nspname",[['public','drizzle','stats']])).rows.map(r=>r.nspname);
  const outside=(await c.query("select distinct n.nspname from pg_namespace n where n.nspname not like 'pg_%' and n.nspname<>'information_schema' and not(n.nspname=any($1::text[])) and (exists(select 1 from pg_class t where t.relnamespace=n.oid and t.relkind in ('r','p','v','m','S','f') and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=t.oid and d.deptype='e')) or exists(select 1 from pg_proc p where p.pronamespace=n.oid and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')) or exists(select 1 from pg_type t where t.typnamespace=n.oid and t.typtype in ('d','e') and not exists(select 1 from pg_depend d where d.classid='pg_type'::regclass and d.objid=t.oid and d.deptype='e')))",[schemas])).rows;
  if(!schemas.includes('public')||!schemas.includes('drizzle')||outside.length)throw Error('BACKUP_SCOPE_CHANGED');
  const extension=(await c.query("select extversion from pg_extension where extname='vector'")).rows[0];
  if(extension?.extversion!=='0.8.4')throw Error('UNSUPPORTED_VECTOR_VERSION');
  const snapshot=(await c.query('select pg_export_snapshot() as snapshot')).rows[0].snapshot;
  const tables=(await c.query("select n.nspname as schema,t.relname as name from pg_class t join pg_namespace n on n.oid=t.relnamespace where t.relkind in ('r','p') and not t.relispartition and n.nspname=any($1::text[]) and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=t.oid and d.deptype='e') order by n.nspname,t.relname",[schemas])).rows;
  for(const t of tables)t.rows=(await c.query('select count(*)::text as rows from '+q(t.schema)+'.'+q(t.name))).rows[0].rows;
  const migrations=(await c.query('select id,hash,created_at::text as created_at from drizzle.__drizzle_migrations order by id')).rows;
  process.stdin.resume();
  process.stdin.once('end',async()=>{await c.query('ROLLBACK');await c.end();clearTimeout(deadline)});
  console.log(JSON.stringify({url:process.env.DATABASE_URL,snapshot,serverVersion:v.version,schemas,vectorVersion:extension.extversion,tables,migrations}));
})().catch(e=>{const known=['BACKUP_SCOPE_CHANGED','UNSUPPORTED_DATABASE_VERSION','UNSUPPORTED_VECTOR_VERSION'];console.error(known.includes(e.message)?e.message:'SOURCE_SNAPSHOT_FAILED');process.exit(1)});
'''


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def connection_value(value):
    require(not any(c in value for c in '\r\n\0'), 'INVALID_CONNECTION_VALUE')
    return value


def connection_files(url, directory):
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme in {'postgres', 'postgresql'} and parsed.hostname and parsed.username and parsed.password is not None, 'INVALID_DATABASE_URL')
    options = dict(urllib.parse.parse_qsl(parsed.query))
    require(set(options) <= {'sslmode', 'connect_timeout', 'application_name', 'options', 'target_session_attrs', 'channel_binding'}, 'UNSUPPORTED_DATABASE_URL_PARAMETERS')
    if options.get('sslmode') == 'no-verify':
        options['sslmode'] = 'require'  # node-postgres spelling; retain encrypted, unverified TLS.
    fields = {'host': parsed.hostname, 'port': str(parsed.port or 5432), 'dbname': urllib.parse.unquote(parsed.path.lstrip('/')), 'user': urllib.parse.unquote(parsed.username)}
    password = urllib.parse.unquote(parsed.password)
    require(bool(fields['dbname']), 'INVALID_DATABASE_URL')
    for value in [*fields.values(), password]:
        connection_value(value)
    escape = lambda value: value.replace('\\', '\\\\').replace(':', '\\:')
    (directory / 'pgpass').write_text(':'.join(escape(v) for v in [*fields.values(), password]) + '\n')
    # libpq password files use host:port:database:user:password; credentials never enter argv/env.
    (directory / 'pgpass').chmod(0o600)
    fields.update(options)
    fields['passfile'] = '/run/dbclient/pgpass'
    fields['connect_timeout'] = '10'
    require(all(value == value.rstrip() for value in fields.values()), 'INVALID_CONNECTION_VALUE')
    (directory / 'pg_service.conf').write_text('[backup]\n' + ''.join(f'{key}={connection_value(value)}\n' for key, value in fields.items()))
    (directory / 'pg_service.conf').chmod(0o600)


def run(arguments, log, **kwargs):
    result = subprocess.run(arguments, stderr=log, **kwargs)
    require(result.returncode == 0, 'DATABASE_BACKUP_COMMAND_FAILED; inspect private backup.log')
    return result


def quoted_identifier(value):
    return '"' + value.replace('"', '""') + '"'


def restore(archive, metadata, log):
    name = 'd110-db-restore-' + uuid.uuid4().hex[:12]
    started = time.monotonic()
    container = None
    try:
        container = run(['docker', 'run', '--rm', '--pull=never', '-d', '--name', name, '--network', 'none',
                         '--read-only', '--user', '999:999', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
                         '--memory', '1g', '--cpus', '1',
                         '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,noexec,size=512m,mode=0700,uid=999,gid=999',
                         '--tmpfs', '/var/run/postgresql:rw,nosuid,noexec,size=16m,mode=0770,uid=999,gid=999',
                         '--tmpfs', '/tmp:rw,nosuid,noexec,size=32m',
                         '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=restore_check', IMAGE], log,
                        stdout=subprocess.PIPE, text=True, timeout=60).stdout.strip()
        require(bool(container), 'RESTORE_CONTAINER_NOT_CREATED')
        for _ in range(30):
            if subprocess.run(['docker', 'exec', container, 'pg_isready', '-U', 'postgres', '-d', 'restore_check'], stdout=log, stderr=log, timeout=5).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError('RESTORE_DATABASE_NOT_READY')
        with archive.open('rb') as source:
            run(['docker', 'exec', '-i', container, 'pg_restore', '--exit-on-error', '--single-transaction',
                 '--clean', '--if-exists', '--no-owner', '--no-acl', '-U', 'postgres', '-d', 'restore_check'], log,
                stdin=source, stdout=log, timeout=120)
        def query(sql):
            return run(['docker', 'exec', container, 'psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                        '-U', 'postgres', '-d', 'restore_check', '-c', sql], log,
                       stdout=subprocess.PIPE, text=True, timeout=20).stdout.strip()
        for table in metadata['tables']:
            count = query(f'SELECT count(*) FROM {quoted_identifier(table["schema"])}.{quoted_identifier(table["name"])}')
            require(count == table['rows'], 'RESTORE_ROW_COUNT_MISMATCH')
        migrations = json.loads(query("SELECT coalesce(json_agg(t),'[]'::json) FROM (SELECT id,hash,created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY id) t"))
        require(migrations == metadata['migrations'], 'RESTORE_MIGRATION_HISTORY_MISMATCH')
        require(query("SELECT extversion FROM pg_extension WHERE extname='vector'") == metadata['vectorVersion'], 'RESTORE_VECTOR_VERSION_MISMATCH')
        return round(time.monotonic() - started, 3)
    finally:
        if container:
            subprocess.run(['docker', 'rm', '-f', container], stdout=log, stderr=log, timeout=30, check=True)


def main():
    os.umask(0o077)
    deploy = pathlib.Path.home() / 'd110-deploy'
    backup = pathlib.Path.home() / 'd110-db-backups'
    backup.mkdir(mode=0o700, exist_ok=True)
    require(not backup.is_symlink() and backup.stat().st_uid == os.getuid() and backup.stat().st_mode & 0o077 == 0, 'BACKUP_DIRECTORY_MUST_BE_PRIVATE')
    require(shutil.disk_usage(backup).free >= 2 * 1024**3, 'BACKUP_DISK_SPACE_LOW')
    directory = backup / ('dev-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:6])
    directory.mkdir(mode=0o700)
    stage = 'initialization'
    with (directory / 'backup.log').open('w') as log:
        exporter = None
        try:
            stage = 'image availability'
            run(['docker', 'image', 'inspect', IMAGE], log, stdout=log, timeout=20)
            stage = 'source snapshot'
            command = ['docker', 'compose', '--env-file', 'dev.compose.env', '-f', 'infra/compose.base.yml', '-f', 'infra/compose.server.yml', 'exec', '-T', 'backend', 'node', '-e', EXPORT]
            exporter = subprocess.Popen(command, cwd=deploy, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True)
            require(bool(select.select([exporter.stdout], [], [], 45)[0]), 'SOURCE_SNAPSHOT_TIMEOUT')
            line = exporter.stdout.readline()
            require(bool(line), 'SOURCE_SNAPSHOT_FAILED')
            metadata = json.loads(line)
            stage = 'logical backup'
            started = time.monotonic()
            with tempfile.TemporaryDirectory(prefix='client-', dir=directory) as temporary:
                credentials = pathlib.Path(temporary)
                connection_files(metadata.pop('url'), credentials)
                snapshot = metadata.pop('snapshot')
                require(all(c in '0123456789ABCDEFabcdef-' for c in snapshot) and bool(snapshot), 'INVALID_SNAPSHOT')
                client_name = 'd110-db-backup-' + uuid.uuid4().hex[:12]
                arguments = ['docker', 'run', '--rm', '--pull=never', '--name', client_name, '--network', 'host', '--read-only', '--user', f'{os.getuid()}:{os.getgid()}',
                             '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--memory', '512m', '--cpus', '1',
                             '--mount', f'type=bind,source={credentials},target=/run/dbclient,readonly',
                             '-e', 'PGSERVICEFILE=/run/dbclient/pg_service.conf', '-e', 'PGSERVICE=backup', IMAGE,
                             'pg_dump', '--format=custom', '--no-owner', '--no-acl', '--no-password', '--lock-wait-timeout=5s',
                             '--extension=vector', f'--snapshot={snapshot}']
                arguments.extend(f'--schema={schema}' for schema in metadata['schemas'])
                try:
                    with (directory / 'database.dump.partial').open('wb') as output:
                        run(arguments, log, stdout=output, timeout=90)
                finally:
                    subprocess.run(['docker', 'rm', '-f', client_name], stdout=log, stderr=log, timeout=30)
            exporter.stdin.close()
            require(exporter.wait(timeout=15) == 0, 'SOURCE_SNAPSHOT_CLEANUP_FAILED')
            archive = directory / 'database.dump'
            (directory / 'database.dump.partial').rename(archive)
            backup_seconds = round(time.monotonic() - started, 3)
            with archive.open('rb') as source:
                checksum = hashlib.file_digest(source, 'sha256').hexdigest()
            metadata.update({'formatVersion': 1, 'environment': 'dev', 'image': IMAGE, 'archiveSha256': checksum})
            (directory / 'manifest.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n')
            stage = 'isolated restore'
            restore_seconds = restore(archive, metadata, log)
            result = {'verified': True, 'tableCount': len(metadata['tables']), 'migrationCount': len(metadata['migrations']),
                      'archiveBytes': archive.stat().st_size, 'backupSeconds': backup_seconds, 'restoreSeconds': restore_seconds}
            (directory / 'verification.json').write_text(json.dumps(result, indent=2) + '\n')
            print(json.dumps(result))
            print('BACKUP_VERIFIED; private files remain on the Dev server only')
        except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            log.write(str(error) if isinstance(error, RuntimeError) else type(error).__name__)
            log.flush()
            print(f'BACKUP_FAILED during {stage}; inspect the private backup.log on this server')
            raise SystemExit(1) from None
        finally:
            if exporter and exporter.poll() is None:
                exporter.terminate()
                try:
                    exporter.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    exporter.kill()
                    exporter.wait(timeout=10)


if __name__ == '__main__':
    main()
