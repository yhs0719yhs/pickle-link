# PickleLink

**클라우드 AI 피클(Pickle)이 내 PC와 안전하게 연결되는 가장 간단한 방법.**
PickleLink는 내 컴퓨터에서만 열리는 작은 로컬 API를 만들고, Cloudflare Tunnel로 그 API를 HTTPS 주소로 노출합니다. 피클은 토큰 하나로 그 주소에 접근해 **허용한 폴더의 파일을 읽고 쓰고, 필요하면 명령을 실행**할 수 있습니다.

> Windows · macOS · Linux 데스크톱 앱 (Electron + React + TypeScript)
> 트레이 상주 · 원클릭 터널 · 실시간 요청 로그 · 3단계 명령 실행 모드 · 긴급 차단

---

## 왜 필요한가

피클은 클라우드에서 돌아갑니다. 그래서 내 PC의 파일을 직접 볼 수 없습니다.
PickleLink는 그 사이를 잇는 **다리**입니다.

```
[피클 (클라우드)]  --HTTPS-->  [trycloudflare.com]  --터널-->  [PickleLink (내 PC)]  -->  허용 폴더
                                    ↑
                        cloudflared가 자동으로 연결
```

- 공유기 포트포워딩 없음
- 외부에 공개되는 것은 **토큰이 있어야만** 응답하는 API
- 피클이 무엇을 했는지 앱 안에서 **실시간으로** 확인

---

## 주요 기능

| 기능 | 설명 |
| --- | --- |
| 로컬 브리지 API | `/health`, `/api/info`, `/api/files/list·read·write·search`, `/api/exec` |
| Cloudflare Quick Tunnel | cloudflared 자동 탐색, 없으면 앱에서 **원클릭 다운로드**, 시작/중지, HTTPS URL 자동 파싱 |
| 시스템 트레이 | 창을 닫아도 상주. 트레이에서 창 열기 / 연결 정보 복사 / 터널 시작·중지 / 긴급 차단 / 완전 종료 |
| 연결 정보 복사 | 주소 + 토큰 + 기기명 + API 안내를 한 번에 클립보드로 |
| 허용 폴더 관리 | 폴더 추가/삭제 UI. **그 밖의 경로는 전부 403** |
| 명령 실행 3단계 | 꺼짐(기본) / 매번 승인(창에서 직접 승인) / 허용 폴더 자동 실행 |
| 실시간 로그 | 모든 요청의 시각·메서드·경로·상태·응답 시간 |
| 긴급 차단 | 터널 즉시 종료 + 토큰 무효화 (한 번의 클릭) |

---

## 보안 모델

PickleLink는 "편의를 위해 PC를 열어주는 앱"이 아니라, **열어준 만큼만** 동작하도록 설계했습니다.

- **Bearer 토큰 인증**: 256비트 랜덤 토큰(`pk_…`). 디스크에는 SHA-256 해시와 OS 암호화(Windows DPAPI / macOS Keychain)된 암호문만 저장하고, 평문은 메모리에만 둡니다. 앱에서 토큰 재발급·폐기 가능.
- **경로 화이트리스트**: 허용 폴더 밖 경로, `..` 탈출, URL 인코딩(`%2e%2e`) 및 이중 인코딩 우회, 심볼릭 링크 탈출(`realpath` 기준)을 모두 거부합니다. Windows/macOS는 대소문자까지 정규화해 비교합니다.
- **민감 경로 기본 차단**: `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.azure`, `.npmrc`, `.pypirc`, `.netrc`, SSH 개인키, 브라우저 쿠키·비밀번호(`Login Data`, `Cookies`, `Web Data`, `Local State`, `key4.db`), `C:\Windows`·`System32`, macOS `Keychains`, POSIX `/etc`·`/root`·`/proc`·`/sys` 등.
- **명령 실행 기본 OFF**: 켜더라도 작업 폴더는 허용 폴더 안이어야 하고, 타임아웃(기본 30초)·출력 크기 제한(1MB)이 걸립니다. "매번 승인" 모드에서는 앱 창에서 사람이 승인해야 실행됩니다.
- **CORS 없음 + 토큰 필수**: 브라우저 페이지가 몰래 호출해도 응답을 읽을 수 없습니다.
- **감사 로그**: 모든 요청이 앱에 남습니다.

> ⚠️ Quick Tunnel(`trycloudflare.com`) 주소는 터널을 켤 때마다 바뀌고, URL을 아는 사람은 토큰 없이는 아무것도 못 합니다. 토큰이 유출된 것 같으면 **긴급 차단** 후 재발급하세요.

---

## 설치 (Windows)

1. [Releases](https://github.com/yhs0719yhs/pickle-link/releases) 에서 내려받습니다.
   - `PickleLink-Setup-0.1.0.exe` — 설치판 (시작 메뉴·바탕화면 바로가기)
   - `PickleLink-Portable-0.1.0.exe` — 설치 없이 실행하는 포터블판
2. 실행하면 창이 뜨고 트레이에 상주합니다.
3. SmartScreen 경고가 뜨면 "추가 정보 → 실행"을 선택하세요. (코드 서명 인증서가 없는 개인 빌드입니다.)

macOS/Linux는 소스에서 빌드할 수 있습니다(아래 참고). Windows용 cloudflared는 앱이 공식 릴리즈에서 자동으로 내려받습니다.

---

## 사용법 (5단계)

1. **허용 폴더 추가** — 피클이 다뤄도 되는 폴더(예: `문서`, 프로젝트 폴더)만 추가하세요.
2. **명령 실행 모드 선택** — 처음에는 `매번 승인`을 권장합니다.
3. **터널 시작** — cloudflared가 없으면 `cloudflared 원클릭 설치`를 먼저 누릅니다. `https://….trycloudflare.com` 주소가 뜹니다.
4. **"피클에게 보낼 연결 정보 복사"** — 아래와 같은 내용이 클립보드에 복사됩니다. 피클 채팅에 그대로 붙여넣으면 끝.

```
PickleLink 연결 정보
기기: DESKTOP-HYEONSEO
주소(HTTPS): https://tidy-lamp-mint-brave.trycloudflare.com
토큰: pk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
허용 폴더:
  1. C:\Users\hyeon\Documents
명령 실행: 매번 승인

사용법 (Bearer 인증):
  curl -H "Authorization: Bearer <토큰>" https://…/api/info
  ...
```

5. **끝나면** 터널 중지 또는 **긴급 차단**(터널 종료 + 토큰 폐기).

---

## API

모든 `/api/*` 요청에는 `Authorization: Bearer <토큰>` 헤더가 필요합니다. `/health`만 인증이 없습니다.

| Method | Path | 설명 |
| --- | --- | --- |
| GET | `/health` | 상태 확인 |
| GET | `/api/help` | API 안내(JSON) |
| GET | `/api/info` | 기기 이름, OS, 허용 폴더, 명령 실행 모드 |
| GET | `/api/files/list?path=` | 폴더 항목 목록 (`root=` 로 허용 폴더 id 지정 가능) |
| GET | `/api/files/read?path=&encoding=utf8\|base64&maxBytes=` | 파일 읽기 |
| POST | `/api/files/write` | `{ "path": "...", "content": "...", "encoding": "utf8\|base64", "createParents": true }` |
| GET | `/api/files/search?q=&path=&mode=name\|content\|both&maxResults=` | 이름/내용 검색 |
| POST | `/api/exec` | `{ "command": "...", "cwd": "...", "timeoutMs": 30000 }` |

```bash
TOKEN=pk_...
BASE=https://your-name.trycloudflare.com

curl -s $BASE/health
curl -s -H "Authorization: Bearer $TOKEN" $BASE/api/info
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/files/list?path=/home/me/Documents"
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/files/read?path=/home/me/Documents/todo.md"
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"path":"/home/me/Documents/memo.md","content":"# 피클이 씀"}' $BASE/api/files/write
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"git status"}' $BASE/api/exec
```

응답 상태 코드: `200/201` 성공, `400` 잘못된 요청, `401` 토큰 없음/틀림, `403` 허용 폴더 밖·민감 경로·명령 꺼짐, `404` 없음, `409` 허용 폴더 없음, `422` 명령 실패.

---

## 개발

```bash
npm install
npm run dev        # Vite 개발 서버 + Electron
npm run typecheck  # tsc --noEmit
npm test           # Vitest (경로 탈출·토큰·API 통합 테스트 56개)
npm run build      # dist/main, dist/preload, dist/renderer
npm run dist:win   # Windows NSIS + Portable (.exe)
npm run dist:linux # Linux AppImage
```

### 구조

```
src/
  main/                 Electron 메인 프로세스
    bridge/server.ts    로컬 브리지 API (Node http, 의존성 없음)
    bridge/exec.ts      명령 실행 (타임아웃·출력 제한)
    security/token.ts   토큰 생성·해시·상수시간 비교
    security/paths.ts   경로 화이트리스트·심볼릭 링크 방어
    security/sensitive.ts 민감 경로 정책
    cloudflared.ts      바이너리 탐색·다운로드·Quick Tunnel
    config.ts           설정 저장 (0600)
  preload/              contextBridge API
  renderer/             React + Tailwind UI
  shared/types.ts       공용 타입
tests/                  Vitest
.github/workflows/      Windows 릴리즈 자동 빌드
```

### 릴리즈

```bash
git tag v0.1.0 && git push origin v0.1.0
```

태그를 푸시하면 GitHub Actions가 `ubuntu-latest`에서 타입체크·테스트·빌드를 검증하고, `windows-latest`에서 NSIS 설치판과 포터블 `.exe`를 만들어 Release에 업로드합니다. Linux AppImage도 함께 시도합니다.

---

## 알려진 제약

- Quick Tunnel은 임시 주소입니다. 고정 도메인이 필요하면 Cloudflare 계정의 Named Tunnel로 확장할 수 있습니다(현재 버전은 Quick Tunnel만 지원).
- PC가 켜져 있고 PickleLink가 실행 중일 때만 연결됩니다.
- 서버는 `127.0.0.1`에만 바인딩되므로 LAN의 다른 기기에서는 직접 접근할 수 없습니다.
- 명령 실행은 셸을 통해 이뤄집니다. "자동 실행" 모드는 신뢰하는 작업에만 잠시 사용하세요.

## 라이선스

MIT © 2026 윤현서
