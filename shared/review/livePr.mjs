// What the Review header's pull request becomes when the page asks the server again.
//
// Shipped to the browser the way askState.mjs is (`${settleLivePr.toString()}` in page.mjs's inline script), so the
// rule can be tested: it must be self-contained.

/**
 * @param {object|null} current  the header's pull request as the page holds it
 * @param {object|null} answer   the server's `livePr` from its latest status read
 * @returns {object|null}  what the header should hold; `current` itself when nothing changes
 */
export function settleLivePr(current, answer) {
  if (!current || !answer || answer.number !== current.number) return current;
  // Merged is final: a cached open read that is older than the page's own merge never undoes it. Closed is not: a
  // pull request reopened on GitHub answers open or draft, and replaces it.
  if (current.state === 'merged' && answer.state !== 'merged') return current;
  // Waiting in the merge queue is the page's own knowledge until GitHub says otherwise.
  const queued = current.queued && answer.state === 'open' ? { queued: true } : {};
  const next = { ...answer, ...queued };
  return JSON.stringify(next) === JSON.stringify(current) ? current : next;
}
