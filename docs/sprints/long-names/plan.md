# Plan

Level 1, cosmetic, on shared CSS. That needs the full visual, accessibility and offline browser suites.

1. Set `overflow-wrap: anywhere` on `body`. It is inherited, and it also lets a name shrink inside a flex row, which `break-word` does not.
2. Teach `layoutIssues` to report a short word broken in the middle. Mark the labels it finds with `.keep-whole`.
3. Add `browser/long-text.pw.js`: 16 pages, once with ordinary words and once with long ones.
4. Run the suites, then merge with the other open pull requests and run the new spec again.
