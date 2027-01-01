const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

class OverlayServer {
  constructor(options = {}) {
    this.port = options.port || 3939;
    this.getState = options.getState || (() => ({ settings: {}, status: {}, editMode: false }));
    this.server = null;
    this.wss = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const reqPath = (req.url || '/').split('?')[0];

        if (reqPath === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, port: this.port, ...this.getState() }));
          return;
        }

        let fileName = 'overlay.html';
        if (reqPath === '/overlay.css') fileName = 'overlay.css';
        else if (reqPath === '/overlay.js') fileName = 'overlay.js';
        else if (reqPath !== '/' && reqPath !== '/overlay') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        const filePath = path.join(PUBLIC_DIR, fileName);
        fs.readFile(filePath, (err, content) => {
          if (err) {
            res.writeHead(500);
            res.end('Server error');
            return;
          }
          const ext = path.extname(fileName);
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache'
          });
          res.end(content);
        });
      });

      const wss = new WebSocketServer({ server });

      wss.on('connection', (ws) => {
        const state = this.getState();
        ws.send(JSON.stringify({ type: 'init', data: state }));
      });

      const tryListen = (port) => {
        server.once('error', (err) => {
          if (err.code === 'EADDRINUSE' && port < 3955) {
            tryListen(port + 1);
          } else {
            reject(err);
          }
        });
        server.listen(port, '127.0.0.1', () => {
          this.port = port;
          this.server = server;
          this.wss = wss;
          resolve(port);
        });
      };

      tryListen(this.port);
    });
  }

  broadcast(payload) {
    if (!this.wss) return;
    const raw = JSON.stringify(payload);
    for (const client of this.wss.clients) {
      if (client.readyState === 1) {
        client.send(raw);
      }
    }
  }

  getUrl() {
    return `http://127.0.0.1:${this.port}/overlay`;
  }

  stop() {
    if (this.wss) {
      try { this.wss.close(); } catch {}
      this.wss = null;
    }
    if (this.server) {
      try { this.server.close(); } catch {}
      this.server = null;
    }
  }
}

module.exports = { OverlayServer };
