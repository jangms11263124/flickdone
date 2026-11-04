"""큐 메시지는 식별자만 전달한다. 실행 조건은 항상 DB에서 다시 읽는다."""

import base64
from dataclasses import dataclass
import json
import re

from analysis_worker.models import WorkerError


def job_public_id(message):
    try:
        if not isinstance(message.data, str) or len(message.data) > 1024:
            raise ValueError()
        value = json.loads(base64.b64decode(message.data, validate=True))
        public_id = value["jobPublicId"]
        if (
            set(value) != {"jobPublicId"}
            or not isinstance(public_id, str)
            or not re.fullmatch(r"mjb_[A-Za-z0-9_-]{1,20}", public_id)
        ):
            raise ValueError()
        return public_id
    except (ValueError, KeyError, TypeError) as exc:
        raise WorkerError("INVALID_CPU_MESSAGE") from exc


@dataclass(frozen=True)
class Claim:
    row: dict
    attempt_id: object
    remaining: float
    deadline: float
    request: object = None
