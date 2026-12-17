## Fork: Contributor mode OFF

This fork (from DenizhanDaklr/muse-code-for-copilot 0.1.5, repo zelosleone/Muse-Code-For-Copilot) turns **Contributor mode off** inside the extension:

- Models whose id contains `contributor` (the contributor lane, e.g. `muse-spark-1.3-contributor`) are **filtered out** of the model list, so they never appear in the Copilot Chat picker (`src/models.ts`).
- As a second line of defence, any request to a contributor model is **refused at send time** (`src/provider.ts`), even if it lingers in the cached model list from the original extension.

- The upstream Lodestar promo notice (shown 60 s after VS Code starts, able to install another extension) is **removed** (`src/lodestar.ts` deleted).

Note: this controls the extension's model lane. Muse Code subscriptions also have a per-computer Contributor setting in the CLI (`/settings`); turn it off there too if you use the CLI.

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
npx -y knip       # unused files, exports and dependencies
npm run package   # builds the .vsix
```

Unofficial, not affiliated with Meta. Muse, Muse Code and Muse Spark are trademarks of Meta.
