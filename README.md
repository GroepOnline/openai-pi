# OpenAI Pi

Install with `pi install npm:@groeponline/openai-pi` and reload Pi. Requires Pi 1.8.x with its native Codex OAuth provider. Run `/login` yourself and select **OpenAI Codex (personal)** or **OpenAI Codex (work)**. Choose the intended identity in the browser. Repeat for the other slot. Use `/model` to choose its provider and a model from Pi's installed catalog. Use Pi's `/logout` before assigning a slot to someone else; start a fresh session to clear its last quota snapshot.

The extension never reads credential files, starts OAuth on its own, rotates on errors, or copies credentials. Your existing openai-codex provider is unchanged. The two slots have distinct provider IDs; a quota exhaustion or auth failure does not switch accounts.

- `/codex-usage`: last primary/secondary percentage reported in HTTP response headers for each slot, plus observation time. No response headers (e.g. WebSocket), no reading. Not a billing dashboard or an account-wide live probe.
- `/codex-fast on` / `off`: request or stop requesting priority service for the selected slot. Off by default. Priority can cost more quota; OpenAI determines availability. This never changes models or grants access to a model not in your account.

Test: `npm install --ignore-scripts && npm test`. Tag vX.Y.Z matching package.json to publish the tested tarball and its checksum. Release verification does not require subscriptions.
