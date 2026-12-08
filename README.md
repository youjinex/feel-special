# Feel Special 💌

받는 사람 정보랑 사진을 넣으면, 도망가는 '싫어' 버튼부터 날짜·메뉴·선물 고르기, 촛불 끄기까지 이어지는 장난스러운 초대장 웹을 만들어주는 서비스.

- 사이트: https://youjinex.github.io/feel-special/
- 초대장 로그 시트: https://docs.google.com/spreadsheets/d/1L0x5Q8ITZYY8cY9ME4MLzhV_fgGwc0xC_s-ZB2gOugI/edit

## 구조

| 역할 | 도구 |
|---|---|
| 초대장 만드는 화면 + 친구가 보는 화면 | GitHub Pages (`index.html`) |
| 카톡 공유 카드 | 카카오 JavaScript SDK |
| 저장 · 로그 · 수락 기록 · AI 대본 | n8n (`n8n/feel-special.json`) |
| 로그 | 구글 시트 `Feel Special 초대장 로그` |
| 초대장 데이터 | 구글 드라이브 `Feel Special/invites` 폴더 |

### n8n 웹훅

| 주소 | 하는 일 |
|---|---|
| `POST /fs-create` | 초대장을 드라이브에 저장하고 시트에 한 줄 기록, 링크 돌려줌 |
| `GET /fs-open?id=` | 친구가 링크를 열면 초대장 데이터를 돌려줌 |
| `POST /fs-reply` | 친구가 수락하면 고른 날짜·메뉴·선물·한마디를 시트 같은 줄에 채움 |
| `POST /fs-ai` | 받는 사람에 맞게 대본을 다시 씀 |

## 세팅

설정은 `config.js` 한 파일에 있어요.

1. **n8n**: `n8n/feel-special.json`을 가져오기(Import) → 구글 드라이브·구글 시트·OpenAI 연결 → 워크플로 켜기(Publish) → 웹훅 Production URL에서 `/fs-create` 앞부분을 `config.js`의 `n8n`에 넣기
2. **카카오**: [카카오 디벨로퍼스](https://developers.kakao.com)에서 앱 만들기 → JavaScript 키를 `config.js`의 `kakaoKey`에 넣기 → JavaScript SDK 도메인과 제품 링크 관리 웹 도메인에 `https://youjinex.github.io` 등록
