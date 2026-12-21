"use strict";

// Feed and search cursors carry created_at through a JS Date, which only keeps
// milliseconds. Rows stored with microseconds (e.g. inserted with SQL now())
// were then skipped: the cursor ".800" sorts before a row at ".80016", so every
// row in that millisecond fell out of the next page. Storing milliseconds makes
// the cursor exact. The app already writes milliseconds, since Sequelize sends JS
// Dates.
// Lowering the precision rewrites both tables and rebuilds all their indexes
// (including posts_embedding_idx) under an ACCESS EXCLUSIVE lock, so on a large
// database run this in a maintenance window. Raising it back in down is instant.

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        "ALTER TABLE public.posts ALTER COLUMN created_at TYPE timestamptz(3);",
        { transaction },
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE public.comments ALTER COLUMN created_at TYPE timestamptz(3);",
        { transaction },
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        "ALTER TABLE public.posts ALTER COLUMN created_at TYPE timestamptz;",
        { transaction },
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE public.comments ALTER COLUMN created_at TYPE timestamptz;",
        { transaction },
      );
    });
  },
};
