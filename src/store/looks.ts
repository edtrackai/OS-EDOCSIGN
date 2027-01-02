import type pg from 'pg';

/**
 * The table for the logo and the colour of each account. It can run again on a database that has it already.
 * The pictures are in a table of their own, so that nothing that reads an account ever loads one.
 */
export async function addLooks(admin: pg.ClientBase, role: string): Promise<void> {
  await admin.query(`
    CREATE TABLE IF NOT EXISTS esign.looks (account_id text PRIMARY KEY, accent_color text, logo bytea, logo_width integer, logo_height integer, changed_at timestamptz, changed_by text);
    ALTER TABLE esign.looks ENABLE ROW LEVEL SECURITY;
    ALTER TABLE esign.looks FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS account_isolation ON esign.looks;
    CREATE POLICY account_isolation ON esign.looks USING (account_id = current_setting('esign.account_id', true)) WITH CHECK (account_id = current_setting('esign.account_id', true));
    REVOKE ALL ON esign.looks FROM PUBLIC, ${role};
    GRANT SELECT, INSERT, UPDATE ON esign.looks TO ${role};
  `);
}
