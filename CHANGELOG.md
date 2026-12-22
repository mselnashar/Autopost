# Changelog

## Unreleased

- Instagram photo posts: stage a bounded JPEG even when the branded source is PNG. The path does not alter Facebook images, Instagram reels, or Instagram stories.
- Instagram photo failures now record the phase, HTTP status, and Meta code/subcode when returned. Credential text is redacted. A failed creation or publish request is not retried, and publish is only attempted after the container is ready.
- Add an optional Cairo-hour filter for scheduled Instagram photo posts. It is off unless explicitly set; this change does not alter the current schedule.
