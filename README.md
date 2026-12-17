## Fork: Contributor mode OFF

This fork (from DenizhanDaklr/muse-code-for-copilot 0.1.5, repo zelosleone/Muse-Code-For-Copilot) turns **Contributor mode off** inside the extension:

- Models whose id contains `contributor` (the contributor lane, e.g. `muse-spark-1.3-contributor`) are **filtered out** of the model list, so they never appear in the Copilot Chat picker (`src/models.ts`).
- As a second line of defence, any request to a contributor model is **refused at send time** (`src/provider.ts`), even if it lingers in the cached model list from the original extension.

- The upstream Lodestar promo notice (shown 60 s after VS Code starts, able to install another extension) is **removed** (`src/lodestar.ts` deleted).

Important: the filter above only blocks the `-contributor` model-ID lane (which Meta removed from the API on 16 Dec 2026 anyway). On a Muse Code **subscription**, Contributor mode is a separate per-computer setting that **defaults to ON** and is managed in the CLI with `/settings` (or per run with `muse --contributor-mode off` / `MUSE_CONTRIBUTOR_MODE=0`). See [What is Contributor mode](https://dev.meta.ai/help/subscriptions/muse-code-contributor-mode).

### Backends

Set `museCode.backend` in VS Code settings:

- `direct` (default): the extension talks to the Meta API itself. No CLI needed. Contributor control is the model-ID filter above only.
- `muse-cli`: the extension drives the official Muse CLI through `muse serve` (MSP, via `@muse-code/sdk` 1.4.28; tested with Muse Code 1.5.0). Every host is spawned with `--contributor-mode off`, the flag is verified in `muse serve --help` before starting (fail closed if absent), and billing-lane env keys (`META_API_KEY`, `MUSE_CONTRIBUTOR_MODE`) are stripped from the child. The CLI owns authentication (`muse login`); this extension never reads `~/.config/muse`. Logs state the *requested* lane only — Meta exposes no server-confirmed lane signal. In this backend Muse's native loop owns tools, Copilot tool calls are not emitted, each request uses an ephemeral Muse session, and approvals or user-input requests fail closed.

# Muse Code for Copilot

Use your Meta Muse Code subscription in GitHub Copilot Chat. No API key needed.


1. Run **Muse Code: Sign In** and approve the code in your browser.
2. Pick a Muse model in the Copilot Chat model picker.
3. Set its reasoning effort right in the picker.

Models, context windows and effort levels come live from Meta. If Meta doesn't publish a default effort for a model, the picker starts at Auto and lets Meta decide. Copilot's context window indicator and prompt caching work as usual.

**Muse Code: Sign Out** removes the stored session. **Muse Code: Manage** shows who is signed in and can refresh models, sign in or out, or open the logs.

## Development

```sh
npm install
npm run compile
npm run lint      # includes a complexity cap of 8
npm test          # contributor + MSP turn unit tests (fake hosts)
npx -y knip       # unused files, exports and dependencies
npm run bundle    # esbuild single-file bundle in dist/
npm run package   # builds the .vsix (bundled, no node_modules shipped)
```

Unofficial, not affiliated with Meta. Muse, Muse Code and Muse Spark are trademarks of Meta.
