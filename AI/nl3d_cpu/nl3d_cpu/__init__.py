"""Natural-language 3D CPU stage: printable cleanup, precise edits and DFM preview."""

# 0.4.1: preview.glb를 화면용 2만 면으로 줄임 (S15P31D110-452)
# 0.5.0: 40mm 넘는 새로 만들기는 40mm에서 정리 후 확대, 형상 손실 검사, 벽 보강 종료 조건, 실패 원인(F9).
#        DFM 미리 판정을 견적과 같은 통합 분석기·판정 규칙으로 바꿈(official_dfm.py, DFM 담당 작업)
STAGE_VERSION = "nl3d-cpu-0.5.0"
