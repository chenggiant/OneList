# Foundation architecture synthesis

Candidate A was the only completed artifact. Candidates B and C stopped before writing proposals. The cross-judge scored A 16/25 and recommended it as the base with four required corrections.

The implementation uses Candidate A's branded IDs, command boundary, persistent history, migration traps, and UTF-16 cursor focus. It applies the judge's mirror correction by adding logical `child_edges` and materialized occurrence placements. A mirror shares its node content and logical child structure. Each visible occurrence keeps its own placement state.

The root is a protected singleton placement. Top-level placements use it as their parent. The schema no longer relies on null-parent uniqueness for top-level ranks.

Mirror deletion has two commands. Delete one location removes only that occurrence. Delete all mirrors removes every occurrence through the mirror panel. Detach deep-copies the mirrored node subtree and leaves the placement as an independent regular node.

The sandbox and Workflowy documentation support this policy. The sandbox exposed `Detach Mirror` on a linked occurrence and `Delete Original and Linked copies` in the mirror panel. The export panel exposed Formatted, Markdown, Plain Text, and OPML. The sandbox export itself failed with a Workflowy RangeError while the mirror fixture was active, so OPML remains the full-fidelity format and plain text remains visible hierarchy and text only.

The next implementation unit is P0 contract and P1 storage migration. It must add tests for child-edge propagation across mirror occurrences, root invariants, UTF-16 ranges, and migration idempotence before M2 features begin.
