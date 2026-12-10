import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const MODELS = { 'claude-code-sonnet': 'sonnet', 'claude-code-haiku': 'haiku' };

export function prepareClaudeInput(body) {
  if (!MODELS[body.model]) throw new Error('Choose claude-code-sonnet or claude-code-haiku.');
  if (!Array.isArray(body.messages) || !body.messages.length) throw new Error('messages is required.');
  const instructions = [];
  const content = [];
  for (const message of body.messages) {
    if (message.role === 'system' || message.role === 'developer') {
      if (typeof message.content !== 'string') throw new Error('System instructions must be text.');
      instructions.push(message.content);
      continue;
    }
    if (!['user', 'assistant'].includes(message.role)) throw new Error('Unsupported message role.');
    if (message.role === 'assistant') content.push({ type: 'text', text: 'Previous assistant response:' });
    const parts = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
    if (!Array.isArray(parts)) throw new Error('Invalid message content.');
    for (const part of parts) {
      if (part.type === 'text' && typeof part.text === 'string') content.push({ type: 'text', text: part.text });
      else if (part.type === 'image_url') {
        const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(part.image_url?.url ?? '');
        if (!match) throw new Error('Screenshots must be supplied as base64 image data.');
        content.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
      } else throw new Error('Unsupported content block.');
    }
  }
  if (!content.length) throw new Error('A user message is required.');
  return { model: MODELS[body.model], instructions: instructions.join('\n\n'), content };
}

export function createClaudeBridge(config, spawnCli = spawn) {
  let active = 0;
  return http.createServer(async (request, response) => {
    const fail = (status, message) => {
      if (response.destroyed) return;
      if (!response.headersSent) {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message } }));
      } else {
        response.end(`data: ${JSON.stringify({ error: { message } })}\n\ndata: [DONE]\n\n`);
      }
    };
    if (request.url === '/health' && request.method === 'GET') {
      response.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (request.headers.authorization !== `Bearer ${config.token}`) return fail(401, 'Invalid bridge credential.');
    if (request.url === '/v1/models' && request.method === 'GET') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ object: 'list', data: Object.keys(MODELS).map(id => ({ id, object: 'model', owned_by: 'claude-code' })) }));
      return;
    }
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') return fail(404, 'Unknown endpoint.');
    if (active >= 3) return fail(429, 'Claude Code is busy. Try again shortly.');
    let body;
    let prepared;
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) throw new Error('The request is too large.');
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      prepared = prepareClaudeInput(body);
    } catch (error) { return fail(400, error.message); }
    if (response.destroyed) return;
    active++;
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.ANTHROPIC_BASE_URL;
    delete env.CLAUDECODE;
    const args = ['-p', '--model', prepared.model, '--effort', 'low', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--no-session-persistence', '--restricted', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', ''];
    if (prepared.instructions) args.push('--system-prompt', prepared.instructions);
    let child;
    try { child = spawnCli(config.command, args, { cwd: config.workDir, env, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { active--; return fail(502, error.message); }
    const id = `chatcmpl-${crypto.randomUUID()}`;
    let text = '';
    let errorText = '';
    let failed = false;
    let finished = false;
    const stop = () => { if (!child.killed) child.kill('SIGTERM'); };
    const timer = setTimeout(() => { fail(504, 'Claude Code timed out.'); stop(); }, 180_000);
    const delta = value => {
      if (!value || response.destroyed || response.writableEnded) return;
      text += value;
      if (body.stream === false) return;
      if (!response.headersSent) response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { content: value }, finish_reason: null }] })}\n\n`);
    };
    child.stderr.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(-4000); });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta?.type === 'text_delta') delta(event.event.delta.text);
      if (event.type === 'assistant' && !text) {
        const result = (event.message?.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('');
        if (result) delta(result);
      }
      if (event.type === 'result') {
        if (event.is_error) {
          failed = true;
          errorText = event.result || event.errors?.join('\n') || 'Claude Code could not answer.';
        }
        else if (typeof event.result === 'string' && event.result.startsWith(text)) delta(event.result.slice(text.length));
      }
    });
    const complete = (code, error) => {
      if (finished) return;
      finished = true;
      active--;
      clearTimeout(timer);
      lines.close();
      if (response.destroyed || response.writableEnded) return;
      if (error || failed || code !== 0 || !text) return fail(502, error?.message || errorText || 'Claude Code returned no answer.');
      if (body.stream === false) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ id, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }));
      } else {
        response.end(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      }
    };
    child.on('error', error => complete(1, error));
    child.on('close', code => complete(code));
    response.on('close', stop);
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: prepared.content } }) + '\n');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const configPath = process.argv.find(arg => arg.startsWith('--config='))?.slice(9) ?? path.join(os.homedir(), '.config/natively-claude-code-bridge.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (typeof config.token !== 'string' || config.token.length < 32) throw new Error('A bridge credential is required.');
  fs.mkdirSync(config.workDir, { recursive: true });
  createClaudeBridge(config).listen(config.port, '127.0.0.1', () => console.log(`Claude Code bridge listening on 127.0.0.1:${config.port}`));
}
