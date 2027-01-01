# RFC 0007: Use PLUGIN_ROOT in Codex hook artifacts

**Status:** Implemented

## Summary

Make every Codex hook artifact resolve `netify-skill-check.mjs` from its installed plugin root. Bump Netify to 0.3.3 so cached 0.3.2 hook artifacts cannot remain selected after installation.

## Problem

Some cached Codex manifests still use the undefined `CODEX_PLUGIN_ROOT`. The current nested Codex manifest selects `hooks/hooks.json`, while the previous fix changed a different root-level manifest. With `PLUGIN_ROOT` set and `CODEX_PLUGIN_ROOT` unset, the installed hook expands to `/hooks/netify-skill-check.mjs` and exits 1.

## Goals

- Use `${PLUGIN_ROOT}` in Codex-selected hook artifacts.
- Keep root-level and nested plugin-root paths correct.
- Ensure installation uses a new version cache key.
- Smoke-test the packaged command with `PLUGIN_ROOT` set and an allowed hook input.

## Non-goals

- Change hook enforcement behavior.
- Remove or alter Claude Code hook behavior.
- Close the GitHub issue automatically.

## Design

Keep Claude's default `hooks/hooks.json` unchanged. Keep the repo-root Codex manifest pointed at its repo-root command artifact, and point the nested Codex manifest at a separate plugin-root command artifact using `${PLUGIN_ROOT}/hooks/...`. Verify the package installer's Codex artifact uses `${PLUGIN_ROOT}`. Bump all plugin and skill version metadata to 0.3.3. Add tests that reject `CODEX_PLUGIN_ROOT` in both Codex-native artifacts and execute both commands against temporary allowed hook input.

## Acceptance

- Both Codex manifests select files that contain `${PLUGIN_ROOT}` and no `${CODEX_PLUGIN_ROOT}`.
- Each selected command resolves the hook script under its declared plugin root.
- A smoke test exits 0 with `PLUGIN_ROOT` set and `CODEX_PLUGIN_ROOT` unset.
- All version metadata reports 0.3.3; the existing test suite passes.
