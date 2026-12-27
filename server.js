'use strict';
const { createServer } = require('./src/server');
const port = Number(process.env.PORT || 3000);
const { httpServer } = createServer();
httpServer.listen(port, () => {
  console.log(`Bangladesh Awami League Chatting Site listening on http://localhost:${port}`);
  if (!process.env.ADMIN_TOKEN) {
    console.warn('WARNING: ADMIN_TOKEN is not set — admin/moderation API is disabled.');
  }
});
