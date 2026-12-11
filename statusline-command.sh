#!/bin/bash

# Read JSON input from stdin
input=$(cat)

# Single jq pass. Empty string for anything absent:
#  - rate_limits is missing entirely until the first API response of a session,
#    and always for non-subscription auth, so both percentages may be blank.
# Fields are joined on US (0x1f), NOT tab: tab is an IFS whitespace character,
# so `read` would collapse a run of them and silently shift every field left
# whenever one of the optional values is empty.
# Percentages are rounded in jq, not printf -- bash's printf %.0f rejects
# "12.4" under any locale whose decimal separator isn't ".".
IFS=$'\x1f' read -r cwd model_name tokens five week transcript session_id < <(
    printf '%s' "$input" | jq -r '[
        (.workspace.current_dir // ""),
        (.model.display_name // "?"),
        ((.context_window.total_input_tokens // 0) / 1000 | floor),
        (.rate_limits.five_hour.used_percentage // "" | if type == "number" then round else . end),
        (.rate_limits.seven_day.used_percentage // "" | if type == "number" then round else . end),
        (.transcript_path // ""),
        (.session_id // "")
    ] | map(tostring) | join("\u001f")'
)

# Get just the directory name (like %c in zsh)
dir_name=$(basename "$cwd")

# Model initial (O for Opus, S for Sonnet, H for Haiku, F for Fable)
model_letter=$(printf '%s' "${model_name:0:1}" | tr '[:lower:]' '[:upper:]')

# Usage segment: "5h:12%" green under 50, yellow under 80, red at/above 80.
# Prints nothing when the window is absent, so the line just loses the segment.
usage_seg() {
    local label=$1 rounded=$2 color
    [ -n "$rounded" ] || return 0
    if [ "$rounded" -ge 80 ]; then
        color='0;31'
    elif [ "$rounded" -ge 50 ]; then
        color='0;33'
    else
        color='0;32'
    fi
    printf " \033[2;37m%s:\033[0m\033[%sm%s%%\033[0m" "$label" "$color" "$rounded"
}

usage_info="$(usage_seg 5h "$five")$(usage_seg 7d "$week")"

# MCP segment: " mcp:A M D R", green connected, yellow pending, red failed/gone,
# dim never seen. The stdin JSON has no MCP state, so it is read from the
# session transcript's deferred_tools_delta attachments: their tool add/remove
# names say what is connected, failedMcpServers/pendingMcpServers are snapshots
# of the current failures, and a delta with null failedMcpServers is the full
# re-listing written at compaction/resume, so it resets the tool counts.
# The transcript only gets a delta when Claude next sends a request, so a
# server that dies between turns shows red from the next turn on.
# Transcripts reach 60MB+, so the fold is incremental: the cache holds the byte
# offset already read, the fold state and the rendered statuses.
# Config dirs name the same server differently, so each letter takes
# |-separated aliases and shows the best status among them.
MCP_SERVERS='A claude.ai equistamp (2)|claude.ai Equistamp MCP 2.0
M claude.ai memory
D differ-review
R raspberry|claude.ai raspberry'

mcp_seg() {
    [ -f "$transcript" ] && [ -n "$session_id" ] || return 0
    local dir="${TMPDIR:-/tmp}/claude-statusline-mcp5" cache size off=0 statuses='' state='{}'
    cache="$dir/$session_id"
    size=$(stat -f %z "$transcript")
    [ -f "$cache" ] && IFS=$'\x1f' read -r off statuses state < "$cache"
    # A render killed mid-write must not wedge every later one.
    [[ "$off" =~ ^[0-9]+$ ]] && [[ "$state" == \{*\} ]] || { off=0; statuses=''; state='{}'; }
    if [ "$size" != "$off" ]; then
        [ "$size" -lt "$off" ] && { off=0; statuses=''; state='{}'; }
        local deltas
        deltas=$(tail -c +$((off + 1)) "$transcript" | head -c $((size - off)) |
            LC_ALL=C grep -F '"type":"deferred_tools_delta"')
        [ -n "$deltas" ] || [ -z "$statuses" ] && IFS=$'\x1f' read -r statuses state < <(
            printf '%s' "$deltas" | jq -nRr --argjson s "$state" --arg servers "$MCP_SERVERS" '
                def norm: gsub("[^A-Za-z0-9_-]+"; "_") | sub("_+$"; "");
                def srv: split("__") | .[1];
                # A server awaiting OAuth still exposes these two tools; they mean "signed out", not connected.
                def counts(names): [names[]? | select(startswith("mcp__") and (test("__(authenticate|complete_authentication)$") | not)) | srv] | group_by(.) | map({(.[0]): length}) | add // {};
                ($servers | split("\n") | map(.[2:] | split("|") | map(norm))) as $groups
                | ($groups | add) as $want
                | reduce (inputs | fromjson? | .attachment | select(.type? == "deferred_tools_delta")) as $d ($s;
                    (if $d.failedMcpServers == null then .t = {} else
                        .f = [$d.failedMcpServers[].name | norm] | .p = [$d.pendingMcpServers[]? | norm] end)
                    | reduce (counts([$d.addedNames, $d.readdedNames | .[]?] | unique) | to_entries[]) as $e (.; .t[$e.key] += $e.value)
                    | reduce (counts($d.removedNames) | to_entries[]) as $e (.; .t[$e.key] = (.t[$e.key] // 0) - $e.value)
                    | .t |= with_entries(select(.key as $k | $want | index($k))))
                | . as $st
                | [$groups[] | [.[] as $k | if ($st.p // [] | index($k)) then "p"
                    elif ($st.f // [] | index($k)) then "f"
                    elif ($st.t[$k] // 0) > 0 then "o"
                    elif $st.t | has($k) then "f"
                    else "u" end]
                    | first(("o", "p", "f", "u") as $c | select(index($c)) | $c)] | join("") as $out
                | "\($out)\u001f\($st | tojson)"'
        )
        # Advance only past a complete last line (a half-written delta would
        # otherwise be skipped for good), and never cache a failed fold.
        if [ -n "$statuses" ] && [ -z "$(tail -c +"$size" "$transcript" | head -c 1)" ]; then
            [ -d "$dir" ] || mkdir -p "$dir"
            printf '%s\x1f%s\x1f%s\n' "$size" "$statuses" "$state" > "$cache.$$" && mv "$cache.$$" "$cache"
        fi
    fi
    [[ "$statuses" == *[opf]* ]] || return 0
    local out='' i=0 letter color
    while read -r letter _; do
        case "${statuses:$i:1}" in
            o) color='0;32' ;; p) color='0;33' ;; f) color='0;31' ;; *) color='2;37' ;;
        esac
        out+="${out:+ }\033[${color}m${letter}\033[0m"
        i=$((i + 1))
    done <<< "$MCP_SERVERS"
    printf " \033[2;37mmcp:\033[0m%b" "$out"
}

mcp_info=$(mcp_seg)

# Get git branch if in a git repo
git_info=""
if cd "$cwd" 2>/dev/null && git rev-parse --git-dir > /dev/null 2>&1; then
    branch=$(git symbolic-ref --short HEAD 2>/dev/null || git rev-parse --short HEAD 2>/dev/null)
    if [ -n "$branch" ]; then
        # Check if repo is dirty (using --no-optional-locks to avoid lock issues)
        if ! git --no-optional-locks diff --quiet 2>/dev/null || ! git --no-optional-locks diff --cached --quiet 2>/dev/null; then
            # Dirty repo - show ✗
            git_info=$(printf " \033[1;34mgit:(\033[0;31m%s\033[1;34m) \033[0;33m✗\033[0m" "$branch")
        else
            # Clean repo
            git_info=$(printf " \033[1;34mgit:(\033[0;31m%s\033[1;34m)\033[0m" "$branch")
        fi
    fi
fi

# Output: cyan directory name + git info + magenta model letter + dim [Nk] context size + usage
# usage_info is passed as an argument, not spliced into the format string --
# it contains literal % signs that printf would otherwise treat as directives.
printf "\033[0;36m%s\033[0m%s \033[0;35m%s\033[0m\033[2;37m[%sk]\033[0m%s%s" \
    "$dir_name" "$git_info" "$model_letter" "$tokens" "$usage_info" "$mcp_info"
