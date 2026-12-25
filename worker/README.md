# Feel Special 서버 (Cloudflare Workers)

n8n 웹훅 4개(`fs-ai`, `fs-create`, `fs-open`, `fs-reply`)를 그대로 대신하는 서버예요.
초대장과 기록은 Cloudflare D1에 저장되고, 매일 새벽 4시에 30일 지난 사진·이름·메시지를 자동으로 지워요.

## 처음 배포하기 (맥 터미널)

이 폴더에서 아래를 순서대로 실행하세요.

```bash
# 1) 필요한 도구 설치
npm install

# 2) Cloudflare 로그인 (브라우저가 열리면 로그인 또는 가입 → Allow)
npx wrangler login

# 3) 데이터베이스 만들기
npx wrangler d1 create feel-special
#   → 출력된 database_id 를 wrangler.toml 의 REPLACE_WITH_DATABASE_ID 자리에 붙여넣기
#   → "add it on your behalf?" 라고 물으면 n

# 4) 표 만들기
npx wrangler d1 execute feel-special --remote --file=schema.sql

# 5) 비밀값 넣기 (입력창에 붙여넣고 엔터, 화면엔 안 보여요)
npx wrangler secret put GEMINI_API_KEY   # Google AI Studio 무료 키 (또는 OPENAI_API_KEY)
npx wrangler secret put ADMIN_KEY        # 통계 페이지 비밀번호로 쓸 긴 문자열

# 6) 배포
npx wrangler deploy
#   → 처음이면 workers.dev 주소 이름을 정하라고 물어요
#   → 마지막에 https://feel-special.<이름>.workers.dev 주소가 나와요
```

## 사이트 연결

`config.js` 에서 서버 주소만 바꾸면 돼요.

```js
api: 'https://feel-special.<이름>.workers.dev',
```

## 통계 보기

`https://feel-special.<이름>.workers.dev/admin` 에 들어가서 ADMIN_KEY 를 입력하면
어떤 날·템플릿·관계·나이대별 사용량, 나이대별로 고른 선물·메뉴를 볼 수 있어요. CSV로도 받을 수 있어요.

## 무엇이 언제 지워지나요

| 30일 뒤 지워짐 | 통계용으로 남음 |
|---|---|
| 초대장 본문(사진 포함), 보내는 사람·받는 사람 이름, 부르는 말, 마지막 말, 답장 메시지 | 관계, 나이, 어떤 날, 템플릿, 날짜 방식, 메뉴·선물 후보와 고른 결과, 만든 날짜, 수락 여부 |

## 로컬에서 시험하기

```bash
npx wrangler d1 execute feel-special --local --file=schema.sql
npx wrangler dev --test-scheduled
# 정리 작업 시험: curl "http://localhost:8787/__scheduled?cron=0+19+*+*+*"
```
