import { createServer } from 'node:http';
import { frontend, port } from '../web-v2/server.mjs';
import './brush-starter/main.js';

const ui = createServer((req, res) => frontend(req, res, Number(process.env.PORT || 4418)));
ui.listen(port, '127.0.0.1', () => console.log('Everbrush http://127.0.0.1:' + port));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => ui.close());
