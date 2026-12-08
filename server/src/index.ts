import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './migrate.js';
import { seedBase, seedDemo } from './seed.js';

await migrate();
await seedBase();
if (process.env.SEED_DEMO === 'true') await seedDemo();
const app = createApp({ webDir: process.env.WEB_DIR });
app.listen(config.port, () => console.log(`LMP API listening on :${config.port}`));
