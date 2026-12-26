# Version rules

Source: Semantic Versioning 2.0.0, https://semver.org (checked 2026-12-26).

- The third number goes up when there are only repairs that break nothing.
- The second number goes up when something new works beside the old; the third goes back to 0.
- The first number goes up when anything old stops working as before; the other two go back to 0.
- 0.y.z is for the start: anything may change at any time. Here a break raises the second number.
- 2.0.0-rc.1 comes before 2.0.0. After the trial versions the same number goes out without the ending.

| Commit begins with                   | Counts as        |
| ------------------------------------ | ---------------- |
| feat:                                | new              |
| fix:, perf:                          | repair           |
| feat!: or BREAKING CHANGE:           | break            |
| docs:, test:, chore:, refactor:, ci: | not in the notes |
