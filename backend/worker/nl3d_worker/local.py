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
        # 로컬 조회는 DB 점유·작업 상태가 확인 역할을 한다. 보낼 큐 ACK가 없다
        pass

    def renew(self, _message):
        # 로컬 조회는 연장할 큐 메시지 기한이 없다
        pass

    def close(self):
        # 로컬 조회는 열어 둔 연결이 없어 닫을 것이 없다
        pass
