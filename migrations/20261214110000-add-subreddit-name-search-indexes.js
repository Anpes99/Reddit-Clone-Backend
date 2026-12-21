"use strict";

// Subreddit name lookups scanned the whole table. name is citext and the trigram
// opclasses only work on text, so both indexes (and the queries using them) cast to text.
// - GiST trigram: fuzzy filtering (%>) and nearest-first ordering (<->>) for
//   community search and the subreddit part of NEW post search. GIN can filter
//   but can't return rows nearest-first, so GiST is used here. siglen=256 because
//   the default 12-byte signature saturates on inner pages, so nearest-first
//   scans can't prune and read nearly the whole index.
// - text_pattern_ops btree: prefix matching (LIKE 'x%') for search suggestions,
//   which trigrams can't serve for 1-2 character input.
// CONCURRENTLY so a large subreddits table isn't locked for writes; it can't run
// inside a transaction, so these are separate queries.

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    const [[{ schema }]] =
      /** @type {import("../types/migration").RawQueryResult<{ schema: string }>} */ (
        await queryInterface.sequelize.query(`
          SELECT quote_ident(namespace.nspname) AS schema
          FROM pg_catalog.pg_extension extension
          JOIN pg_catalog.pg_namespace namespace
            ON namespace.oid = extension.extnamespace
          WHERE extension.extname = 'pg_trgm';
        `)
      );

    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS subreddits_name_trgm_gist_idx
        ON public.subreddits USING gist ((name::text) ${schema}.gist_trgm_ops(siglen=256));
    `);
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS subreddits_name_prefix_idx
        ON public.subreddits (lower(name::text) text_pattern_ops);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.subreddits_name_trgm_gist_idx;
    `);
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS public.subreddits_name_prefix_idx;
    `);
  },
};
