// Multi-statement commands use a savepoint so they compose with the caller's transaction.
export function writeRows(db, statement, values, onRow) {
  db.exec('SAVEPOINT write_rows');
  try {
    const rows=statement.all(...values);
    for(const row of rows) onRow(db,row);
    db.exec('RELEASE write_rows');
    return {changes:rows.length,lastInsertRowid:rows.at(-1)?.inserted_id};
  } catch(error) {
    db.exec('ROLLBACK TO write_rows; RELEASE write_rows');
    throw error;
  }
}
