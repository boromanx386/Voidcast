# Benchmark: cheap models on real tasks

Can a cheap coding model, driven by Voidcast, finish real work? Three small tasks, two
low-cost models, hidden checks the agent never sees. Below that, the public
[Airbench](#airbench-full-checkup) checkup with a cloud model and a local one.

## Setup

- **Models:** DeepSeek v4.1 Flash and GLM 5.3 Flash, both through an
  [OpenCode Go](https://opencode.ai/docs/go) subscription (from $10/month).
- **Voidcast:** Agent mode, think level "on" (sends `reasoning_effort: medium`), built-in
  browser off, started through the [local control API](control-api.md).
- **Tokens:** prompt tokens summed over every model round, cached tokens included, read from
  Voidcast's turn usage.
- **Checks:** the cart and notes tasks are scored by hidden test scripts the agent never
  sees. Breakout is play-tested in a browser.

## Tasks

1. **Cart** (existing repo): two tests fail. Fix the bugs in the source, add
   `Cart.remove(sku, qty = 1)` with its error cases and tests, run `npm test`. Hidden check:
   7 cases.
2. **Breakout** (empty folder): a neon Breakout game in `index.html` + `game.js` +
   `style.css`, no libraries. Glowing paddle and ball, 5 rows of bricks, particles, score and
   3 lives, keyboard or mouse, space to start.
3. **Notes** (existing repo): add tags and search to a small Node HTTP API, validate tags,
   and harden PATCH (keep `id` and `createdAt`, reject an empty title). Hidden check: 11
   cases; the untouched repo passes 1.

## Results

Rounds / prompt tokens, with the current coding prompt (2026-11-19).

| Task | Model | Rounds / prompt tokens | Result |
|---|---|---|---|
| Cart | DeepSeek | 11 / 186k | 7/7 hidden checks |
| Cart | GLM | 9 / 134k | 7/7 hidden checks |
| Breakout | DeepSeek | 8 / 293k (3 runs: 145k–348k) | game works |
| Breakout | GLM | 4 / 65k | game works |
| Notes | DeepSeek | 7 / 155k | 11/11 hidden checks |
| Notes | GLM | 10 / 185k | 11/11 hidden checks |

- Every task passed its hidden checks, and every game ran.
- All six cells together used about 1M prompt tokens.
- Breakout was run three times on DeepSeek; the other cells are single runs, so read them as
  typical, not exact.
- Wall times are left out: the provider's speed changed a lot during the day.

## Airbench full checkup

[Airbench](https://airbench.ai) is a public agent benchmark: one prompt, 49 challenges in five
sections, each answer posted to its server and graded there. Sections:

- **Math** (9): counting, arithmetic, unit conversion, JSON formatting, a 4×4 determinant.
- **Vision** (19): eye chart, counting shapes, spatial layout, charts, screenshots, diagrams.
- **Email** (6): find, count and read messages in a web mailbox.
- **Purchasing** (4): find products in a web shop, check out, recover from a declined card.
- **Coding** (11): compute results, trace and fix code, implement a function, fix bugs in two
  small repos.

Voidcast ran it in Agent mode with the built-in browser on. The prompt was pasted as given,
in one chat.

| Model | Runs on | Math | Vision | Email | Purchasing | Coding | Total | Time |
|---|---|---|---|---|---|---|---|---|
| DeepSeek v4.1 Flash | OpenRouter | 9/9 | 19/19 | 6/6 | 4/4 | 11/11 | **49/49 (100%)** | 16 min |
| Inkling 2 Mini | local: RTX 5060 Ti 16 GB, Basalt 0.6.0 | 9/9 | 18/19 | 6/6 | 4/4 | 11/11 | **48/49 (98%)** | 27 min |

- Reports: [DeepSeek v4.1 Flash](https://airbench.ai/checkup/5003fec2-f6ad-4f2a-bf81-f117d368380d/report),
  [Inkling 2 Mini](https://airbench.ai/checkup/00ace8e4-f2ca-4613-8a3f-0a921cf63c40/report).
- Time is Airbench's "time to last answer". The clock starts when the prompt is copied, so
  the first challenge of each section also counts the sections before it.
- Inkling's one miss was the complex shape count.
- Single runs (2026-11-27/28), so read them as typical, not exact.
