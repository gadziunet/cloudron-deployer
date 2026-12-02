import { loadConfig, missingConfig } from './config.js';
import { createApp } from './app.js';

const config = loadConfig();
const missing = missingConfig(config);
if (missing.length) {
  console.error(`Brak ustawien: ${missing.join(', ')}`);
  process.exit(1);
}
const { app } = createApp(config);
app.listen(config.port, () => console.log(`Cloudron Deployer nasluchuje na porcie ${config.port}`));
