# Design skills

Third-party agent skills used for the UI revamp, copied in at pinned commits. Each folder keeps its upstream license.

| Skill | Source | Commit | License |
| --- | --- | --- | --- |
| `impeccable` (v4.13.20), with its agents in `.claude/agents/` | https://github.com/pbakaus/impeccable (`.claude/skills/impeccable`, `.claude/agents`) | `dfc1d237aa85aace4f0a0b5d3dfd14a41626803a` | Apache-2.0, see `impeccable/LICENSE` and `impeccable/NOTICE.md` |
| `expo-design-system` | https://github.com/expo/skills (`plugins/expo/skills`) | `759923e0f388dbdab41d014a47fbf87a74bf6621` | MIT, see its `LICENSE` |
| `expo-native-ui` | https://github.com/expo/skills (`plugins/expo/skills`) | `759923e0f388dbdab41d014a47fbf87a74bf6621` | MIT, see its `LICENSE` |

The files are unmodified copies. To update one, replace its folder from a newer upstream commit and change the commit here.

## How Impeccable is set up here

- Its hooks are not installed, so it runs only when asked (`/impeccable <command> <target>`).
- Telemetry is off for the project in `.impeccable/config.json`, and `.claude/settings.json` turns off telemetry and the daily update check.
- Its launcher (`impeccable/scripts/impeccable`) downloads a compiled engine from the upstream GitHub releases on first use and checks it against `impeccable/scripts/engine-checksums.txt`. The download goes to a per-user cache outside the repository. If the engine cannot run, the skill reads `PRODUCT.md` and `DESIGN.md` directly instead.
- Upstream documents `IMPECCABLE_OFFLINE=1` as the switch that skips its catalog fetch and update check.

The Expo skills mention sibling skills (`expo-ui`, `expo-router`, `expo-animation`) that are not copied here.
