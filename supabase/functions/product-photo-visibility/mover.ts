// Moves product photo files to the store the database says they belong in.
export const PUBLIC_BUCKET = "product-images";
export const HIDDEN_BUCKET = "product-images-hidden";

export type PhotoMove = { path: string; hide: boolean };
export type MoverDeps = {
  /** Files currently in the wrong store; the database decides, never the caller. */
  list: () => Promise<PhotoMove[]>;
  /** Puts the file in `to` and leaves nothing in `from`; throws when it cannot. */
  move: (path: string, from: string, to: string) => Promise<void>;
  now?: () => number;
};

const PARALLEL = 8;

/**
 * Re-reads the list after every batch, so a product published while its photos
 * were being hidden gets them back in the same run.
 */
export const movePhotos = async ({ list, move, now = Date.now }: MoverDeps, budgetMs = 100_000) => {
  const deadline = now() + budgetMs;
  const failed = new Set<string>();
  let moved = 0;
  for (;;) {
    const todo = (await list()).filter((item) => !failed.has(`${item.hide}:${item.path}`));
    if (todo.length === 0) return { moved, failed: failed.size, finished: true };
    for (let i = 0; i < todo.length; i += PARALLEL) {
      if (now() >= deadline) return { moved, failed: failed.size, finished: false };
      await Promise.all(todo.slice(i, i + PARALLEL).map(async ({ path, hide }) => {
        try {
          await move(path, hide ? PUBLIC_BUCKET : HIDDEN_BUCKET, hide ? HIDDEN_BUCKET : PUBLIC_BUCKET);
          moved += 1;
        } catch (error) {
          failed.add(`${hide}:${path}`);
          console.error("photo move failed", error);
        }
      }));
    }
  }
};
