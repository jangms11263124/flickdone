"""Create only Flickdone's alert group; the contact point stays in Grafana."""

import argparse
import base64
import json
from pathlib import Path
import urllib.error
import urllib.request


FOLDER = "flickdone-alerts"
GROUP = "infrastructure"
CONTACT = "flickdone-mattermost"
RETIRED_RULE_UIDS = {"fd-runner-disk-warning"}


def alert(uid, title, expr, threshold, duration, labels, description, condition=""):
    return {
        "uid": "fd-" + uid, "title": title, "folderUID": FOLDER,
        "ruleGroup": GROUP, "orgID": 1, "condition": "B", "for": duration,
        "noDataState": "Alerting", "execErrState": "Alerting", "isPaused": False,
        "labels": {"managed_by": "flickdone-infra", **labels},
        "annotations": {
            "summary": title.removeprefix(labels["environment"].upper() + " ")
                            .removeprefix(labels.get("server", "") + " "),
            "description": description, "condition": condition,
        },
        "notification_settings": {
            "receiver": CONTACT, "group_by": ["alertname", "environment", "server"],
            "group_wait": "30s", "group_interval": "5m", "repeat_interval": "4h",
        },
        "data": [
            {"refId": "A", "datasourceUid": "prometheus",
             "relativeTimeRange": {"from": 300, "to": 0},
             "model": {"expr": expr, "refId": "A", "instant": True, "range": False}},
            {"refId": "B", "datasourceUid": "__expr__",
             "relativeTimeRange": {"from": 0, "to": 0},
             "model": {"refId": "B", "type": "threshold", "expression": "A",
                       "conditions": [{"type": "query", "query": {"params": ["B"]},
                                       "reducer": {"type": "last", "params": []},
                                       "operator": {"type": "and"},
                                       "evaluator": {"type": "gt", "params": [threshold]}}]}},
        ],
    }


def rules():
    result = []
    for env in ("dev", "qa"):
        site = f'probe_success{{job="blackbox",environment="{env}"}}'
        result.append(alert(
            env + "-site", env.upper() + " 사이트 응답 실패",
            f'(1 - min({site})) or max(absent({site}))', 0, "2m",
            {"environment": env, "server": env + "-web", "severity": "critical"},
            "사이트·DNS·인증서와 배포 상태를 확인해 주세요.",
            "공개 HTTPS 점검 실패 또는 점검 시계열 없음이 2분 지속",
        ))
        for role in ("web", "worker"):
            server = env + "-" + role
            for job in ("node", "alloy-logs"):
                series = f'up{{job="{job}",environment="{env}",server="{server}"}}'
                # Remote write can stop while the last up=1 remains in Prometheus.
                expr = (f'((1 - min({series})) + '
                        f'(time() - max(timestamp({series})) > bool 120)) or max(absent({series}))')
                result.append(alert(
                    server + "-" + job, server + " " + job + " 수집 중단",
                    expr, 0, "2m",
                    {"environment": env, "server": server, "severity": "critical"},
                    "Alloy 컨테이너·전송 오류·외부 HTTPS 연결을 확인해 주세요.",
                    "수집 실패·표본 120초 이상 지연·시계열 없음이 2분 지속",
                ))
        selector = f'environment="{env}",job="node"'
        fs = selector + ',mountpoint="/",fstype!~"tmpfs|overlay|squashfs"'
        result.append(alert(
            env + "-disk", env.upper() + " 루트 디스크 여유 부족",
            f'min by(environment,server)(node_filesystem_avail_bytes{{{fs}}}) / 1024^3',
            7, "2m", {"environment": env, "severity": "critical"},
            "배포 최소 여유는 7GiB입니다. df·docker system df와 releases/ 압축파일을 확인하고, 현재·직전 배포 이미지와 볼륨·환경파일을 보존하세요.",
            "루트 디스크 여유 7GiB 미만 상태가 2분 지속",
        ))
        result[-1]["data"][1]["model"]["conditions"][0]["evaluator"]["type"] = "lt"
        result[-1]["annotations"]["current_value"] = '{{ with $values.A }}{{ printf "%.2f GiB" .Value }}{{ else }}수집 없음{{ end }}'
        result[-1]["annotations"].update({"__dashboardUid__": "flickdone-infra-overview", "__panelId__": "5"})
        result.append(alert(
            env + "-memory", env.upper() + " 메모리 사용량 높음",
            f'max by(environment,server)(100 * (1 - node_memory_MemAvailable_bytes{{{selector}}}'
            f' / node_memory_MemTotal_bytes{{{selector}}}))',
            90, "5m", {"environment": env, "severity": "warning"},
            "컨테이너별 메모리 사용량과 OOM 발생 여부를 확인해 주세요.",
            "메모리 사용률 90% 초과 상태가 5분 지속",
        ))
        result[-1]["annotations"]["current_value"] = '{{ with $values.A }}{{ printf "%.1f%%" .Value }}{{ else }}수집 없음{{ end }}'
    runner = {"environment": "monitoring", "server": "runner"}
    series = 'up{job="node",environment="monitoring",server="runner"}'
    result.append(alert(
        "runner-node", "Runner 수집 중단",
        f'((1 - min({series})) + (time() - max(timestamp({series})) > bool 120))'
        f' or max(absent({series}))', 0, "2m",
        {**runner, "severity": "critical"},
        "Runner Alloy 상태·전송 오류·외부 HTTPS 연결을 확인해 주세요.",
        "수집 실패·표본 120초 이상 지연·시계열 없음이 2분 지속",
    ))
    result[-1]["annotations"].update({"__dashboardUid__": "flickdone-runner", "__panelId__": "1"})
    rule = alert(
        "runner-disk-critical", "Runner 디스크 여유 위험",
        'min(node_filesystem_avail_bytes{job="node",environment="monitoring",server="runner",'
        'mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}) / 1024^3',
        7, "2m", {**runner, "severity": "critical"},
        "빌드 최소 여유는 7GiB, 캐시 정리 목표는 12GiB입니다. 최신 파이프라인 3개분 압축파일과 pnpm·pip 캐시를 우선 보존하며, 정리 후에도 7GiB 미만이면 빌드를 중단합니다. df·docker system df를 확인해 주세요.",
        "루트 디스크 여유 7GiB 미만 상태가 2분 지속",
    )
    rule["data"][1]["model"]["conditions"][0]["evaluator"]["type"] = "lt"
    rule["annotations"]["current_value"] = '{{ with $values.A }}{{ printf "%.2f GiB" .Value }}{{ else }}수집 없음{{ end }}'
    rule["annotations"].update({"__dashboardUid__": "flickdone-runner", "__panelId__": "9"})
    result.append(rule)
    return result


def apply(request, desired):
    contacts = request("GET", "/api/v1/provisioning/contact-points")
    matching = [c for c in contacts if c["name"] == CONTACT]
    if len(matching) != 1 or matching[0]["type"] != "slack" or matching[0].get("disableResolveMessage"):
        raise ValueError("MATTERMOST_CONTACT_REQUIRED_WITH_RESOLVED_MESSAGES")
    path = f"/api/v1/provisioning/folder/{FOLDER}/rule-groups/{GROUP}"
    existing = request("GET", "/api/v1/provisioning/alert-rules")
    ids = {r["uid"] for r in desired}
    allowed_ids = ids | RETIRED_RULE_UIDS
    for rule in existing:
        in_group = rule["folderUID"] == FOLDER and rule["ruleGroup"] == GROUP
        if in_group or rule["uid"] in allowed_ids:
            if (not in_group or rule["uid"] not in allowed_ids or
                    rule.get("labels", {}).get("managed_by") != "flickdone-infra"):
                raise ValueError("ALERT_GROUP_CONFLICT")
    template = Path(__file__).with_name("mattermost.tmpl").read_text(encoding="utf-8")
    request("PUT", "/api/v1/provisioning/templates/flickdone.mattermost", {"template": template})
    contact = matching[0]
    contact["settings"] = {
        **contact.get("settings", {}),
        "title": '{{ template "flickdone.mattermost.title" . }}',
        "text": '{{ template "flickdone.mattermost.message" . }}',
    }
    # Grafana preserves existing encrypted settings when their value is [REDACTED].
    request("PUT", "/api/v1/provisioning/contact-points/" + contact["uid"], contact)
    folders = request("GET", "/api/folders")
    if not any(f["uid"] == FOLDER for f in folders):
        request("POST", "/api/folders", {"uid": FOLDER, "title": "Flickdone alerts"})
    request("PUT", path, {"title": GROUP, "folderUid": FOLDER, "interval": 60, "rules": desired})
    saved = request("GET", path)
    if ({r["uid"] for r in saved["rules"]} != ids or
            any(r.get("notification_settings", {}).get("receiver") != CONTACT for r in saved["rules"])):
        raise ValueError("ALERT_READBACK_MISMATCH")
    print(f"ALERTS_CONFIGURED count={len(desired)} contact={CONTACT}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Run on the monitoring server")
    args = parser.parse_args()
    desired = rules()
    if not args.apply:
        print(json.dumps(desired, ensure_ascii=False, indent=2))
        return
    password = (Path(__file__).resolve().parent / "secrets/grafana-admin-password").read_text().strip()
    auth = base64.b64encode(("admin:" + password).encode()).decode()

    def request(method, path, body=None):
        headers = {"Authorization": "Basic " + auth, "Content-Type": "application/json"}
        if "/contact-points/" in path or "/templates/" in path:
            headers["X-Disable-Provenance"] = "true"
        req = urllib.request.Request(
            "http://127.0.0.1:3000" + path,
            data=None if body is None else json.dumps(body).encode(), method=method,
            headers=headers,
        )
        with urllib.request.urlopen(req, timeout=20) as response:
            return json.load(response)

    try:
        apply(request, desired)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"GRAFANA_HTTP_ERROR status={error.code}") from None


if __name__ == "__main__":
    main()
