const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempRoot = fs.realpathSync(os.tmpdir());
const work = fs.mkdtempSync(path.join(tempRoot, 'd110-gateway-routes-'));
const name = `d110-gateway-test-${crypto.randomBytes(6).toString('hex')}`;
const backend = `${name}-backend`;
const gateway = `${name}-gateway`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 90000 });
try {
  const source = fs.readFileSync(path.join(__dirname, 'Caddyfile'), 'utf8');
  const config = source.replace(/tls \{\s*issuer acme \{\s*disable_http_challenge\s*\}\s*\}/, 'tls internal');
  assert.ok(config.includes('tls internal'), 'TLS fixture must replace only the ACME issuer');
  fs.writeFileSync(path.join(work, 'Caddyfile'), config);
  const hash = docker('run', '--rm', '--network', 'none', '--entrypoint', 'caddy', 'caddy:2.11.9',
    'hash-password', '--plaintext', 'integration-only-password').trim();
  fs.writeFileSync(path.join(work, 'ingest-auth.caddy'), `basic_auth {\ncollector ${hash}\n}\n`);
  fs.writeFileSync(path.join(work, 'runner-metrics-auth.caddy'), `runner-metrics ${hash}\n`);
  fs.writeFileSync(path.join(work, 'gpu-logs-auth.caddy'), `ssafy-gpu ${hash}\n`);
  docker('network', 'create', '--internal', name);
  const server = `
import http.server,threading,time,json
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200); self.end_headers(); self.wfile.write(b'fixture')
 def do_POST(self):
  self.send_response(200); self.end_headers()
  self.wfile.write(json.dumps({'path':self.path,'has_auth':bool(self.headers.get('Authorization'))}).encode())
 def log_message(self,*args): pass
for port in [3000,9090,3100]:
 threading.Thread(target=http.server.HTTPServer(('0.0.0.0',port),Handler).serve_forever,daemon=True).start()
while True: time.sleep(1)
`;
  docker('run', '-d', '--name', backend, '--network', name, '--network-alias', 'grafana',
    '--network-alias', 'prometheus', '--network-alias', 'loki', 'python:3.12-slim-bookworm', 'python', '-u', '-c', server);
  docker('run', '-d', '--name', gateway, '--network', name, '--network-alias', 'gateway', '--network-alias', 'ui.gateway',
    '--env', 'LOGS_DOMAIN=gateway', '--env', 'GRAFANA_DOMAIN=ui.gateway',
    '--mount', `type=bind,source=${path.join(work, 'Caddyfile')},target=/etc/caddy/Caddyfile,readonly`,
    '--mount', `type=bind,source=${path.join(work, 'ingest-auth.caddy')},target=/etc/caddy/ingest-auth.caddy,readonly`,
    '--mount', `type=bind,source=${path.join(work, 'runner-metrics-auth.caddy')},target=/etc/caddy/runner-metrics-auth.caddy,readonly`,
    '--mount', `type=bind,source=${path.join(work, 'gpu-logs-auth.caddy')},target=/etc/caddy/gpu-logs-auth.caddy,readonly`,
    'caddy:2.11.9');
  const request = `
import urllib.request,urllib.error,ssl,base64,json,time
context=ssl._create_unverified_context()
def request(path,method='GET',auth=False,host='gateway'):
 headers={}
 if auth:
  user='collector' if auth is True else auth
  headers['Authorization']='Basic '+base64.b64encode((user+':integration-only-password').encode()).decode()
 req=urllib.request.Request('https://'+host+path,method=method,headers=headers,data=b'fixture' if method=='POST' else None)
 try:
  with urllib.request.urlopen(req,context=context,timeout=3) as r:return r.status,r.read()
 except urllib.error.HTTPError as e:return e.code,b''
`;
  const check = request + `
for attempt in range(30):
 try:
  if request('/')[0]==200:break
 except OSError: pass
 time.sleep(.5)
else:raise AssertionError('Gateway not ready')
for route in ['/metrics','/metrics/','/metrics/api/v1/query','/%6detri%63s']:
 assert request(route)[0]==404,route
assert request('/metrics','POST')[0]==404
assert request('/metrics/api/v1/write','POST')[0]==401
code,body=request('/metrics/api/v1/write','POST',True)
assert code==200 and json.loads(body)=={'path':'/api/v1/write','has_auth':False}
assert request('/loki/api/v1/push','POST')[0]==401
assert request('/loki/api/v1/push','POST',True)[0]==200
assert request('/runner-metrics/api/v1/write','POST')[0]==401
assert request('/runner-metrics/api/v1/write','POST',True)[0]==401
code,body=request('/runner-metrics/api/v1/write','POST','runner-metrics')
assert code==200 and json.loads(body)=={'path':'/api/v1/write','has_auth':False}
assert request('/metrics/api/v1/write','POST','runner-metrics')[0]==401
for host in ['gateway','ui.gateway']:
 assert request('/gpu-logs/loki/api/v1/push','POST',host=host)[0]==401
 for user in ['collector','runner-metrics']:
  assert request('/gpu-logs/loki/api/v1/push','POST',user,host)[0]==401
 code,body=request('/gpu-logs/loki/api/v1/push','POST','ssafy-gpu',host)
 assert code==200 and json.loads(body)=={'path':'/loki/api/v1/push','has_auth':False}
 for route in ['/gpu-logs/','/gpu-logs/loki/api/v1/query','/gpu-logs/loki/api/v1/push']:
  assert request(route,host=host)[0]==404
 for route in ['/loki/api/v1/push','/metrics/api/v1/write','/runner-metrics/api/v1/write']:
  assert request(route,'POST','ssafy-gpu',host)[0]==401
assert urllib.request.urlopen('http://grafana:3000/metrics').status==200
print('PASS: public metrics blocked; authenticated remote write, logs and internal metrics preserved')
`;
  process.stdout.write(docker('exec', backend, 'python', '-c', check));
  fs.writeFileSync(path.join(work, 'gpu-logs-auth.caddy'), '');
  fs.writeFileSync(path.join(work, 'runner-metrics-auth.caddy'), '');
  docker('exec', gateway, 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile');
  process.stdout.write(docker('exec', backend, 'python', '-c', request + `
assert request('/gpu-logs/loki/api/v1/push','POST')[0]==401
assert request('/gpu-logs/loki/api/v1/push','POST','ssafy-gpu')[0]==401
assert request('/runner-metrics/api/v1/write','POST')[0]==401
assert request('/runner-metrics/api/v1/write','POST','runner-metrics')[0]==401
assert request('/metrics/api/v1/write','POST',True)[0]==200
print('PASS: empty Runner account file still requires authentication')
`));
} finally {
  for (const container of [gateway, backend]) {
    try { docker('rm', '-f', container); } catch {}
  }
  try { docker('network', 'rm', name); } catch {}
  const resolved = fs.realpathSync(work);
  assert.equal(path.dirname(resolved), tempRoot);
  assert.ok(path.basename(resolved).startsWith('d110-gateway-routes-'));
  fs.rmSync(resolved, { recursive: true });
}
