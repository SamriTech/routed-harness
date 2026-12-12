#!/usr/bin/env bash
set -euo pipefail
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

CONFIG="${1:?Usage: $0 <A|B|Best> [task_list_file]}"
TASK_FILE="${2:-HELDOUT.md}"
DATASET_DIR=".tmp-test/heldout-dataset"

set -a; [ -f .env ] && source .env; set +a

mkdir -p "$DATASET_DIR"
while IFS= read -r task_id || [ -n "$task_id" ]; do
  task_id="$(echo "$task_id" | tr -d '\r' | xargs)"
  [ -z "$task_id" ] && continue
  slug="${task_id#*/}"
  if [ ! -d "$DATASET_DIR/$slug" ]; then
    echo "Downloading $task_id..."
    (cd "$DATASET_DIR" && harbor download "$task_id")
  fi
done < "$TASK_FILE"

rm -rf "runs/$CONFIG"

case "$CONFIG" in
  A)
    harbor run       -p "$DATASET_DIR"       --job-name "A"       --jobs-dir runs       --n-concurrent 2       --agent pi       --model "google/gemini-3-flash-preview"       --skip-credential-checks       --ak "version=0.74.2"       --ak "max_turns=6"       --ae "GEMINI_API_KEY=${GEMINI_API_KEY_2:-$GEMINI_API_KEY}"
    ;;
  B)
    harbor run       -p "$DATASET_DIR"       --job-name "B"       --jobs-dir runs       --n-concurrent 2       --agent pi       --model "openrouter/nvidia/nemotron-3.5-super-vl:free"       --skip-credential-checks       --ak "version=0.74.2"       --ak "max_turns=6"       --ae "OPENROUTER_API_KEY=$OPENROUTER_API_KEY"
    ;;
  Best)
    PLUGIN_HOST_PATH="$(cygpath -m "$(pwd)/plugin" 2>/dev/null || echo "$(pwd)/plugin")"
    MOUNTS_JSON="[{\"type\":\"bind\",\"source\":\"${PLUGIN_HOST_PATH}\",\"target\":\"/root/.pi/agent/extensions/pi-copperline-router\",\"read_only\":true}]"
    harbor run       -p "$DATASET_DIR"       --job-name "Best"       --jobs-dir runs       --n-concurrent 2       --agent pi       --model "copperline-router/auto"       --skip-credential-checks       --ak "version=0.74.2"       --ak "max_turns=6"       --ae "GEMINI_API_KEY=$GEMINI_API_KEY"       --ae "GEMINI_API_KEY_2=${GEMINI_API_KEY_2:-}"       --ae "OPENROUTER_API_KEY=$OPENROUTER_API_KEY"       --ae "COPPERLINE_ENGINE=heuristic-v1"       --ae "COPPERLINE_ROUTING=on"       --mounts "$MOUNTS_JSON"
    ;;
  *)
    echo "Unknown config: $CONFIG (expected A, B, or Best)" >&2
    exit 1
    ;;
esac
