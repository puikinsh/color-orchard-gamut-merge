import { copyFile } from 'node:fs/promises';
for (const file of ['index.html', 'style.css']) await copyFile('demo/' + file, 'site/' + file);
