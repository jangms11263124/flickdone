import { buildHistoryRows, HistoryFileError, parseCsv } from './history-file';

/** -187 동작표 1~3·8: 더미 출력 이력 CSV → print_history 행 */
const HISTORY_HEADER =
  'history_id,printed_date,shape_id,material_code,layer_height_mm,quantity,predicted_print_min,actual_print_min,predicted_material_ml,actual_material_ml,defect,defect_type,reprinted';
const SHAPES = [
  'shape_id,file_name,category,description,bbox_x_mm,bbox_y_mm,bbox_z_mm,volume_cm3,surface_area_cm2,overhang_ratio',
  'SHP-019,SHP-019_cyl.stl,cylinder,원기둥,10.0,10.0,5.0,0.393,3.927,0.0',
  'SHP-024,SHP-024_plate.stl,mount_plate,"4홀 마운팅 플레이트 40x30x3mm, 홀 3.2mm",40.0,30.0,3.0,3.504,28.764,0.25',
  'SHP-099,SHP-099_broken.stl,dfm_broken_mesh,깨진 메시,10.0,10.0,10.0,,6.0,0.0',
].join('\r\n');
const ROW_1 = 'PH-0001,2026-03-02,SHP-019,CLEAR,0.1,1,17.2,17.1,0.6,0.68,0,,0';
const ROW_2 =
  'PH-0002,2026-03-03,SHP-024,TOUGH_2000,0.05,20,43.3,48.1,213.86,238.59,1,warp,1';

const history = (...rows: string[]) => [HISTORY_HEADER, ...rows].join('\r\n');
const BOM = String.fromCodePoint(0xfeff);

function problems(historyCsv: string, shapesCsv = SHAPES): string[] {
  try {
    buildHistoryRows(historyCsv, shapesCsv);
  } catch (error) {
    if (error instanceof HistoryFileError) return error.problems;
    throw error;
  }
  return [];
}

describe('CSV 읽기', () => {
  it('따옴표 안의 쉼표·줄바꿈과 ""를 한 칸으로 읽고, BOM·CRLF를 무시하고 빈 줄은 빈 행으로 남긴다', () => {
    expect(parseCsv(`${BOM}a,"b, c","d""e"\r\n\r\n"f\ng",h\n`)).toEqual([
      ['a', 'b, c', 'd"e'],
      [''],
      ['f\ng', 'h'],
    ]);
  });

  it('마지막 줄에 줄바꿈이 없어도 읽고, 빈 칸을 남긴다', () => {
    expect(parseCsv('a,,b\nc,d,')).toEqual([
      ['a', '', 'b'],
      ['c', 'd', ''],
    ]);
  });

  it('닫히지 않은 따옴표는 거부한다', () => {
    expect(() => parseCsv('a,"b\nc')).toThrow(HistoryFileError);
  });
});

describe('더미 출력 이력 → print_history 행', () => {
  it('분→초, ml→mm³, 레이어 두께 소수 2자리, 0/1→참·거짓, 빈 불량 유형→null로 바꾼다', () => {
    const [first, second] = buildHistoryRows(
      `${BOM}${history(ROW_1, ROW_2)}\r\n`,
      SHAPES,
    );
    expect(first).toMatchObject({
      historyNo: 'PH-0001',
      printedDate: new Date('2026-03-02T00:00:00Z'),
      shapeRef: 'SHP-019',
      materialCode: 'CLEAR',
      layerHeightMm: '0.10',
      quantity: 1,
      predictedPrintSeconds: 1032,
      actualPrintSeconds: 1026,
      predictedMaterialMm3: '600.000',
      actualMaterialMm3: '680.000',
      defect: false,
      defectType: null,
      reprinted: false,
    });
    expect(second).toMatchObject({
      layerHeightMm: '0.05',
      predictedPrintSeconds: 2598,
      actualPrintSeconds: 2886,
      predictedMaterialMm3: '213860.000',
      actualMaterialMm3: '238590.000',
      defect: true,
      defectType: 'warp',
      reprinted: true,
    });
  });

  it('형상 특징은 shape_id로 형상표를 붙여 mm 단위로 채운다 (따옴표로 묶인 설명 칸 포함)', () => {
    const [first, second] = buildHistoryRows(history(ROW_1, ROW_2), SHAPES);
    expect(first?.features).toEqual({
      bboxXMm: 10,
      bboxYMm: 10,
      bboxZMm: 5,
      volumeMm3: 393,
      surfaceAreaMm2: 392.7,
      overhangRatio: 0,
    });
    expect(second?.features).toMatchObject({
      bboxXMm: 40,
      volumeMm3: 3504,
      surfaceAreaMm2: 2876.4,
      overhangRatio: 0.25,
    });
  });

  it('분이 초로 나누어떨어지지 않으면 반올림한다', () => {
    const [row] = buildHistoryRows(
      history('PH-0003,2026-03-04,SHP-019,CLEAR,0.1,1,17.25,0.009,0.6,0,0,,0'),
      SHAPES,
    );
    expect(row?.predictedPrintSeconds).toBe(1035);
    expect(row?.actualPrintSeconds).toBe(1);
    expect(row?.actualMaterialMm3).toBe('0.000');
  });

  it('이력이 쓰지 않는 형상은 특징값이 비어도 괜찮다', () => {
    expect(problems(history(ROW_1))).toEqual([]);
  });

  it('스프레드시트가 끝에 붙인 쉼표만 있는 줄은 건너뛴다', () => {
    expect(
      buildHistoryRows(history(ROW_1, ',,,,,,,,,,,,', ' , ,'), SHAPES),
    ).toHaveLength(1);
  });

  it.each([
    [
      '제목 줄에 칸이 없음',
      `${HISTORY_HEADER.replace(',reprinted', '')}\n`,
      '제목 줄에 reprinted',
    ],
    ['칸 수가 다름', history('PH-0001,2026-03-02,SHP-019'), '2행: 칸 수'],
    [
      '형상표에 없는 형상',
      history(ROW_1.replace('SHP-019', 'SHP-404')),
      'shape_id: 형상표에 SHP-404',
    ],
    [
      '특징값이 빈 형상',
      history(ROW_1.replace('SHP-019', 'SHP-099')),
      'SHP-099의 형상 특징값',
    ],
    [
      '없는 날짜',
      history(ROW_1.replace('2026-03-02', '2026-02-30')),
      'printed_date',
    ],
    [
      '날짜 형식',
      history(ROW_1.replace('2026-03-02', '2026/03/02')),
      'printed_date',
    ],
    [
      '같은 이력 번호',
      history(ROW_1, ROW_1),
      '3행 history_id: PH-0001가 두 번',
    ],
    [
      '레이어 소수 3자리',
      history(ROW_1.replace(',0.1,', ',0.125,')),
      'layer_height_mm',
    ],
    ['수량 0', history(ROW_1.replace(',0.1,1,', ',0.1,0,')), 'quantity'],
    [
      '예측 시간 0',
      history(ROW_1.replace(',17.2,', ',0,')),
      'predicted_print_min',
    ],
    [
      '음수 재료량',
      history(ROW_1.replace(',0.68,', ',-0.68,')),
      'actual_material_ml',
    ],
    ['불량 값', history(ROW_1.replace(',0,,0', ',2,,0')), 'defect: 0 또는 1'],
    ['재질 없음', history(ROW_1.replace(',CLEAR,', ',,')), 'material_code'],
    [
      'DB 칸(20자)보다 긴 형상 번호',
      history(ROW_1.replace('SHP-019', 'SHP-019-TOO-LONG-NAME')),
      'shape_id: 20자 초과',
    ],
    [
      '초로 바꾸면 0이 되는 예측 시간',
      history(ROW_1.replace(',17.2,', ',0.008,')),
      'predicted_print_min: 0보다 커야 함',
    ],
    [
      'mm³로 바꾸면 0이 되는 예측 재료량',
      history(ROW_1.replace(',0.6,', ',0.0000004,')),
      'predicted_material_ml: 0보다 커야 함',
    ],
    [
      '빈 줄 뒤의 잘못된 행 (빈 줄도 행 번호에 셈)',
      history(ROW_1, '', ROW_2.replace('2026-03-03', 'x')),
      '4행 printed_date',
    ],
  ])('%s → 거부하고 행·칸을 알려 준다', (_, csv, message) => {
    expect(problems(csv).join('\n')).toContain(message);
  });

  it('형상표의 따옴표가 닫히지 않으면 파일 이름과 함께 알리고, 이력 쪽 문제도 계속 모은다', () => {
    const list = problems(
      history(ROW_1.replace('2026-03-02', 'x')),
      `${SHAPES}\nSHP-100,"닫히지 않음`,
    );
    expect(list).toEqual([
      'shapes_metadata.csv: 따옴표가 닫히지 않았거나 잘못 쓰임',
      'print_history_dummy.csv 2행 printed_date: YYYY-MM-DD 날짜가 아님',
      'print_history_dummy.csv 2행 shape_id: 형상표에 SHP-019가 없음',
    ]);
  });

  it('형상표의 같은 형상 번호와 모든 잘못된 행을 한 번에 모아 알려 준다', () => {
    const list = problems(
      history(
        ROW_1.replace('SHP-019', 'SHP-404'),
        ROW_2.replace('2026-03-03', 'x'),
      ),
      `${SHAPES}\nSHP-019,a,b,c,1,1,1,1,1,0`,
    );
    expect(list).toHaveLength(3);
    expect(list[0]).toContain('shapes_metadata.csv 5행: SHP-019가 두 번');
  });
});
