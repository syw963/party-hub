#!/bin/bash
# 더블클릭하면 허브와 게임들이 같이 켜져요. (터미널에서: node hub.js)
# 허브 폴더 옆에 kart-party · Paintball-party · fence-party · bump-party · cave-party · tail-party · hide-party 폴더가 있으면 그걸 쓰고(git으로 받은 폴더면 최신으로 맞춤), 없으면 GitHub에서 받아 와요.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js가 설치되어 있지 않아요."
  echo "  https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
  echo ""
  read -n 1 -s -r -p "  아무 키나 누르면 닫혀요"
  exit 1
fi
# 허브도 켤 때마다 최신으로 맞춤 (이 파일도 바뀌었을 수 있으니, 받은 뒤 새것으로 다시 시작)
if [ -z "$HUB_PULLED" ] && [ -d .git ] && command -v git >/dev/null 2>&1; then
  git pull --ff-only -q 2>/dev/null || echo "  (허브를 최신으로 맞추지 못했어요 — 있는 그대로 켜요)"
  export HUB_PULLED=1; exec bash "./$(basename "$0")"
fi
ROOT="$(cd .. && pwd)"
prep() { # 폴더 이름 패턴, 새로 받을 때 이름, 저장소 주소
  local dir
  dir="$(ls -d "$ROOT"/$1 2>/dev/null | head -1)"
  if [ -z "$dir" ]; then
    if command -v git >/dev/null 2>&1; then
      echo "  $2 폴더가 없어서 GitHub에서 받아요..."
      git clone -q "$3" "$ROOT/$2" && dir="$ROOT/$2"
    else
      echo "  ! $2 폴더가 없어요. 허브 폴더 옆에 두세요."
    fi
  elif [ -d "$dir/.git" ] && command -v git >/dev/null 2>&1; then
    (cd "$dir" && git pull --ff-only -q 2>/dev/null) || echo "  ($(basename "$dir")을 최신으로 맞추지 못했어요 — 있는 그대로 켜요)"
  fi
  # (처음이거나, 게임이 새 부품을 쓰게 바뀌었으면 설치)
  if [ -n "$dir" ] && { [ ! -d "$dir/node_modules" ] || [ "$dir/package-lock.json" -nt "$dir/node_modules/.package-lock.json" ]; }; then
    echo "  $(basename "$dir")에 필요한 파일을 설치하는 중이에요..."
    (cd "$dir" && npm install --omit=dev) || echo "  ! $(basename "$dir") 설치 실패"
  fi
}
prep "[Kk]art-party*" kart-party https://github.com/syw963/kart-party.git
prep "[Pp]aintball-party*" Paintball-party https://github.com/howardpower000-ux/Paintball-party.git
prep "[Ff]ence-party*" fence-party https://github.com/syw963/fence-party.git
prep "[Bb]ump-party*" bump-party https://github.com/syw963/bump-party.git
prep "[Cc]ave-party*" cave-party https://github.com/syw963/cave-party.git
prep "[Tt]ail-party*" tail-party https://github.com/syw963/tail-party.git
prep "[Hh]ide-party*" hide-party https://github.com/syw963/hide-party.git
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "  허브에 필요한 파일을 설치하는 중이에요..."
  npm install --omit=dev || [ -d node_modules/ws ] || exit 1
fi
node hub.js
