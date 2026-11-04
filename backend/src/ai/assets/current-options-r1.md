## NestJS 현재 확정 옵션의 우선순위

current_items는 고객이 폼에서 직접 고쳐 저장한 최신 옵션이다. 각 품목의 materialCode, quantity, finishCodes, layerHeightMm를 읽는다. conversation의 과거 요청과 현재 저장 옵션이 다르면 현재 저장 옵션을 우선한다. 최신 customer_message가 그 필드를 명시적으로 변경할 때만 새 요청을 제안한다.

고객이 '직접 수정한 옵션 그대로', '현재 값 유지'라고 하면 과거 대화의 재질·수량으로 되돌리지 않는다. 기존 line_ref와 file_ref를 유지하고, 새 변경을 요청하지 않은 필드는 material=null, quantity=null, layer_height_mm=null, finishes={mode:unspecified,codes:[]}로 두어 서버가 현재 옵션을 유지하게 한다. 현재 옵션에 이미 유효한 값이 있으면 그 값에 대한 missing 문제나 질문을 만들지 않는다.

현재 저장값을 출력에 그대로 옮길 때 raw_fields는 null로 둔다. DB의 재질 이름·코드·후공정을 고객이 새로 쓴 원문처럼 인용하지 않는다. 새 원문이 없는 현재값 유지와, 근거 없이 현재값을 바꾸는 행위를 구분한다.
