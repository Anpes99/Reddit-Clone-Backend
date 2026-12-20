"use strict";

// Indexes for NEW post search, which fetches text matches and subreddit matches
// separately and merges them newest-first:
// - posts_safe_created_at_id_idx: text matches for common terms walk safe posts
//   newest-first and stop after limit + 1 rows.
// - posts_subreddit_created_at_id_idx: subreddit matches read the newest posts of each
//   matched subreddit with a LATERAL query. Without an index in exactly
//   (subreddit_id, created_at DESC, id DESC) order, Postgres reads every post of the
//   subreddit and sorts them: ~400ms for a subreddit with 1M posts instead of under 1ms.
//   id is included so no sort step is needed; with (subreddit_id, created_at) alone the
//   planner still reads everything once the LIMIT exceeds its estimate of an average
//   subreddit's post count. It also serves the subreddit feed.
// Dropped, since nothing uses them any more:
// - posts_sub_created_idx: replaced by posts_subreddit_created_at_id_idx. Some databases
//   have it from manual tuning; no migration created it, so down doesn't recreate it.
// - posts_subreddit_id_idx: the old search matched subreddits through it. It would only
//   speed up ON DELETE CASCADE when a subreddit is deleted, which the app never does.
//   Only an earlier version of this migration created it, so down doesn't recreate it.
// CONCURRENTLY so a large posts table isn't locked for writes; it can't run
// inside a transaction, so these are separate queries.

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS posts_safe_created_at_id_idx
        ON public.posts (created_at DESC, id DESC) WHERE safe;
    `);
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS posts_subreddit_created_at_id_idx
        ON public.posts (subreddit_id, created_at DESC, id DESC) WHERE safe;
    `);
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.posts_sub_created_idx;
    `);
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.posts_subreddit_id_idx;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.posts_safe_created_at_id_idx;
    `);
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.posts_subreddit_created_at_id_idx;
    `);
  },
};
