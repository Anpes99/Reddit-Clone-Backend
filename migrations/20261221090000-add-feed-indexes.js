"use strict";

// Indexes for the cursor-paginated feeds. Each matches its feed's ORDER BY exactly,
// id included, so Postgres reads the next page straight from the index with no sort:
// - posts_safe_score_created_at_id_idx: top posts feed.
// - posts_subreddit_score_created_at_id_idx: top posts feed of a subreddit.
// - posts_user_created_at_id_idx: a user's posts and overview feeds.
// - comments_user_created_at_id_idx: a user's comments and overview feeds. It also
//   covers user_id lookups, so comments_user_id_idx is dropped.
// - comments_post_id_idx: a post's comments, and ON DELETE CASCADE when a post is deleted.
// Some databases have older versions of these without id, made by hand. They're
// dropped; no migration created them, so down doesn't recreate them.
// CONCURRENTLY so large tables aren't locked for writes; it can't run inside a
// transaction, so these are separate queries.

const CREATE = [
  `posts_safe_score_created_at_id_idx
    ON public.posts ((up_votes - down_votes) DESC, created_at DESC, id DESC) WHERE safe`,
  `posts_subreddit_score_created_at_id_idx
    ON public.posts (subreddit_id, (up_votes - down_votes) DESC, created_at DESC, id DESC) WHERE safe`,
  `posts_user_created_at_id_idx
    ON public.posts (user_id, created_at DESC, id DESC) WHERE safe`,
  `comments_user_created_at_id_idx
    ON public.comments (user_id, created_at DESC, id DESC)`,
  `comments_post_id_idx ON public.comments (post_id)`,
];

const DROP = [
  "posts_safe_created_idx",
  "posts_safe_score_idx",
  "posts_sub_score_idx",
  "posts_user_created_idx",
  "comments_user_created_idx",
  "comments_user_id_idx",
];

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    for (const index of CREATE) {
      await queryInterface.sequelize.query(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index};`,
      );
    }
    for (const name of DROP) {
      await queryInterface.sequelize.query(
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name};`,
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS comments_user_id_idx
        ON public.comments (user_id);
    `);
    for (const index of CREATE) {
      const name = index.split(/\s/)[0];
      await queryInterface.sequelize.query(
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name};`,
      );
    }
  },
};
