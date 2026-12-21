"use strict";

// The user page's comments feed sorted by top. Without an index in this exact
// order, Postgres reads and sorts every comment of the user on each page: ~60 ms
// for a user with 30k comments instead of ~2 ms.
// CONCURRENTLY so the comments table isn't locked for writes; it can't run
// inside a transaction.

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS comments_user_score_created_at_id_idx
        ON public.comments (user_id, (up_votes - down_votes) DESC, created_at DESC, id DESC);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.comments_user_score_created_at_id_idx;
    `);
  },
};
