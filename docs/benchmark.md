# Benchmark: Airbench full checkup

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

## Results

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
