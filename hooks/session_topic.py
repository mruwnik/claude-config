#!/usr/bin/env python3
"""Keep the session title as "<project> · <topic>".

Stop: spawn a detached worker that asks Haiku for a fresh topic when one is due.
UserPromptSubmit: apply the latest topic (Stop hooks can't set sessionTitle).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

CHILD_ENV = "SESSION_TOPIC_CHILD"
TOPICS = Path.home() / ".claude" / "session-topics"
EVERY = 4
RECENT = 12
PROMPT_CHARS = 400
MAX_WORDS = 8
MODEL_TIMEOUT = 90

SYSTEM_PROMPT = (
    "You label chat sessions between a user and a coding assistant. Given the user's recent messages, "
    "reply with a 2-6 word topic for what the session is about now. If a current topic is given and "
    "still fits, repeat it. Reply with the topic only: no quotes, labels or trailing punctuation."
)


def human_prompts(transcript: Path) -> list[str]:
    prompts = []
    with transcript.open() as lines:
        for line in lines:
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue  # last line may be mid-write
            if entry.get("type") != "user" or (entry.get("origin") or {}).get("kind") != "human":
                continue
            content = entry["message"]["content"]
            if isinstance(content, list):
                content = " ".join(part["text"] for part in content if part.get("type") == "text")
            prompts.append(content.strip()[:PROMPT_CHARS])
    return prompts


def is_due(count: int, state: dict) -> bool:
    last = state.get("prompts", 0)
    if state.get("topic") is None:
        return count > last
    return count - last >= EVERY


def clean_topic(raw: str) -> str | None:
    line = next((l for l in raw.splitlines() if l.strip()), "")
    line = re.sub(r"^\W*topic\W*:\W*", "", line, flags=re.I)
    line = line.strip(" \t\"'`*_.")
    return " ".join(line.split()[:MAX_WORDS]) or None


def ask_model(prompts: list[str], topic: str | None) -> str | None:
    listing = "\n".join(f"- {p}" for p in prompts)
    message = f"Current topic: {topic or 'none'}\n\nRecent user messages, oldest first:\n{listing}"
    # --safe-mode skips user hooks/plugins, so this child can't fire choose_name, notify-on-stop or us.
    command = [
        "claude", "-p", "--model", "haiku", "--safe-mode", "--strict-mcp-config", "--no-session-persistence",
        "--tools", "", "--system-prompt", SYSTEM_PROMPT, "--", message,
    ]
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=MODEL_TIMEOUT, stdin=subprocess.DEVNULL,
            cwd=tempfile.gettempdir(), env={**os.environ, CHILD_ENV: "1"},
        )
    except subprocess.TimeoutExpired:
        return None
    return result.stdout if result.returncode == 0 else None


def read_state(session_id: str) -> dict:
    try:
        return json.loads((TOPICS / f"{session_id}.json").read_text())
    except FileNotFoundError:
        return {}


def write_state(session_id: str, state: dict) -> None:
    TOPICS.mkdir(parents=True, exist_ok=True)
    tmp = TOPICS / f"{session_id}.json.{os.getpid()}"
    tmp.write_text(json.dumps(state))
    os.replace(tmp, TOPICS / f"{session_id}.json")


def refresh(session_id: str, transcript: Path) -> None:
    prompts = human_prompts(transcript)
    state = read_state(session_id)
    if not is_due(len(prompts), state):
        return
    # Claim this prompt count first so the next Stop doesn't start a second call.
    write_state(session_id, {**state, "prompts": len(prompts)})
    topic = clean_topic(ask_model(prompts[-RECENT:], state.get("topic")) or "")
    write_state(session_id, {**state, "prompts": len(prompts), **({"topic": topic} if topic else {})})


def on_stop(hook_input: dict) -> None:
    if os.environ.get("SESSION_TOPIC_NO_WORKER"):
        return
    restore_peer_name(hook_input["session_id"], delay=0)
    subprocess.Popen(
        [sys.executable, __file__, "--refresh", hook_input["session_id"], hook_input["transcript_path"]],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )


def on_prompt_submit(hook_input: dict) -> None:
    session_id = hook_input["session_id"]
    topic = read_state(session_id).get("topic")
    if not topic:
        return
    project = os.path.basename(os.environ.get("CLAUDE_PROJECT_DIR") or hook_input["cwd"])
    title = f"{project} · {topic}"
    applied = TOPICS / f"{session_id}.applied"
    if applied.exists() and applied.read_text() == title:
        return
    applied.write_text(title)
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "sessionTitle": title}}))
    restore_peer_name(session_id, delay=2)


def restore_peer_name(session_id: str, delay: float) -> None:
    """Claude Code copies a new sessionTitle into the peer name; put the saved name back once it has."""
    try:
        name = (Path.home() / ".claude" / "session-names" / session_id).read_text()
    except FileNotFoundError:
        return
    if os.environ.get("SESSION_TOPIC_NO_WORKER"):
        return
    writer = f"import time,subprocess,sys; time.sleep({delay}); subprocess.run(sys.argv[1:])"
    subprocess.Popen(
        [sys.executable, "-c", writer, sys.executable, str(Path(__file__).with_name("choose_name.py")),
         "--write-name", session_id, name],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )


def main() -> None:
    if os.environ.get(CHILD_ENV):
        return
    if sys.argv[1:2] == ["--refresh"]:
        refresh(sys.argv[2], Path(sys.argv[3]))
        return
    hook_input = json.load(sys.stdin)
    if "agent_id" in hook_input:
        return  # only the top-level session owns the title
    handlers = {"Stop": on_stop, "UserPromptSubmit": on_prompt_submit}
    handler = handlers.get(hook_input.get("hook_event_name"))
    if handler:
        handler(hook_input)


if __name__ == "__main__":
    main()
