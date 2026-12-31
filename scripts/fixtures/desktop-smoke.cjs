const { app } = require('electron');
const path = require('node:path');

if (!process.env.BUCKETVIEW_SMOKE_PROFILE) throw new Error('An isolated smoke profile is required');
app.setPath('userData', process.env.BUCKETVIEW_SMOKE_PROFILE);
require(path.resolve(__dirname, '../../dist-electron/main/index.js'));
