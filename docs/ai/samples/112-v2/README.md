# AI112 실제 v2 샘플

합성 1inch 정육면체를 실제 통합 분석기로 계산한 결과다. 기업 정답 데이터·고객 파일이 아니며 제조 승인 자료로 쓰지 않는다.

- `source-inch.stl`: **INCH로 입력**해야 한다. 파일 자체에서 단위를 추측하지 않는다.
- `result.json`: 실제 분석 반환값. strict v2 워커 검사에 통과했다. 입력을 mm로 정규화한 bbox는 25.4 × 25.4 × 25.4mm다.
- `analysis-mm.stl`: `result.json`의 outputPath에 대응하는 실제 mm 출력 파일(binary STL)이다. 손실 단순화한 미리보기가 아니다.
- `manifest.json`: 통합 버전 `0.2.0`, settings·BE settingsHash·입출력 SHA-256을 기록했다. 실행별 내부 해시는 BE 설정 해시와 다르다.

실제 의존성 설치와 `PYTHONPATH` 설정은 [112 안내](../../112-worker-integration.md)를 따른다. 저장소 루트에서 형식 검증만 재현하려면 다음을 사용한다.

```powershell
python -c "import json; from pathlib import Path; from analysis_worker.results import validate_measurements; p=Path('docs/ai/samples/112-v2/result.json'); validate_measurements(json.loads(p.read_text(encoding='utf-8'))); print('PASS: worker v2 validation')"
```

이는 형식 검사다. 실제 저장 시험은 원본 단위 INCH와 manifest의 settings·버전·해시로 새 테스트 작업을 만들고, 결과의 출력 경로를 이 폴더 기준으로 읽어야 한다. 운영 DB에 임의 INSERT하지 않는다. 워커가 storage key와 파일/작업/attempt ID를 정한다.

minFeatureMm은 null/NOT_RUN이며 자동 부재 승인·PASS가 아니다. 작은 입력이므로 previewPath는 null이다. 전체 클라우드 연동이나 BE 담당자의 독립 검수를 완료했다는 뜻도 아니다.
