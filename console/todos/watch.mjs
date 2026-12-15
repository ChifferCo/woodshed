// Ticks a todo when a pull request of a session started from it merges (store.mjs, linkSession), as the console's own
// act: nobody has to come back to say the work is done. What else hears of it (a GitHub issue closed by the pull
// request's `Closes #n`, a reply in a Slack thread) follows from the store's `done` event, not from here.

import { prUrlsOf } from '../sessions.mjs';

/**
 * @param {{todos: ReturnType<import('./store.mjs').createTodos>,
 *          find: (id: string) => object|null,
 *          prView: (url: string) => {state: string}|null}} deps
 *   find: the fleet's session by id; prView: the pull request chips' last read of one (prChips.mjs)
 */
export function createTodoWatch({ todos, find, prView }) {
  /** @returns {string[]}  the ids of the todos it ticked */
  function tick() {
    const ticked = [];
    for (const todo of todos.openWithSessions()) {
      // A merge that ticked it once never does again: one opened again by hand stays open until another merges.
      const tickedBefore = new Set(todo.tickedPrs ?? []);
      const mergedNow = todo.sessions
        .map((id) => find(id))
        .filter(Boolean)
        .flatMap((s) => prUrlsOf(s))
        .filter((url) => prView(url)?.state === 'merged');
      const merged = mergedNow.find((url) => !tickedBefore.has(url));
      if (!merged) continue;
      try {
        // The history says it without the pull request's address: everyone who sees the todo reads it, and the session
        // that opened the pull request may be its starter's alone. The log has it.
        todos.setDone(todo.id, null, true, { why: 'its session\'s pull request merged', system: true, prs: mergedNow });
        console.log('todoWatch: todo ticked, its session\'s pull request merged', { todo: todo.id, pr: merged });
        ticked.push(todo.id);
      } catch (err) {
        console.error('todoWatch: todo not ticked', { todo: todo.id, message: err.message });
      }
    }
    return ticked;
  }
  return { tick };
}
