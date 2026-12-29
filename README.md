# Feel Special 💌

받는 사람 정보랑 사진을 넣으면, 도망가는 '싫어' 버튼부터 날짜·메뉴·선물 고르기, 촛불 끄기까지 이어지는 장난스러운 초대장 웹을 만들어주는 서비스.

- 사이트: https://youjinex.github.io/feel-special/
- 초대장 로그 시트: https://docs.google.com/spreadsheets/d/1L0x5Q8ITZYY8cY9ME4MLzhV_fgGwc0xC_s-ZB2gOugI/edit

## 구조

| 역할 | 도구 |
|---|---|
| 초대장 만드는 화면 + 친구가 보는 화면 | GitHub Pages (`index.html`) |
| 카톡 공유 카드 | 카카오 JavaScript SDK |
| 저장 · 로그 · 수락 기록 · AI 대본 · 30일 정리 | 구글 앱스 스크립트 (`gas/Code.gs`, 로그 시트에 붙어 있음) |
| 로그 | 구글 시트 `Feel Special 초대장 로그` (첫 번째 탭, `통계` 탭은 자동 계산) |
| 초대장 데이터 (사진 포함) | 구글 드라이브 `Feel Special/invites` 폴더 |
| AI 대본 | Gemini 무료 키 (스크립트 속성 `GEMINI_API_KEY`) |

`n8n/` 폴더는 과제 발표 때 쓴 n8n 워크플로 기록, `worker/` 는 예전에 검토한 Cloudflare 버전이에요. 지금은 둘 다 안 써요.

### 앱스 스크립트 웹 앱

주소 하나에 `route` 로 나눠요. n8n 웹훅과 하는 일은 같아요.

| 요청 | 하는 일 |
|---|---|
| `POST ?route=fs-create` | 초대장을 드라이브에 저장하고 시트에 한 줄 기록, 링크 돌려줌 |
| `GET ?route=fs-open&id=` | 친구가 링크를 열면 초대장(+답장) 돌려줌. 예전 n8n 링크도 그대로 열려요 |
| `POST ?route=fs-reply` | 친구가 수락하면 고른 날짜·메뉴·선물·한마디를 시트 같은 줄에 채움 |
| `POST ?route=fs-ai` | 받는 사람에 맞게 대본을 다시 씀 |
| 매일 새벽 4시 `cleanup` | 30일 지난 초대장 파일 삭제, 시트의 이름·부르는 말·마지막 말·답장만 비움 |

## 세팅

설정은 `config.js` 한 파일에 있어요.

1. **앱스 스크립트**: 로그 시트 → 확장 프로그램 → Apps Script → `gas/Code.gs` 내용 붙여넣기 → 저장
2. 왼쪽 톱니바퀴(프로젝트 설정) → 스크립트 속성 → `GEMINI_API_KEY` 추가
3. 위쪽에서 `setup` 함수 골라 ▶실행 → 권한 허용 (정리 예약, `purged_at` 칸, `통계` 탭이 만들어져요)
4. 배포 → 새 배포 → 유형 웹 앱 → 실행 사용자 `나`, 액세스 `모든 사용자` → 배포 → 웹 앱 URL을 `config.js` 의 `gas` 에 넣기
5. 코드를 고친 뒤에는 배포 관리 → 연필 → 버전 `새 버전` → 배포 (주소는 그대로 유지돼요)
6. **카카오**: [카카오 디벨로퍼스](https://developers.kakao.com) 앱의 JavaScript 키가 `config.js` 의 `kakaoKey`, JavaScript SDK 도메인과 웹 도메인에 `https://youjinex.github.io` 등록 (이미 돼 있음)
