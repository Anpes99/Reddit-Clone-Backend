"use strict";

// Early versions ran Model.sync({ alter: true }) on every startup, which adds a new
// copy of each unique constraint (name_key1, name_key2, ...) every time. Databases
// from that era have ~190 identical unique indexes on subreddits.name and users.username,
// so every insert or update of those rows maintains all of them.
// Keeps one constraint per (table, definition), preferring the unsuffixed original.

/** @type {import("../types/migration").Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      DO $$
      DECLARE duplicate record;
      BEGIN
        FOR duplicate IN
          SELECT conrelid::regclass AS table_name, conname
          FROM (
            SELECT conrelid, conname,
              ROW_NUMBER() OVER (
                PARTITION BY conrelid, pg_get_constraintdef(oid)
                ORDER BY conname ~ '_key[0-9]+$', length(conname), conname
              ) AS copy_number
            FROM pg_constraint
            WHERE contype = 'u' AND connamespace = 'public'::regnamespace
          ) constraints
          WHERE copy_number > 1
        LOOP
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', duplicate.table_name, duplicate.conname);
        END LOOP;
      END $$;
    `);
  },

  // The dropped constraints were exact copies of the one that is kept
  async down() {},
};
