# DOJO Releases & Update Channels: the canonical process

**Every agent that touches this repo must follow this file for commits and releases.**
It is the single source of truth. If a step here conflicts with your assumptions, this file wins.

---

## 0. The HARD RULES (read first)

1. **Never commit, push, or release without explicit user approval.** "Looks good" is not approval. Wait for "ship it" / "commit it" / "release it" or equivalent.
2. **Always confirm the channel before any commit/push/release.** When the user says "commit" / "push" / "ship" / "release," and they did **not** say which channel, ask:
   > "Stable (main) or Preflight?"
   Never assume. Stable goes to every user's box; Preflight goes only to boxes opted into the Preflight channel.
3. **Releases are cut only with `deploy/release.sh`** (never by hand), and it always ends by running `deploy/verify-release.sh`. The recurring historical failure is a release whose assets never uploaded. The script guards against it; don't bypass it.

---

## 1. Two channels, two branches

| Channel | Branch | Who gets it | Release tag |
|---|---|---|---|
| **Stable** | `main` | every user | `vX.Y.Z` |
| **Preflight** | `Preflight` | only boxes with the Settings → Update toggle set to Preflight | `vX.Y.Z-preflight.N` (GitHub **pre-release**) |

Why it works: GitHub's `releases/latest` (what the Stable updater reads) **excludes pre-releases**, so Preflight builds are invisible to Stable users. The Preflight channel reads the full releases list and takes the newest by version.

**Always know where you are first:** `git branch --show-current`.

### How version numbers work (read this: it's the #1 thing agents get wrong)

Stable and Preflight are **two independent counters.** Promoting a feature does NOT copy the Preflight number onto Stable.

**THE RULE: a Preflight build is always numbered `current-stable + 1 patch`, plus a build ordinal.** Read `3.1.7-preflight.2` as *"the 2nd test build aiming at the next stable, 3.1.7."*

- Stable climbs **one feature at a time** as the user blesses things: `3.1.6 → 3.1.7 → 3.1.8…`
- A Preflight build must always rank **above** current stable. If it equals or trails stable, the Preflight box treats stable as newer, installs that, and **silently drops the test feature**, so `3.1.6-preflight.x` while stable is `3.1.6` is WRONG; it must be `3.1.7-preflight.x`.
- The `-preflight.N` ordinal only climbs when you cut **multiple test builds aiming at the same stable target** without promoting. Each promotion bumps stable by one and the next Preflight build resets to `<new-stable+1>-preflight.1`.

Worked example (stable starts at 3.1.6):

| Action | Stable | Preflight |
|---|---|---|
| put a feature in Preflight | 3.1.6 | **3.1.7**-preflight.1 |
| iterate twice more | 3.1.6 | 3.1.7-preflight.2, .3 |
| promote that feature | **3.1.7** | (resync) |
| put the NEXT feature in Preflight | 3.1.7 | **3.1.8**-preflight.1 |

**You don't compute this by hand.** `deploy/release.sh --preflight` (no base arg) reads the latest stable, goes one patch above, and auto-increments `.N`. Only pass an explicit base to target a bigger jump (e.g. `--preflight 3.2.0`).

---

## 2. Commit convention (makes per-feature promotion reliable)

Every commit made **on the `Preflight` branch** must include a trailer naming its feature:

```
Preflight-Feature: <slug>
```

Use one stable slug per feature (e.g. `migration-overhaul`, `voice-tuning`). This is how any later agent finds exactly which commits belong to a feature when promoting it:

```bash
git log Preflight --grep "Preflight-Feature: <slug>" --format='%H %s'
```

End every commit message with the standard trailers (`<model>` is the model that wrote it):
```
Co-Authored-By: Claude <model> <noreply@anthropic.com>
```

---

## 3. Procedures

### The release path, every candidate
1. **Free readiness check.** `bash <test-kit>/checks/release-readiness.sh <checkout> <version> [--preflight] --notes-file <path>` runs the real `release.sh --dry-run` on a throwaway clone. It must say `READY`. Run it on the release branch's own checkout after the work is merged in, so its trailer count starts at the newest tag that branch carries. Report-only gates (size limits, growth, lint baseline and similar) print their results but never stop a release.
2. **Scenario rounds.** Behavioral testing is the real-world scenario rounds on the dev Dojo, tracked in a claims ledger and judged by the owner. The method is in the test kit's `DOJO-DEV-AND-TESTING.md`. `release.sh` reads no behavioral marker.
3. **Owner approval, then `release.sh` for real** (Procedure A or B below).

### A: Cut a Preflight build (test a feature on a real box)
```bash
git checkout Preflight          # create from main if it doesn't exist: git checkout -b Preflight main
# ...make changes...
git add <paths>
git commit -m "feat(x): …" -m "Preflight-Feature: <slug>" -m "Co-Authored-By: …"
bash deploy/release.sh --preflight --notes-file <path>   # auto-numbers: above latest stable and every preflight out, next .N
```
`release.sh --preflight` picks the number for you (the higher of latest stable + 1 patch and the newest preflight's base, auto-incrementing `.N`; it refuses a number that does not rank above everything already out), builds, publishes a GitHub **pre-release**, and verifies. The user flips Settings → Update → **Preflight** on their box and installs it.

### B: Cut a Stable release (small fix that skips Preflight)
```bash
git checkout main
# ...make changes...
git add <paths> && git commit -m "fix(x): …" -m "Co-Authored-By: …"
bash deploy/release.sh <X.Y.Z> --notes-file <path>   # stable; pushed to main, all users get it
```

### C: Promote a proven Preflight feature to Stable (cherry-pick)
This is **what happens when the user is confident in a Preflight feature and wants it on main.**
```bash
git log Preflight --grep "Preflight-Feature: <slug>" --format='%H %s'   # find the commits (oldest→newest)
git checkout main
git cherry-pick <sha1> <sha2> …               # in chronological order
bash deploy/release.sh <X.Y.Z> --notes-file <path>   # stable release with the promoted feature
```
Then **resync Preflight** (Procedure D) so the cherry-picked change isn't re-applied later.

### D: Resync Preflight after any Stable release
```bash
git checkout Preflight
git merge main                                # resolve any already-applied cherry-pick conflicts in favor of the existing change
git push origin Preflight
```
The next Preflight build's base is now `new-stable + 1 patch` (the invariant in §1).

---

## 4. Reference

- **Dev installs can't self-update.** `applyUpdate` only runs against a production install (`~/.dojo/platform`). On the dev server, test the toggle (it persists + re-checks); actual installs happen on a real box.
- **Dry run anything risky:** `bash deploy/release.sh <ver> [--preflight] --dry-run --notes-file <path>` builds + verifies the embedded version, then reverts, with no commit, push or release. Only the `--dry-run` flag makes a dry run: a `DRY_RUN` variable in the environment is refused.
- **A new migration is numbered after every migration a release already shipped.** A fresh install and an updated box must apply the steps in the same order, so the migration freeze gate refuses a file in no release tag that sorts before a released one.
- **Every release ships plain notes, and the script refuses without them.** `release.sh` requires `--notes-file` (the plain-language list the rule in `deploy/RELEASE.md` describes) and stops before touching anything if it is missing or empty: there is no commit-subject fallback. A `--dry-run` prints the same refusal as a WOULD FAIL line. `verify-release.sh` also **fails the release if the body is empty or only a GitHub auto "Full Changelog" link.** If you ever finish a release by hand, you MUST add notes: `gh release edit <tag> --repo d-cornerpin/dojo --notes-file <file>`. Never use a bare `--generate-notes` as the only source: for direct-to-branch commits it produces just a changelog link, which counts as "no notes."
- **Nothing personal is published.** `deploy/checks/check-no-personal-names.mjs` reads the staged lines and the message at every commit, every commit, tag and ref name at every push, and at a release the tracked files, the unpublished commits and the notes. It knows the shapes of phone numbers, email addresses, home folders and keys, and the exact values of a private file outside the repository. Install the hooks once per clone, for all its worktrees: `sh scripts/install-hooks.sh <the private file>`; `release.sh` installs them again. Never pass `--no-verify`. Notes changed after a release go through `node deploy/checks/check-no-personal-names.mjs --release <file>` before `gh release edit`.
- **Commits since the last tag must carry the neutral identity.** The blocking commit-identity gate (`deploy/checks/check-commit-identity.mjs`) refuses a release when any commit `PREV_TAG..HEAD` has an author or committer email that is a machine default (`.local`) or differs from this repo's configured `git config user.email`, or when that configured identity is not a GitHub noreply address (the release commit's trailer is that identity).
- **If a release fails verification,** it printed the exact `gh release upload … --clobber` repair command; run it, then re-run `verify-release.sh`.
- The channel toggle + updater live in `packages/server/src/gateway/routes/update.ts` (`getUpdateChannel` / `resolveLatestRelease` / `compareVersions`) and Settings → Update (`UpdateTab`).
