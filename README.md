# PickleLink

**클라우드 AI 피클(Pickle)이 내 PC와 안전하게 연결되는 가장 간단한 방법.**
PickleLink는 내 컴퓨터에서만 열리는 작은 로컬 API를 만들고, Cloudflare Tunnel로 그 API를 HTTPS 주소로 노출합니다. 피클은 토큰 하나로 그 주소에 접근해 **허용한 폴더의 파일을 읽고 쓰고, 필요하면 명령을 실행하고, 화면을 볼 수 있습니다**.

> Windows · macOS · Linux 데스크톱 앱 (Electron + React + TypeScript)
> 4단계 온보딩(건너뛰기 가능) · **터널 3가지(임시 / Cloudflare 고정 / Tailscale Funnel)** · **Tailscale 원클릭 설치·로그인** · **앱 실행 시 터널 자동 시작** · 상주 셸 세션 · 화면 읽기 · **화면 조작(마우스·키보드)** · 다이나믹 아일랜드 물방울 알림 · GitHub 자동 업데이트

🎬 **[43초 데모 영상 — 설치부터 터널 연결까지](https://github.com/yhs0719yhs/pickle-link/releases/download/v0.2.1/picklelink-demo-v0.2.1.mp4)** (한국어 나레이션·자막)

🧩 **[PickleLink 미니앱 — 미니앱 스토어에서 받기](https://pickle.com/s/cKnWDYZgMvOEqIdhAs4waQ)** — 피클 앱 안에서 PC 연결 상태·응답 속도·허용 폴더를 바로 보고, 기기 추가를 요청할 수 있습니다.

---

## v0.2.7 에서 달라진 것

**macOS 미서명 빌드(DMG · ZIP, arm64 + x64)** 와 macOS 분기 처리를 추가했습니다.

| 항목 | 내용 |
| --- | --- |
| **macOS 설치 파일** | GitHub Actions `macos-latest` 잡이 Apple Silicon(`arm64`)·Intel(`x64`)용 `PickleLink-<버전>-arm64.dmg` / `-x64.dmg` 와 `.zip`, `latest-mac.yml` 을 만들어 Release에 올립니다. Developer ID 서명·공증 없이 `identity: null` 로 빌드하고, 패키징 직후 `codesign --sign -`(ad-hoc 서명)만 해 Apple Silicon 에서 "손상되었습니다"로 막히지 않게 했습니다. |
| **macOS Tailscale 연동** | CLI 탐색에 `/Applications/Tailscale.app/Contents/MacOS/Tailscale` · `/opt/homebrew/bin/tailscale` · `/usr/local/bin/tailscale` · `~/bin` · `~/.local/bin` 을 추가했습니다(Finder 로 켠 앱의 좁은 `PATH` 대비). macOS 오류 안내는 Tailscale 메뉴 막대 앱·공식 다운로드 페이지(`tailscale.com/download/mac`)를 가리키고, 설치 버튼은 "Tailscale 다운로드"로 바뀌어 공식 페이지를 엽니다. |
| **로그인 시 자동 실행** | `~/Library/LaunchAgents/app.picklelink.desktop.plist` 에 `ProgramArguments`(`PickleLink` + `--hidden`)를 써서 다음 로그인부터 트레이에서 조용히 시작합니다(`openAsHidden` 은 macOS 13+ 에서 무시됨). Windows 레지스트리 방식과 같은 규칙으로 파일을 다시 읽어 실제 등록 여부를 확인합니다. |
| **자동 업데이트 안전 처리** | 미서명 macOS 빌드는 Squirrel.Mac 코드 서명 제한으로 자동 업데이트를 쓸 수 없어, 앱이 오류로 죽지 않고 "Releases에서 새 `.dmg`를 내려받아 바꿔 주세요" 안내만 표시합니다. |
| **macOS 권한 안내** | 화면 기록 권한 상태(`systemPreferences.getMediaAccessStatus('screen')`)를 읽어 시스템 설정 → 개인정보 보호 및 보안 → 화면 기록에서 허용하도록 안내합니다. 원격 마우스·키보드 조작은 전처럼 Windows 전용이며 macOS에서는 크래시 없이 미지원으로 표시됩니다. |

테스트는 268 → **280개**로 늘었습니다(`tests/macos.test.ts` 추가).

---

## v0.2.6 에서 달라진 것

보안 리뷰(디스콰이엇 댓글)에서 지적받은 네 가지와, "컴퓨터를 켜면 Tailscale이 늦게 올라와 자동 시작이 안 되던" 문제를 고쳤습니다.

| 항목 | 내용 |
| --- | --- |
| **symlink TOCTOU 차단** | realpath로 검사한 경로를 그대로 열면 검사와 open 사이에 링크를 바꿔치기해 허용 폴더 밖 파일을 열 수 있었습니다. 이제 `O_NOFOLLOW`로 열고(가능한 플랫폼), **연 뒤에** 최종 경로를 다시 확인하고, fd의 실제 파일(dev·ino)이 경로의 파일과 같은지까지 비교합니다. 검사 중에 바뀐 것이 확인되면 내용을 읽기 전에 403으로 거부합니다(읽기·원본 스트리밍·쓰기 모두). 쓰기는 `wx`(O_CREAT\|O_EXCL)로 임시 파일을 만들고 rename 직전에 상위 폴더를 다시 확인합니다. |
| **Windows 경로 별칭 정규화** | `\\\\?\\C:`, `\\\\.\\C:` 같은 네임스페이스·장치 경로는 OS가 `..` 해석을 건너뛰어 문자열 검사를 우회합니다. 이제 이런 입력은 400으로 거부하고, 비교는 접두사 제거·구분자 통일·대소문자 무시·끝 점/공백 제거 뒤에 합니다. 8.3 단축명(`ADMINI~1`)은 파일시스템 별칭이라 문자열로 풀 수 없으므로, 실제로 존재하는 경로는 `realpath`(Windows는 GetFinalPathNameByHandle)로 **긴 이름**을 얻어 비교합니다. 덕분에 긴 경로에서 realpath가 `\\\\?\\`를 붙여 돌려줘도 "허용 폴더 밖"으로 잘못 거부하지 않고, 민감 경로(.ssh·C:\\Windows 등) 검사도 별칭에 속지 않습니다. |
| **Host 헤더 검사 · 토큰은 헤더로만** | 토큰은 `Authorization: Bearer` 헤더로만 받습니다(`?token=` 쿼리는 401). 그리고 `Host`가 `127.0.0.1`·`localhost` 또는 **지금 쓰는 터널 주소**가 아니면 인증 전에 **421**로 거부합니다 — 악성 페이지가 도메인을 127.0.0.1로 해석시키는 DNS 리바인딩을 막습니다. 터널 주소는 연결 시 자동으로 허용 목록에 들어갑니다. |
| **127.0.0.1 고정 바인딩** | 로컬 API는 항상 루프백에만 띄웁니다. 설정·환경에서 `0.0.0.0` 같은 값이 들어와도 무시하고 `127.0.0.1`로 고정합니다(같은 와이파이에서 터널 없이 들어오는 길 차단). |
| **부팅 직후 Tailscale 대기 → 자동 시작** | PC를 처음 켜면 `tailscaled` 서비스가 늦게 올라와 상태 조회가 실패하거나 `NoState`가 됩니다. 이제 **최대 5분** 동안 1초→30초 백오프로 다시 확인하고, `Running`(로그인됨)이 되면 **앱 실행 시 터널 자동 시작** 설정에 따라 Funnel을 그때 자동으로 켭니다. 초반 60초는 `NoState`·`NeedsLogin`도 "서비스 기동 중"으로 보고 기다리며, 끝내 안 되면 몇 분 기다렸는지 한 줄로 알려줍니다(오류 팝업 없음). Funnel 명령이 서비스 준비 직후 잠깐 실패하면 5·15·30초로 몇 번 더 시도합니다. |

테스트는 219 → **268개**로 늘었습니다(`tests/path-hardening`·`safe-io`·`server-hardening`·`tailscale-boot` 추가).

---

## v0.2.5 에서 달라진 것

| 항목 | 내용 |
| --- | --- |
| **Tailscale 상태 자동 인식** | 앱을 켰을 때 Tailscale 에 이미 로그인되어 있는데도 "로그인 안 됨"으로 보이고 **상태 새로고침**을 눌러야만 맞던 문제를 고쳤습니다. 앱은 부팅 직후 서비스가 올라오는 동안(`Starting`·`tailscaled` 연결 실패) **0.6초→최대 8초 간격으로 결론이 날 때까지 다시 읽고**, `Running` 이 되면 새로고침 없이 바로 "로그인됨"으로 바뀝니다. 창을 다시 열 때·화면이 처음 상태를 읽을 때도 오래된 값이면 조용히 다시 확인합니다. 확인 중에는 "상태 확인 중"으로 표시해 미로그인으로 단정하지 않습니다. |
| **앱 실행 시 터널 자동 시작** | 설정 탭 → **시작 동작**에 **앱 실행 시 터널 자동 시작** 토글을 추가했습니다. 켜 두면 PickleLink 가 켜질 때 선택한 방식(빠른 임시 / Cloudflare 고정 / Tailscale Funnel)으로 **터널까지 자동으로** 열립니다. 켜는 순간에도 터널이 꺼져 있으면 한 번 함께 시작합니다. |
| **방식별 안전한 자동 시작** | `Tailscale Funnel` 은 앱 기동 직후 서비스가 준비되는 대로 자동 시작하고, 아직 로그인 전이면 오류 팝업 없이 **어떤 준비가 남았는지 한 줄로** 알려줍니다. `Cloudflare 고정` 은 토큰·고정 주소가 저장되어 있을 때만, `빠른 임시` 는 cloudflared 가 있으면 바로 시작합니다. 온보딩을 마치지 않았어도 동작합니다. |

---

## v0.2.4 에서 달라진 것

| 항목 | 내용 |
| --- | --- |
| **Tailscale 원클릭 설치** | Tailscale CLI 가 없으면 온보딩·대시보드(연결·설정 탭)에 **Tailscale 설치** 버튼이 뜹니다. 누르면 `winget install --id Tailscale.Tailscale -e --silent --accept-package-agreements --accept-source-agreements` 를 실행하고, 설치 중 진행률·마지막 로그 줄을 그 자리에 보여줍니다(권한 확인 창은 한 번 뜹니다). 끝나면 CLI 를 다시 찾아 상태를 자동으로 새로 읽습니다. winget 이 없거나 실패하면 `https://tailscale.com/download/windows` 로 안내합니다. |
| **Tailscale 원클릭 로그인** | 설치되어 있지만 로그인 전(`NeedsLogin`·`NoState`)이면 **Tailscale 로그인** 버튼이 뜹니다. 누르면 `tailscale up` 을 실행해 출력에서 `https://login.tailscale.com/...` 인증 주소를 파싱해 **브라우저를 바로 열어주고**, 같은 링크를 화면에도 보여줍니다(재클릭 가능). 로그인 후에는 상태를 2초 간격으로 다시 읽어 `Running` 이 되면 자동으로 **로그인 완료** 로 바뀌고 바로 Funnel 을 켤 수 있습니다. |
| **Funnel 활성화 링크** | Funnel 을 열 때 tailnet 에서 HTTPS·funnel 승인이 꺼져 있으면 Tailscale 이 알려주는 활성화 주소를 파싱해 **한 번의 클릭으로 열 수 있는 링크**로 보여줍니다. |
| **고정 주소 예시 정리** | 저장소의 예시·placeholder·주석·테스트에 있던 개인 도메인을 모두 중립적인 `https://pc.example.com` 으로 바꿨습니다(`tests/privacy.test.ts` 가 다시 들어오지 않게 검사합니다). |

---

## v0.2.3 에서 달라진 것

| 항목 | 내용 |
| --- | --- |
| **Cloudflare 고정 터널** | 보유 도메인과 터널 토큰을 저장해 `cloudflared tunnel --protocol http2 run --token …` 으로 실행합니다. 주소가 매번 바뀌지 않고, 연결이 확인되면 입력한 `https://…` 주소가 연결 정보에 그대로 들어갑니다. 토큰은 OS 암호화(Windows DPAPI / macOS Keychain)로만 저장하고 화면·로그에 평문을 남기지 않습니다. |
| **Tailscale Funnel** | PC의 `tailscale` CLI를 찾아 상태(`status --json`)를 확인하고 `tailscale funnel --bg http://127.0.0.1:<port>` 로 443 HTTPS Funnel을 엽니다. 연결 정보 주소는 `Self.DNSName` 에서 읽은 `https://<tailnet 주소>` 입니다. 미설치·미로그인·Funnel 미활성화면 그 자리에서 설치·활성화 안내를 보여줍니다. |
| **온보딩 건너뛰기** | 튜토리얼 오른쪽 위 **건너뛰기** 버튼. 지금 저장된 값(없으면 기본값) 그대로 온보딩을 끝내고 바로 대시보드로 갑니다. |
| **터널 방식 선택** | 온보딩의 터널 단계와 대시보드(연결·설정 탭)에서 **빠른 임시 / Cloudflare 고정 / Tailscale Funnel** 을 골라 바로 토큰·주소를 채우고 시작할 수 있습니다. 방식을 바꾸면 실행 중인 터널은 자동으로 내려갑니다. |
| **권한 설정 개방** | cloudflared 설치 전에도 허용 폴더·명령 실행 모드·화면 읽기를 정할 수 있습니다(Tailscale Funnel만 쓰는 경우 cloudflared가 필요 없음). |

---

## v0.2.2 에서 달라진 것

| 항목 | 내용 |
| --- | --- |
| **설치 직후 설정 창이 안 뜨던 문제** | 창을 로컬 서버 초기화보다 먼저 띄우고, `ready-to-show` 에서 앞으로 올립니다(가려짐·포커스 미획득 방지). 서버·오버레이 초기화가 실패해도 설정 화면은 그대로 뜹니다. 업데이트 직후 이전 프로세스가 아직 살아 있을 때 새 프로세스가 조용히 종료되던 문제도 단일 인스턴스 잠금 재시도로 막았습니다. |
| **Windows 시작 시 자동 실행** | 실제 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 값을 직접 쓰고 **다시 읽어 확인**합니다. 테스트 결과를 UI 에 주소까지 그대로 보여주고, 실패 사유도 표시합니다. 포터블판은 매번 바뀌는 임시 경로 대신 배포된 `.exe`(`PORTABLE_EXECUTABLE_FILE`)를 등록합니다. |
| **화면 조작 (원격 마우스·키보드)** | `/api/input/mouse`, `/api/input/keyboard` 추가. 이동·클릭·더블클릭·드래그·스크롤, 글자 입력(한글 포함)·단축키(`ctrl+c`, `alt+tab`, `win+r`). PNG 픽셀 좌표를 물리 화면 픽셀로 환산해 해상도·배율이 달라도 클릭이 어긋나지 않습니다. 외부 프로그램 없이 Windows 내장 PowerShell + `SendInput` 만 씁니다. **기본 꺼짐**이고 권한 탭에서 켜야 동작합니다. |

---

## v0.2.1 에서 달라진 것

| 항목 | 내용 |
| --- | --- |
| **터널 안정화 (핫픽스)** | cloudflared 기본 프로토콜을 `auto` 로 되돌렸습니다. `--protocol quic` 을 먼저 시도하도록 둔 경우에도, trycloudflare URL 이 먼저 찍힌 뒤 UDP 7844 연결 실패로 죽는 경우(시작 30초 안) 자동으로 `auto` 로 다시 시도합니다. 종료 오류 메시지에는 마지막 cloudflared 로그 줄이 함께 담깁니다. |
| **온보딩에서 터널까지** | 3단계(연결 전달)에 들어가면 cloudflared 가 준비된 경우 터널이 자동으로 켜지고, 실시간 상태와 `https://….trycloudflare.com` 주소가 그 자리에 표시됩니다. 주소가 담긴 프롬프트를 그대로 복사해 끝낼 수 있습니다. |
| **사이드바 탭 대시보드** | 한 화면에 카드를 몰아넣지 않고 **연결 / 권한·폴더 / 활동 로그 / 설정** 네 탭으로 나눴습니다. |
| **UI 정돈** | 이모지를 걷어내고 라인 아이콘과 텍스트 위주로 정리했습니다. |

---

## v0.2.0 에서 새로워진 것

| 항목 | 내용 |
| --- | --- |
| ⚡ **빨라진 명령 실행** | 매 요청마다 셸 프로세스를 새로 띄우지 않고 **상주 셸 세션(워커 2개)** 에서 실행합니다. Windows 에서 특히 큰 차이가 납니다. 타임아웃·크래시 시 세션을 죽이고 자동으로 새로 띄웁니다. |
| 📦 **바이너리 전송** | `/api/files/read-raw`, `/api/files/write-raw` 로 base64·JSON 없이 원본 바이트를 스트리밍합니다. 큰 이미지·영상·압축 파일이 훨씬 빠릅니다. (기존 `/api/files/read`·`/write` 도 그대로 동작) |
| 🌐 **터널 최적화** | cloudflared 를 `--protocol quic` 으로 먼저 붙이고, UDP 가 막히면 조용히 기본 프로토콜로 되돌아갑니다. HTTP keep-alive 도 길게 잡습니다. |
| 👀 **화면 읽기** | 피클이 `/api/screen` 으로 현재 모니터(또는 지정한 창)를 PNG 로 받아 봅니다. **기본은 꺼짐**이고, 앱에서 켜야만 동작합니다(꺼져 있으면 403). |
| 🚀 **4단계 온보딩** | 환영 → 설치·권한 → 연결 프롬프트 전달 → 대시보드. 처음 한 번만 보면 다음 실행부터는 바로 대시보드입니다. |
| 🫧 **물방울 알림** | 피클이 백그라운드 작업을 시작하면 모니터 위에서 물방울처럼 알약이 떨어져 내려왔다가 약 2.5초 뒤 위로 스르륵 사라집니다. 클릭을 가로채지 않는 별도 투명 창입니다. |
| 🖥️ **시각적 대시보드** | 연결 펄스 링, 업타임·권한 배지, 실시간 작업 타임라인. 창을 닫아도 트레이에서 계속 실행되며 **Windows 시작 시 자동 실행** 토글이 있습니다. |
| 🔄 **자동 업데이트** | `electron-updater` 로 GitHub Release 의 새 버전을 감지하고, 대시보드에서 원클릭으로 내려받아 재시작·설치합니다. |

---

## 왜 필요한가

피클은 클라우드에서 돌아갑니다. 그래서 내 PC의 파일을 직접 볼 수 없습니다.
PickleLink는 그 사이를 잇는 **다리**입니다.

```
[피클 (클라우드)]  --HTTPS-->  [trycloudflare.com]  --QUIC/HTTP2 터널-->  [PickleLink (내 PC)]  -->  허용 폴더 · 셸 · 화면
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
| 로컬 브리지 API | `/health`, `/api/info`, `/api/files/list·read·read-raw·write·write-raw·search`, `/api/exec`, `/api/screen`, `/api/screen/windows`, `/api/input/mouse·keyboard·displays` |
| 상주 셸 워커 | 명령을 상주 세션에서 실행(기본). `persistentShell` 을 끄면 예전처럼 매번 새 프로세스 |
| Cloudflare Quick Tunnel | cloudflared 자동 탐색, 없으면 앱에서 **원클릭 다운로드**, `auto` 기본(HTTP2/QUIC) · 실패 시 자동 폴백, 시작/중지 |
| 고정 터널 | **Cloudflare Named Tunnel**(터널 토큰 + 보유 도메인, `--protocol http2` 옵션) 과 **Tailscale Funnel**(PC의 tailscale CLI · tailnet DNSName) — 주소가 바뀌지 않습니다 |
| Tailscale 원클릭 | CLI 가 없으면 **winget 원클릭 설치**(진행률 표시), 로그인 전이면 **`tailscale up` 원클릭 로그인**(인증 URL 을 파싱해 브라우저 자동 열기) — 준비되면 바로 Funnel 시작 |
| 화면 읽기 | `desktopCapturer` 로 모니터/창을 PNG 캡처. **기본 꺼짐**, 403 응답으로 차단 |
| 화면 조작 | 원격 마우스·키보드(`SendInput`) — 이동·클릭·드래그·스크롤·글자 입력·단축키. **기본 꺼짐**(Windows 전용), 입력 내용은 로그에 남기지 않음 |
| 4단계 온보딩 | 환영 → 설치·권한(폴더·명령 모드·화면 읽기) → 연결 전달(터널 방식 선택·시작·HTTPS 주소·프롬프트 복사) → 대시보드. 오른쪽 위 **건너뛰기**로 바로 시작 가능 |
| 물방울 알림 | 작업 시작 시 모니터 상단 중앙에 투명·alwaysOnTop·click-through 알약이 내려왔다 올라감 |
| 시스템 트레이 | 창을 닫아도 상주. 열기 / 연결 정보 복사 / 터널 시작·중지 / 화면 읽기·조작 토글 / 자동 실행 / 긴급 차단 / 완전 종료 |
| 시작 시 자동 실행 | Windows `HKCU\...\Run` 등록(`"…\PickleLink.exe" --hidden`) — 로그인하면 트레이에서 조용히 시작. 포터블판은 배포된 `.exe` 경로를 등록 |
| 앱 실행 시 터널 자동 시작 | 설정 탭의 토글. 켜 두면 앱이 켜질 때 선택한 방식으로 터널까지 자동으로 엽니다(트레이 메뉴에서도 토글). Tailscale Funnel 은 서비스가 준비되는 대로 시작 |
| 허용 폴더 관리 | 폴더 추가/삭제 UI. **그 밖의 경로는 전부 403** |
| 명령 실행 3단계 | 꺼짐(기본) / 매번 승인(창에서 직접 승인) / 허용 폴더 자동 실행 |
| 실시간 타임라인 | 모든 요청의 시각·메서드·경로·상태·응답 시간 |
| 자동 업데이트 | GitHub Release 기반 `electron-updater` (설치판은 원클릭, 포터블은 릴리즈 안내) |
| 긴급 차단 | 터널 즉시 종료 + 토큰 무효화 (한 번의 클릭) |

---

## 보안 모델

PickleLink는 "편의를 위해 PC를 열어주는 앱"이 아니라, **열어준 만큼만** 동작하도록 설계했습니다.

- **Bearer 토큰 인증**: 256비트 랜덤 토큰(`pk_…`). 디스크에는 SHA-256 해시와 OS 암호화(Windows DPAPI / macOS Keychain)된 암호문만 저장하고, 평문은 메모리에만 둡니다. 앱에서 토큰 재발급·폐기 가능.
- **터널 토큰 보호**: Cloudflare 고정 터널의 터널 토큰도 OS 암호화 암호문만 저장합니다. 화면에는 앞 4·뒤 4글자만 보이고, cloudflared 로그·오류 메시지에서는 평문을 마스킹합니다.
- **경로 화이트리스트**: 허용 폴더 밖 경로, `..` 탈출, URL 인코딩(`%2e%2e`) 및 이중 인코딩 우회, 심볼릭 링크 탈출(`realpath` 기준)을 모두 거부합니다. Windows/macOS는 대소문자까지 정규화해 비교하고, Windows의 `\\?\C:`·`\\.\C:` 같은 장치·네임스페이스 경로는 입력 단계에서 거부합니다.
- **검사 후 바꿔치기(TOCTOU) 방지**: 검사한 경로를 그대로 열지 않고 `O_NOFOLLOW`로 열고, 연 뒤에 최종 경로와 파일 동일성(dev·ino)을 다시 확인합니다. 바뀐 것이 확인되면 내용을 읽기 전에 거부합니다. 쓰기는 `wx`로 임시 파일을 만들고 rename 직전에 상위 폴더를 다시 확인합니다.
- **토큰은 헤더로만 · Host 검사**: `Authorization: Bearer` 헤더만 인정합니다(쿼리 금지). `Host`가 루프백이나 현재 터널 주소가 아니면 421로 거부해 DNS 리바인딩을 막습니다.
- **민감 경로 기본 차단**: `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.azure`, `.npmrc`, `.pypirc`, `.netrc`, SSH 개인키, 브라우저 쿠키·비밀번호(`Login Data`, `Cookies`, `Web Data`, `Local State`, `key4.db`), `C:\Windows`·`System32`, macOS `Keychains`, POSIX `/etc`·`/root`·`/proc`·`/sys` 등.
- **화면 읽기 기본 OFF**: 켜지 않으면 `/api/screen` 은 `403 screen_disabled`. 켜고 끄는 즉시 반영되고 트레이에서도 토글됩니다. Windows 잠금 화면·절전 상태는 OS가 검은 화면만 주므로 캡처되지 않습니다.
- **화면 조작 기본 OFF**: 켜지 않으면 `/api/input/*` 은 `403 input_disabled`. 토큰이 있어도 앱에서 허용해야만 마우스·키보드가 움직입니다. 키보드로 입력한 글자 내용은 로그·알림에 남기지 않고 길이만 기록합니다. 껐다 켜면 상주 PowerShell 도우미도 내려놓습니다.
- **명령 실행 기본 OFF**: 켜더라도 작업 폴더는 허용 폴더 안이어야 하고, 타임아웃(기본 30초)·출력 크기 제한(1MB)이 걸립니다. "매번 승인" 모드에서는 앱 창에서 사람이 승인해야 실행됩니다. 상주 셸 세션도 같은 규칙을 그대로 따릅니다.
- **CORS 없음 + 토큰 필수**: 브라우저 페이지가 몰래 호출해도 응답을 읽을 수 없습니다.
- **감사 로그**: 모든 요청이 앱 타임라인에 남습니다.

> ⚠️ Quick Tunnel(`trycloudflare.com`) 주소는 터널을 켤 때마다 바뀌고, URL을 아는 사람은 토큰 없이는 아무것도 못 합니다. 고정 터널의 토큰·주소도 같은 비밀에 준해 다루고, 터널 토큰은 OS 암호화로만 저장됩니다. 토큰이 유출된 것 같으면 **긴급 차단** 후 재발급하세요.

---

## 설치 (Windows)

1. [Releases](https://github.com/yhs0719yhs/pickle-link/releases) 에서 내려받습니다.
   - `PickleLink-Setup-<버전>.exe` — 설치판 (시작 메뉴·바탕화면 바로가기, **자동 업데이트 지원**)
   - `PickleLink-Portable-<버전>.exe` — 설치 없이 실행하는 포터블판 (자동 업데이트는 지원하지 않습니다)
2. 실행하면 **4단계 온보딩**이 시작됩니다.
3. SmartScreen 경고가 뜨면 "추가 정보 → 실행"을 선택하세요. (코드 서명 인증서가 없는 개인 빌드입니다.)

Linux는 소스에서 빌드할 수 있습니다(아래 참고). Windows용 cloudflared는 앱이 공식 릴리즈에서 자동으로 내려받습니다.

---

## 설치 (macOS · 미서명 빌드)

1. [Releases](https://github.com/yhs0719yhs/pickle-link/releases) 에서 내려받습니다.
   - Apple Silicon(M1 이상): `PickleLink-<버전>-arm64.dmg` (또는 `-arm64.zip`)
   - Intel Mac: `PickleLink-<버전>-x64.dmg` (또는 `-x64.zip`)
2. `.dmg` 를 열고 `PickleLink` 를 `Applications` 폴더로 끌어다 넣습니다.
3. 이 빌드는 **미서명**(Developer ID 서명·공증 없이 ad-hoc 서명만)이라 첫 실행 때 Gatekeeper 가 "개발자를 확인할 수 없음"으로 막습니다. 아래 둘 중 하나로 엽니다.
   - 터미널: `xattr -cr /Applications/PickleLink.app` 실행 후 앱 열기
   - 또는 `시스템 설정 → 개인정보 보호 및 보안` 아래 차단된 PickleLink 항목의 **확인 없이 열기** → 다시 실행
4. **권한**
   - **화면 기록**: 화면 읽기를 쓰려면 `시스템 설정 → 개인정보 보호 및 보안 → 화면 기록` 에서 PickleLink 를 켜고 앱을 다시 켭니다.
   - **접근성(손쉬운 사용)**: 원격 마우스·키보드 조작은 Windows 전용이라 macOS 에서는 필요하지 않습니다.
5. **Tailscale Funnel** 은 Tailscale 공식 macOS 앱(또는 `brew install --cask tailscale`)을 설치하면 앱 번들 안의 CLI(`/Applications/Tailscale.app/Contents/MacOS/Tailscale`)를 자동으로 찾습니다. Homebrew CLI(`/opt/homebrew/bin/tailscale` 등)도 지원합니다.
6. **로그인 시 자동 실행** 을 켜면 `~/Library/LaunchAgents/app.picklelink.desktop.plist` 에 등록되고 다음 로그인부터 창 없이(트레이) 시작합니다.
7. 미서명 macOS 빌드는 자동 업데이트를 쓸 수 없어 대시보드에 **수동 다운로드 안내**만 표시됩니다. 새 버전은 Releases 에서 `.dmg` 를 내려받아 `Applications` 의 `PickleLink.app` 을 바꿔 주세요.

---

## 사용법

### 1) 온보딩 (첫 실행)

1. **환영합니다** — `시작하기`
2. **설치 & 권한** — cloudflared 상태 확인/원클릭 설치 → (선택) **Tailscale 설치·로그인** 원클릭 버튼 → 허용 폴더 추가, 명령 실행 모드(`꺼짐 / 매번 승인 / 자동`), 화면 읽기 토글 + 캡처 테스트
3. **연결 전달** — 터널 방식을 고르고(빠른 임시 / Cloudflare 고정 / Tailscale Funnel) 터널을 켭니다. 피클에게 넘겨줄 프롬프트가 그대로 뜨면 `프롬프트 복사` → 피클 채팅에 붙여넣기 → `끝내기`. (오른쪽 위 `건너뛰기`로 지금 값 그대로 시작할 수도 있습니다.)
4. **대시보드** — 이후 실행부터는 바로 대시보드로 들어옵니다. (설정 카드에서 "온보딩 처음부터 다시 보기" 가능)

### 2) 평소

- **연결 탭**에서 터널 방식을 고릅니다. 빠른 임시는 클릭 한 번, Cloudflare 고정은 토큰·주소를 저장한 뒤, Tailscale Funnel은 **Tailscale 설치 → 로그인** 버튼을 누른 뒤 시작합니다.
- **터널 시작** → 주소가 뜹니다. 빠른 임시는 `https://….trycloudflare.com`, 고정 터널은 저장한 `https://…` 주소입니다. (cloudflared가 없으면 `cloudflared 원클릭 설치`)
- **"피클에게 보낼 연결 정보 복사"** → 프롬프트를 피클 채팅에 붙여넣기
- 매번 켜기 귀찮다면 **설정 탭 → 시작 동작 → 앱 실행 시 터널 자동 시작**을 켜세요. 다음부터는 앱만 켜도 선택한 방식으로 터널이 함께 열립니다(Windows 시작 시 자동 실행과 같이 켜면 로그인만 하면 연결까지 끝납니다).
- 피클이 작업을 시작하면 화면 위로 **물방울 알림**이 내려옵니다.
- 끝나면 터널 중지 또는 **긴급 차단**.

복사되는 프롬프트는 이런 모양입니다.

```
PickleLink 연결 정보
기기: DESKTOP-DEMO
주소(HTTPS): https://tidy-lamp-mint-brave.trycloudflare.com
토큰: pk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
허용 폴더:
  1. C:\Users\me\Documents
명령 실행: 매번 승인
화면 읽기: 꺼짐

사용법 (Bearer 인증):
  curl -H "Authorization: Bearer <토큰>" https://…/api/info
  ...
```

---

## API

모든 `/api/*` 요청에는 `Authorization: Bearer <토큰>` 헤더가 필요합니다. `/health`만 인증이 없습니다.

| Method | Path | 설명 |
| --- | --- | --- |
| GET | `/health` | 상태 확인 (인증 불필요, 업타임 포함) |
| GET | `/api/help` | API 안내(JSON) |
| GET | `/api/info` | 기기 이름, OS, 허용 폴더, 명령 실행 모드, **화면 읽기 상태** |
| GET | `/api/files/list?path=` | 폴더 항목 목록 (`root=` 로 허용 폴더 id 지정 가능) |
| GET | `/api/files/read?path=&encoding=utf8\|base64&maxBytes=` | 파일 읽기 (JSON) |
| GET | `/api/files/read-raw?path=&maxBytes=` | **파일 원본 바이트 스트림** (`Content-Type` 자동, 큰 파일용) |
| POST | `/api/files/write` | `{ "path": "...", "content": "...", "encoding": "utf8\|base64" }` |
| POST | `/api/files/write-raw?path=&createParents=0` | **요청 본문을 그대로 파일로 저장** (바이너리) |
| GET | `/api/files/search?q=&path=&mode=name\|content\|both` | 이름/내용 검색 |
| POST | `/api/exec` | `{ "command": "...", "cwd": "...", "timeoutMs": 30000 }` — 상주 셸 세션에서 실행 |
| GET | `/api/screen?display=&window=&maxWidth=&format=json` | 화면/창 **PNG 캡처** (화면 읽기 허용 시) |
| GET | `/api/screen/windows` | 캡처 가능한 화면·창 목록 |
| POST | `/api/input/mouse` | `{ "action": "move\|click\|doubleClick\|down\|up\|drag\|scroll", "x": 640, "y": 360, "imageWidth": 1280, "imageHeight": 720, "button": "left\|right\|middle" }` (화면 조작 허용 시) |
| POST | `/api/input/keyboard` | `{ "action": "type", "text": "안녕" }` · `{ "action": "press", "keys": "enter" }` · `{ "action": "hotkey", "keys": "ctrl+s" }` |
| GET | `/api/input/displays` | 모니터별 DIP·물리 픽셀 크기와 배율 (좌표 환산용) |

```bash
TOKEN=pk_...
BASE=https://your-name.trycloudflare.com

curl -s $BASE/health
curl -s -H "Authorization: Bearer $TOKEN" $BASE/api/info
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/files/list?path=/home/me/Documents"
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/files/read?path=/home/me/Documents/todo.md"

# 큰 파일은 원본 그대로 (base64 없음)
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/files/read-raw?path=/home/me/Pictures/shot.png" -o shot.png
curl -s -H "Authorization: Bearer $TOKEN" --data-binary @shot.png \
  "$BASE/api/files/write-raw?path=/home/me/Pictures/copy.png"

curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"git status"}' $BASE/api/exec

# 화면 읽기(앱에서 켠 경우)
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/screen" -o screen.png

# 화면 조작(앱에서 켠 경우) — 방금 받은 PNG 의 픽셀 좌표를 그대로 보냅니다
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"click","x":640,"y":360,"imageWidth":1280,"imageHeight":720}' \
  $BASE/api/input/mouse

curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"hotkey","keys":"ctrl+s"}' $BASE/api/input/keyboard
```

응답 상태 코드: `200/201` 성공, `400` 잘못된 요청, `401` 토큰 없음/틀림, `403` 허용 폴더 밖·민감 경로·명령 꺼짐·화면 읽기/조작 꺼짐, `404` 없음, `409` 허용 폴더 없음, `413` 본문/명령이 너무 큼, `422` 명령 실패, `503` 이 환경에서 화면 캡처·조작 불가, `504` 입력 시간 초과.

---

## 개발

```bash
npm install
npm run dev        # Vite 개발 서버 + Electron
npm run typecheck  # tsc --noEmit
npm test           # Vitest (경로 탈출·토큰·API·상주 셸 세션·바이너리·화면 읽기·터널 3방식·Tailscale 원클릭 194개)
npm run build      # dist/main, dist/preload, dist/renderer(index + overlay)
npm run dist:win   # Windows NSIS + Portable (.exe)
npm run dist:linux # Linux AppImage
```

### 구조

```
src/
  main/                 Electron 메인 프로세스
    bridge/server.ts    로컬 브리지 API (Node http, 의존성 없음)
    bridge/exec.ts      명령 실행 (타임아웃·출력 제한, 한 번짜리 실행기)
    bridge/shell-worker.ts 상주 셸 세션·워커 풀 (속도 개선, 자동 복구)
    capture.ts          desktopCapturer 화면/창 캡처
    input/              원격 마우스·키보드 (키 매핑 · 좌표 환산 · PowerShell SendInput 호스트)
    launch.ts           실행 인자(--hidden/--show) 판단
    autolaunch.ts       Windows 시작 프로그램 등록·확인 (HKCU Run)
    overlay.ts          다이나믹 아일랜드 "물방울" 오버레이 창
    updater.ts          electron-updater (GitHub Release) 자동 업데이트
    security/token.ts   토큰 생성·해시·상수시간 비교
    security/paths.ts   경로 화이트리스트·심볼릭 링크 방어
    security/win-path.ts Windows 경로 별칭(`\\\\?\\`·대소문자·끝 점/공백) 정규화
    security/sensitive.ts 민감 경로 정책
    security/host.ts    Host 헤더 검사(DNS 리바인딩 방지)
    security/safe-io.ts 열기 후 재확인(TOCTOU)·안전한 쓰기(wx)
    cloudflared.ts      바이너리 탐색·다운로드·Quick Tunnel (auto 기본 · 자동 폴백)
    tunnel-modes.ts     터널 방식 검증·인자 생성·토큰 마스킹·Tailscale 상태 파싱 (순수 함수)
    named-tunnel.ts     Cloudflare Named Tunnel 실행 (토큰 로그 비노출)
    tailscale.ts        Tailscale CLI 탐색·Funnel 열기/내리기·Funnel 활성화 URL 파싱
    tailscale-watch.ts  부팅 직후 Tailscale 상태 재조회 (5분 백오프 대기·준비되면 ready)
    tailscale-setup.ts  Tailscale 원클릭 설치(winget)·로그인(tailscale up) 실행기·완료 폴링
    tunnel-autostart.ts 앱 실행 시 터널 자동 시작 판단 (방식별 준비물 확인·건너뛴 이유 안내·재시도)
    config.ts           설정 저장 (0600)
  preload/              contextBridge API (index, overlay)
  renderer/             React + Tailwind UI (온보딩 · 대시보드 · 오버레이)
  shared/types.ts       공용 타입
  shared/tailscale.ts   Tailscale 설치·로그인 순수 함수 (단계 판별·인증 URL 파싱·winget 인자)
tests/                  Vitest
.github/workflows/      Windows 릴리즈 자동 빌드
```

### 릴리즈

```bash
npm version 0.2.7 --no-git-tag-version   # package.json 버전
git tag v0.2.7 && git push origin main v0.2.7
```

태그를 푸시하면 GitHub Actions가 `ubuntu-latest`에서 타입체크·테스트·빌드를 검증하고, `windows-latest`에서 NSIS 설치판과 포터블 `.exe`, `latest.yml`(자동 업데이트 메타데이터)을, `macos-latest`에서 미서명 macOS `.dmg`·`.zip`(arm64·x64)과 `latest-mac.yml`을 만들어 Release에 업로드합니다. 이미 설치한 Windows 앱은 다음 실행 때 새 버전을 감지합니다.

로컬 macOS 에서는 `npm run dist:mac` 으로 같은 미서명 빌드를 만들 수 있습니다(`CSC_IDENTITY_AUTO_DISCOVERY=false`).

---

## 알려진 제약

- Quick Tunnel은 임시 주소입니다. 주소가 고정되길 원하면 **Cloudflare 고정 터널**(보유 도메인 + 터널 토큰) 또는 **Tailscale Funnel**(tailnet 주소)을 쓰세요. 둘 다 PC가 켜져 있고 PickleLink가 실행 중일 때만 연결됩니다.
- PC가 켜져 있고 PickleLink가 실행 중일 때만 연결됩니다.
- 서버는 `127.0.0.1`에만 바인딩되므로 LAN의 다른 기기에서는 직접 접근할 수 없습니다.
- 화면 읽기는 Windows 잠금 화면(`Win+L`)·절전 상태에서 캡처되지 않습니다. macOS는 시스템 설정의 "화면 기록" 권한이 필요합니다.
- macOS 빌드는 미서명(ad-hoc 서명만)이라 첫 실행 때 Gatekeeper 경고가 뜨며(위 `xattr -cr` 안내 참고), 자동 업데이트를 지원하지 않아 새 버전을 Releases 에서 직접 내려받아야 합니다.
- 화면 조작(원격 마우스·키보드)은 Windows에서만 동작합니다. macOS·Linux 에서는 미지원으로 표시됩니다. 관리자 권한으로 실행 중인 창에는 일반 권한 앱이 입력을 넣을 수 없고(UIPI), 잠금 화면에서는 동작하지 않습니다.
- 포터블 실행판은 자동 업데이트 대상이 아닙니다(설치판 사용 권장).
- 상주 셸 세션은 5분간 명령이 없으면 스스로 정리되고, 다음 요청 때 다시 만들어집니다.
- 명령 실행은 셸을 통해 이뤄집니다. "자동 실행" 모드는 신뢰하는 작업에만 잠시 사용하세요.

## 라이선스

MIT © 2026 윤현서
