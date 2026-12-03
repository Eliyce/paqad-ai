---
'paqad-ai': patch
---

Every published version now tells Baori, which bundles paqad, so Baori moves its pin and opens a pull request on its own. The release sends a `paqad-release` event with the version and the release notes to `baori-ai/baori`. It needs the repository secret `BAORI_DISPATCH_TOKEN`; without it the release logs a warning and carries on.
