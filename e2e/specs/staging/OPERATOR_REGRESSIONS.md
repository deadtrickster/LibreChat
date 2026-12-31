# Operator regressions

One line per browser test that exists because a person saw the page do something it should not: the
date they saw it, what they saw, the spec that holds the behaviour now, and the commit that let it
through. Whoever lands second appends; a row is never duplicated.

- **2026-12-30** - answered a seat board's question card and sent it, the answer reached the head,
  and the card stayed on the screen with its "for you" mark; a reload was what cleared it.
  `129-answered-card-stays.spec.ts`: an answered card goes with the answer, and a reload reads the
  same board. Broke in `0ff39611d3` (Boards v2): once the Done view had been read, every view drew
  its rows from the finished-rows read, and that read is switched off outside Done, so no
  invalidation refetched it.
