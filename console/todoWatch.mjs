// Ticks a todo when a pull request of a session started from it merges (todos.mjs, linkSession), as the console's own
// act: nobody has to come back to say the work is done. What else hears of it (a GitHub issue closed by the pull
// request's `Closes #n`, a reply in a Slack thread) follows from the store's `done` event, not from here.

import { prUrlsOf } from './sessions.mjs';

/**
 * @param {{todos: ReturnType<import('./todos.mjs').createTodos>,
 *          find: (id: string) => object|null,
 *          prView: (url: string) => {state: string}|null}} deps
 *   find: the fleet's session by id; prView: the pull request chips' last read of one (prChips.mjs)
 */
export function createTodoWatch({ todos, find, prView }) {
  /** @returns {string[]}  the ids of the todos it ticked */
  function tick() {
    const ticked = [];
    for (const todo of todos.openWithSessions()) {
      const merged = todo.sessions
        .map((id) => find(id))
        .filter(Boolean)
        .flatMap((s) => prUrlsOf(s))
        .find((url) => prView(url)?.state === 'merged');
      if (!merged) continue;
      try {
        todos.setDone(todo.id, null, true, { why: `its pull request ${merged} merged`, system: true });
        ticked.push(todo.id);
      } catch (err) {
        console.error('todoWatch: todo not ticked', { todo: todo.id, message: err.message });
      }
    }
    return ticked;
  }
  return { tick };
}
