import { openDatabase } from '../brush-infrastructure/persistence/database.js';
import { storagePaths } from '../brush-infrastructure/persistence/paths.js';
import { registerTodoSource } from '../brush-infrastructure/persistence/todo-source.js';

const database = openDatabase(storagePaths().database);
try {
  registerTodoSource(database);
  console.log('已登记外部待办来源 inbox-todo');
} finally {
  database.close();
}
