"""로컬 DB 조회는 같은 점유·실행 경로를 쓴다. 발행 상태를 소비하지 않는다."""

import base64
import json

from analysis_worker.pubsub import Message


class LocalSubscription:
    def __init__(self, repository):
        self.repository = repository

    def pull(self):
        public_id = self.repository.next_public_id()
        if public_id is None:
            return []
        data = base64.b64encode(
            json.dumps({"jobPublicId": public_id}).encode()
        ).decode()
        return [Message("local", data)]

    def ack(self, _message):
        pass

    def renew(self, _message):
        pass

    def close(self):
        pass
